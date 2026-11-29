import { useEffect, useRef, useState } from "react"
import { useParams } from "react-router-dom"
import { Clock, Download, Eye, FileText, LoaderCircle, Lock } from "lucide-react"

import * as docsApi from "@/api/documents.api"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { DocumentViewer } from "@/components/document-viewer/DocumentCard"
import { CsvPreview, TextPreview } from "@/components/documents/FileViewer"
import { formatFileSize, readError } from "@/components/documents/lib"
import { useDocumentTitle } from "./public-shared"

const fieldClass =
  "h-9 w-full min-w-0 rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30"
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" })

/**
 * A file shared with a link: anyone with it can view and download, no account needed.
 * The password (when there is one) is sent in the request body, never in the address.
 */
export default function SharedFile() {
  const { token } = useParams()
  const [meta, setMeta] = useState(null)
  const [gone, setGone] = useState(null)
  const [password, setPassword] = useState("")
  const [unlocked, setUnlocked] = useState(null) // { url, text, blob }
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [pdfOpen, setPdfOpen] = useState(false)
  const openRef = useRef(null)
  useDocumentTitle(meta ? `${meta.name} · ${meta.workspace}` : "Shared file")

  useEffect(() => {
    docsApi
      .getSharedFile(token)
      .then((res) => setMeta(res.data.data.file))
      .catch((err) => setGone(docsApi.errorMessage(err, "This link doesn’t work.")))
  }, [token])

  useEffect(() => () => unlocked?.url && URL.revokeObjectURL(unlocked.url), [unlocked])

  const unlock = async (e) => {
    e?.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await docsApi.fetchSharedContent(token, password)
      const blob = res.data
      const text = meta.preview === "text" || meta.preview === "table" ? await blob.text() : null
      setUnlocked({ url: URL.createObjectURL(blob), text, blob })
    } catch (err) {
      setError(await readError(err, "The file couldn’t be opened."))
    } finally {
      setBusy(false)
    }
  }

  // Without a password, the preview loads straight away.
  useEffect(() => {
    if (meta && !meta.needsPassword && meta.preview) unlock()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the details arrive
  }, [meta])

  const download = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = unlocked ? { data: unlocked.blob } : await docsApi.fetchSharedContent(token, password, true)
      const url = URL.createObjectURL(res.data)
      const a = document.createElement("a")
      a.href = url
      a.download = `${meta.name}.${meta.type}`
      document.body.append(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    } catch (err) {
      setError(await readError(err, "The download failed."))
    } finally {
      setBusy(false)
    }
  }

  const locked = meta?.needsPassword && !unlocked
  return (
    <div className="min-h-dvh bg-muted/30">
      <header className="border-b bg-background">
        <div className="mx-auto flex h-14 max-w-4xl items-center gap-2 px-4 font-semibold">
          <FileText className="size-5 shrink-0 text-primary" aria-hidden="true" />
          <span className="truncate">{meta?.workspace ? `Shared from ${meta.workspace}` : "Shared file"}</span>
        </div>
      </header>

      <main className="mx-auto grid max-w-4xl gap-4 px-4 py-8">
        {gone ? (
          <div className="mx-auto flex max-w-md flex-col items-center gap-2 py-16 text-center">
            <FileText className="size-8 text-muted-foreground" aria-hidden="true" />
            <h1 className="text-lg font-semibold">This link doesn’t work</h1>
            <p className="text-sm text-muted-foreground">{gone}</p>
          </div>
        ) : !meta ? (
          <div className="grid gap-3" aria-busy="true">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-64 w-full" />
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="truncate text-2xl font-semibold tracking-tight">{meta.name}</h1>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {[meta.label, formatFileSize(meta.size), meta.pages ? `${meta.pages} pages` : null].filter(Boolean).join(" · ")}
                </p>
              </div>
              {!locked && (
                <div className="flex gap-2">
                  {meta.preview === "pdf" && unlocked && (
                    <Button ref={openRef} variant="outline" onClick={() => setPdfOpen(true)}>
                      <Eye data-icon="inline-start" />
                      Open
                    </Button>
                  )}
                  <Button onClick={download} disabled={busy}>
                    {busy ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <Download data-icon="inline-start" />}
                    Download
                  </Button>
                </div>
              )}
            </div>

            {error && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                {error}
              </p>
            )}

            {locked ? (
              <form onSubmit={unlock} className="mx-auto grid w-full max-w-sm gap-3 rounded-xl border bg-background p-5">
                <p className="flex items-center gap-2 font-medium">
                  <Lock className="size-4" aria-hidden="true" />
                  This file needs a password
                </p>
                <label htmlFor="share-password" className="text-sm text-muted-foreground">
                  Ask the person who sent you the link for it.
                </label>
                <input id="share-password" type="password" autoComplete="off" className={fieldClass} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus {...(error && { "aria-invalid": true })} />
                <Button type="submit" disabled={!password || busy}>
                  {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
                  Open file
                </Button>
              </form>
            ) : (
              <div className="overflow-hidden rounded-xl border bg-background">
                {!meta.preview ? (
                  <p className="p-10 text-center text-sm text-muted-foreground">{meta.label} files can’t be shown in the browser. Download the file to open it.</p>
                ) : !unlocked ? (
                  <div className="flex h-64 items-center justify-center" role="status">
                    <LoaderCircle className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
                    <span className="sr-only">Loading the file…</span>
                  </div>
                ) : meta.preview === "image" ? (
                  <img src={unlocked.url} alt={meta.name} className="mx-auto max-h-[75dvh] object-contain" />
                ) : meta.preview === "table" ? (
                  <div className="max-h-[75dvh] overflow-auto">
                    <CsvPreview text={unlocked.text} />
                  </div>
                ) : meta.preview === "text" ? (
                  <div className="max-h-[75dvh] overflow-auto">
                    <TextPreview text={unlocked.text} />
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-3 p-10 text-center">
                    <FileText className="size-10 text-muted-foreground" aria-hidden="true" />
                    <Button onClick={() => setPdfOpen(true)}>
                      <Eye data-icon="inline-start" />
                      Open the PDF
                    </Button>
                  </div>
                )}
              </div>
            )}

            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Clock className="size-3.5" aria-hidden="true" />
              This link works until {dateFormat.format(new Date(meta.expiresAt))}. The workspace can turn it off at any time.
            </p>
          </>
        )}
      </main>

      {meta?.preview === "pdf" && unlocked && (
        <DocumentViewer
          document={{ url: unlocked.url, title: meta.name, fileName: `${meta.name}.${meta.type}`, size: meta.size, pages: meta.pages, fileType: "PDF" }}
          open={pdfOpen}
          onOpenChange={setPdfOpen}
          returnFocusRef={openRef}
        />
      )}
    </div>
  )
}
