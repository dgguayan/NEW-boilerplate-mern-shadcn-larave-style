import { useCallback, useEffect, useRef, useState } from "react"
import { CircleAlert, CircleCheck, LoaderCircle, RotateCcw, X } from "lucide-react"

import * as docsApi from "@/api/documents.api"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { ACCEPT, deriveDetails, extOf, formatFileSize, plural } from "./lib"

const PARALLEL = 2
const accepted = new Set(ACCEPT.split(",").map((e) => e.slice(1)))
let nextId = 1

/**
 * The upload queue: two at a time, each with progress, cancel and retry.
 * A job is { file, parentId, folderName, visibility?, versionOf? (item id for a new version) }.
 * After each upload the browser reads the file's page count, preview and search text.
 */
export function useUploads({ maxFileBytes, onUploaded }) {
  const [jobs, setJobs] = useState([])
  const controllers = useRef(new Map())
  const started = useRef(new Set())
  const onUploadedRef = useRef(onUploaded)
  onUploadedRef.current = onUploaded

  const patch = (id, next) => setJobs((list) => list.map((j) => (j.id === id ? { ...j, ...next } : j)))

  const add = useCallback(
    (entries) => {
      const fresh = entries.map((e) => {
        const ext = extOf(e.file.name)
        const error = !accepted.has(ext)
          ? "This file type isn’t accepted."
          : maxFileBytes && e.file.size > maxFileBytes
            ? `Too large: files can be up to ${formatFileSize(maxFileBytes)}.`
            : e.file.size === 0
              ? "That file is empty."
              : null
        return { ...e, id: nextId++, status: error ? "error" : "queued", progress: 0, error, local: Boolean(error) }
      })
      setJobs((list) => [...list, ...fresh])
    },
    [maxFileBytes]
  )

  // Start queued jobs while fewer than PARALLEL are running.
  useEffect(() => {
    const running = jobs.filter((j) => j.status === "uploading").length
    const waiting = jobs.filter((j) => j.status === "queued" && !started.current.has(j.id)).slice(0, Math.max(0, PARALLEL - running))
    for (const job of waiting) {
      started.current.add(job.id)
      const controller = new AbortController()
      controllers.current.set(job.id, controller)
      patch(job.id, { status: "uploading", progress: 0 })
      const opts = { signal: controller.signal, onProgress: (p) => patch(job.id, { progress: p ?? 0 }) }
      const request = job.versionOf
        ? docsApi.uploadVersion(job.versionOf, job.file, {}, opts)
        : docsApi.uploadFile(job.file, { parentId: job.parentId || undefined, visibility: job.visibility }, opts)
      request
        .then(async (res) => {
          const item = res.data.data.item
          patch(job.id, { status: "done", progress: 1, itemId: item._id })
          if (item.needsDerive) await deriveDetails(item, job.file)
          onUploadedRef.current?.(item, job)
        })
        .catch((err) => {
          if (controller.signal.aborted) patch(job.id, { status: "cancelled" })
          else patch(job.id, { status: "error", error: docsApi.errorMessage(err, "The upload failed.") })
        })
        .finally(() => controllers.current.delete(job.id))
    }
  }, [jobs])

  const cancel = (id) => {
    controllers.current.get(id)?.abort()
    setJobs((list) => list.map((j) => (j.id === id && j.status === "queued" ? { ...j, status: "cancelled" } : j)))
  }
  const retry = (id) => {
    started.current.delete(id)
    patch(id, { status: "queued", error: null, progress: 0 })
  }
  const clear = () => setJobs((list) => list.filter((j) => j.status === "uploading" || j.status === "queued"))

  return { jobs, add, cancel, retry, clear }
}

/** The floating list of uploads, bottom right. */
export function UploadPanel({ uploads }) {
  const { jobs, cancel, retry, clear } = uploads
  if (!jobs.length) return null
  const active = jobs.filter((j) => j.status === "uploading" || j.status === "queued").length
  const failed = jobs.filter((j) => j.status === "error").length
  const summary = active ? `Uploading ${plural(active, "file")}…` : failed ? `${plural(failed, "upload")} failed` : "Uploads finished"
  return (
    <section aria-label="Uploads" className="fixed right-4 bottom-4 z-40 w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-xl border bg-popover shadow-lg">
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <p className="flex-1 text-sm font-medium" role="status">
          {summary}
        </p>
        {!active && (
          <Button size="xs" variant="ghost" onClick={clear}>
            <X data-icon="inline-start" />
            Close
          </Button>
        )}
      </header>
      <ul className="max-h-72 divide-y overflow-y-auto">
        {jobs.map((job) => (
          <li key={job.id} className="flex items-center gap-3 px-3 py-2 text-sm">
            <span className="shrink-0" aria-hidden="true">
              {job.status === "done" ? (
                <CircleCheck className="size-4 text-emerald-600" />
              ) : job.status === "error" ? (
                <CircleAlert className="size-4 text-destructive" />
              ) : job.status === "cancelled" ? (
                <X className="size-4 text-muted-foreground" />
              ) : (
                <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{job.file.name}</p>
              {job.status === "uploading" || job.status === "queued" ? (
                <Progress value={Math.round(job.progress * 100)} className="mt-1 h-1.5" aria-label={`Uploading ${job.file.name}`} />
              ) : (
                <p className={job.status === "error" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                  {job.status === "error"
                    ? job.error
                    : job.status === "cancelled"
                      ? "Cancelled"
                      : job.versionOf
                        ? "Uploaded as a new version"
                        : `Uploaded to ${job.folderName || "the top level"}`}
                </p>
              )}
            </div>
            {(job.status === "uploading" || job.status === "queued") && (
              <Button size="icon-sm" variant="ghost" onClick={() => cancel(job.id)} aria-label={`Cancel ${job.file.name}`}>
                <X />
              </Button>
            )}
            {(job.status === "error" || job.status === "cancelled") && !job.local && (
              <Button size="icon-sm" variant="ghost" onClick={() => retry(job.id)} aria-label={`Try ${job.file.name} again`}>
                <RotateCcw />
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
