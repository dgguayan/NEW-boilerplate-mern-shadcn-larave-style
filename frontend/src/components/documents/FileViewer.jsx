import { useEffect, useMemo, useState } from "react"
import { Download, FileQuestion, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react"

import * as docsApi from "@/api/documents.api"
import { parseCsv } from "@/lib/csv"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DocumentViewer } from "@/components/document-viewer/DocumentCard"
import { deriveDetails, downloadItem, formatFileSize, readError, typeMeta } from "./lib"

const MAX_TEXT_SHOWN = 300000
const MAX_ROWS_SHOWN = 500

/**
 * Previews a library file: PDFs in the full PDF viewer; images, text, Markdown, JSON and CSV here.
 * The file is fetched with the viewer's sign-in and shown from memory, so no link to it ever leaves
 * the page. Office files can't be shown in a browser without an outside service: they download.
 *
 * `version` previews an older version; `onDerived` is called when page count / preview were saved.
 */
export function FileViewer({ item, version, open, onOpenChange, returnFocusRef, onDerived }) {
  const [state, setState] = useState({ status: "idle" })
  const [attempt, setAttempt] = useState(0)
  const v = version ? item.versions?.find((x) => x.no === version) : item.file
  const preview = version ? previewOf(v?.ext) : item.file?.preview

  useEffect(() => {
    if (!open || !preview) return undefined
    const controller = new AbortController()
    let url = null
    setState({ status: "loading" })
    docsApi
      .fetchContent(item._id, { version, signal: controller.signal })
      .then(async (res) => {
        const blob = res.data
        url = URL.createObjectURL(blob)
        const body = preview === "text" || preview === "table" ? await blob.text() : null
        if (controller.signal.aborted) return
        setState({ status: "ready", url, body })
        // The first time someone who can edit opens it, keep its page count, preview and text.
        if (!version && item.canEdit && item.needsDerive) {
          deriveDetails(item, blob).then((saved) => saved && onDerived?.(item, saved))
        }
      })
      .catch(async (err) => {
        if (controller.signal.aborted) return
        setState({ status: "error", message: await readError(err, "The file couldn’t be loaded.") })
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only for another file, version or a retry
  }, [open, item._id, item.file?.no, version, preview, attempt])

  if (!open) return null

  // PDFs: a plain overlay while the file loads, then the PDF viewer's own dialog. (A dialog of ours
  // closing as the viewer's opens makes their focus traps fight over focus and freezes the page.)
  if (preview === "pdf" && (state.status === "idle" || state.status === "loading")) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/60 text-white" role="status">
        <LoaderCircle className="size-6 animate-spin" aria-hidden="true" />
        <span>Opening “{item.name}”…</span>
        <Button size="sm" variant="secondary" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
      </div>
    )
  }

  if (preview === "pdf" && state.status === "ready") {
    return (
      <DocumentViewer
        document={{
          url: state.url,
          title: version ? `${item.name} — version ${version}` : item.name,
          description: item.description,
          fileName: version ? `${item.name}.${v.ext}` : item.file.fileName,
          size: v?.size,
          pages: item.pages,
          fileType: "PDF",
        }}
        open={open}
        onOpenChange={onOpenChange}
        returnFocusRef={returnFocusRef}
      />
    )
  }

  const meta = [typeMeta(v?.ext).label, formatFileSize(v?.size), version ? `version ${version}` : null].filter(Boolean).join(" · ")
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 sm:max-w-4xl"
        onCloseAutoFocus={(e) => {
          if (returnFocusRef?.current) {
            e.preventDefault()
            returnFocusRef.current.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="truncate">{item.name}</DialogTitle>
          <DialogDescription>{meta}</DialogDescription>
        </DialogHeader>

        <div className="min-h-40 flex-1 overflow-auto rounded-lg border bg-muted/30">
          {!preview ? (
            <Notice icon={FileQuestion} title="No preview for this type">
              {typeMeta(v?.ext).label} files can’t be shown in the browser. Download the file to open it on your computer.
            </Notice>
          ) : state.status === "error" ? (
            <Notice icon={TriangleAlert} title="Preview unavailable" tone="destructive">
              {state.message}
              <Button variant="outline" size="sm" className="mt-3" onClick={() => setAttempt((n) => n + 1)}>
                <RotateCcw data-icon="inline-start" />
                Try again
              </Button>
            </Notice>
          ) : state.status !== "ready" ? (
            <div className="flex h-60 items-center justify-center" role="status">
              <LoaderCircle className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
              <span className="sr-only">Loading preview…</span>
            </div>
          ) : preview === "image" ? (
            <img src={state.url} alt={item.name} className="mx-auto max-h-[70dvh] object-contain" />
          ) : preview === "table" ? (
            <CsvPreview text={state.body} />
          ) : (
            <TextPreview text={state.body} />
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={() => downloadItem(item, version).catch(async (err) => setState({ status: "error", message: await readError(err, "The download failed.") }))}>
            <Download data-icon="inline-start" />
            Download
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const previewOf = (ext) =>
  ({ pdf: "pdf", png: "image", jpg: "image", gif: "image", webp: "image", txt: "text", md: "text", json: "text", csv: "table" })[ext] ?? null

function Notice({ icon: Icon, title, tone, children }) {
  return (
    <div className="flex h-full min-h-60 flex-col items-center justify-center gap-1 p-6 text-center">
      <Icon className={tone === "destructive" ? "size-6 text-destructive" : "size-6 text-muted-foreground"} aria-hidden="true" />
      <p className="font-medium">{title}</p>
      <div className="flex max-w-md flex-col items-center text-muted-foreground">{children}</div>
    </div>
  )
}

export function TextPreview({ text }) {
  const shown = text.length > MAX_TEXT_SHOWN ? text.slice(0, MAX_TEXT_SHOWN) : text
  return (
    <>
      <pre className="p-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{shown}</pre>
      {shown !== text && <p className="border-t px-4 py-2 text-xs text-muted-foreground">Showing the beginning of the file. Download it to see everything.</p>}
    </>
  )
}

export function CsvPreview({ text }) {
  const rows = useMemo(() => parseCsv(text, MAX_ROWS_SHOWN + 1), [text])
  if (!rows.length) return <Notice icon={FileQuestion} title="This file is empty" />
  const [head, ...body] = rows
  const shown = body.slice(0, MAX_ROWS_SHOWN - 1)
  return (
    <>
      <Table>
        <TableHeader className="sticky top-0 bg-muted">
          <TableRow>
            {head.map((cell, i) => (
              <TableHead key={i}>{cell}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((row, r) => (
            <TableRow key={r}>
              {head.map((_, c) => (
                <TableCell key={c} className="tabular-nums">
                  {row[c] ?? ""}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {body.length > shown.length && <p className="border-t px-4 py-2 text-xs text-muted-foreground">Showing the first {MAX_ROWS_SHOWN - 1} rows. Download the file to see the rest.</p>}
    </>
  )
}
