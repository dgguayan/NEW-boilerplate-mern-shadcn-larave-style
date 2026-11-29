import { File, FileImage, FileSpreadsheet, FileText, FileType, Folder, Presentation, Braces, Globe, Lock, Users } from "lucide-react"

import * as docsApi from "@/api/documents.api"
import { loadViewer } from "@/components/document-viewer/utils"

export { formatFileSize } from "@/components/document-viewer/utils"

export const TYPE_META = {
  folder: { label: "Folder", icon: Folder },
  pdf: { label: "PDF", icon: FileText },
  png: { label: "Image", icon: FileImage },
  jpg: { label: "Image", icon: FileImage },
  gif: { label: "Image", icon: FileImage },
  webp: { label: "Image", icon: FileImage },
  txt: { label: "Text", icon: FileType },
  md: { label: "Markdown", icon: FileType },
  csv: { label: "CSV", icon: FileSpreadsheet },
  json: { label: "JSON", icon: Braces },
  docx: { label: "Word", icon: FileText },
  xlsx: { label: "Excel", icon: FileSpreadsheet },
  pptx: { label: "PowerPoint", icon: Presentation },
}
export const typeMeta = (type) => TYPE_META[type] || { label: "File", icon: File }

/** Filter options: images share one entry. */
export const TYPE_OPTIONS = [
  { value: "folder", label: "Folders" },
  { value: "pdf", label: "PDF" },
  { value: "image", label: "Images" },
  { value: "text", label: "Text and Markdown" },
  { value: "csv", label: "CSV" },
  { value: "office", label: "Word, Excel, PowerPoint" },
  { value: "other", label: "Other" },
]
export function typeGroup(type) {
  if (["png", "jpg", "gif", "webp"].includes(type)) return "image"
  if (["txt", "md", "json"].includes(type)) return "text"
  if (["docx", "xlsx", "pptx"].includes(type)) return "office"
  if (["folder", "pdf", "csv"].includes(type)) return type
  return "other"
}

export const ACCESS_META = {
  private: { label: "Private", long: "Private", icon: Lock, description: "Only the owner, and people it’s shared with by name, can see it." },
  view: { label: "Everyone can view", long: "Everyone can view", icon: Globe, description: "Everyone in the workspace can view and download it." },
  edit: { label: "Everyone can edit", long: "Everyone can edit", icon: Users, description: "Everyone in the workspace can view it, rename it, upload new versions and add files." },
}
export const ACCESS_OPTIONS = Object.entries(ACCESS_META).map(([value, m]) => ({ value, label: m.label }))

export const ACCEPT = ".pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.md,.csv,.json,.docx,.xlsx,.pptx"

export const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`
export const extOf = (name) => String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || ""
export const baseName = (name) => String(name).replace(/\.[^.]+$/, "").trim() || "Untitled"

/** A JSON error message from a request made with responseType "blob". */
export async function readError(err, fallback) {
  const data = err?.response?.data
  if (data instanceof Blob) {
    try {
      const json = JSON.parse(await data.text())
      return json.errors?.join(" ") || json.message || fallback
    } catch {
      return fallback
    }
  }
  return docsApi.errorMessage(err, fallback)
}

/** Downloads a version of a file (the current one by default) under its own name. */
export async function downloadItem(item, version) {
  const res = await docsApi.fetchContent(item._id, { version, download: true })
  const url = URL.createObjectURL(res.data)
  const a = document.createElement("a")
  a.href = url
  const ext = version ? item.versions?.find((v) => v.no === version)?.ext : null
  a.download = ext ? `${item.name}.${ext}` : item.file?.fileName || item.name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

/* ── What the browser reads from a file ─────────────────
 * Page count, a first-page preview image and the text for "search inside documents", read here in
 * the browser and saved on the item. Nothing is sent anywhere but this app's own server. */

const MAX_TEXT = 190000
const THUMB_WIDTH = 360

function canvasToDataUrl(canvas) {
  const webp = canvas.toDataURL("image/webp", 0.82)
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.82)
}

async function imageThumbnail(blob) {
  const bitmap = await createImageBitmap(blob)
  const scale = Math.min(1, THUMB_WIDTH / bitmap.width)
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close?.()
  return canvasToDataUrl(canvas)
}

async function pdfDetails(blob) {
  const { preloadPdfjs } = await loadViewer()
  const pdfjs = await preloadPdfjs()
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false, enableXfa: false }).promise
  try {
    const first = await pdf.getPage(1)
    const viewport = first.getViewport({ scale: 1 })
    const scale = THUMB_WIDTH / viewport.width
    const canvas = document.createElement("canvas")
    const scaled = first.getViewport({ scale })
    canvas.width = Math.round(scaled.width)
    canvas.height = Math.round(Math.min(scaled.height, scaled.width * 1.5))
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "#fff"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await first.render({ canvasContext: ctx, viewport: scaled }).promise
    let text = ""
    for (let n = 1; n <= Math.min(pdf.numPages, 200) && text.length < MAX_TEXT; n++) {
      const page = n === 1 ? first : await pdf.getPage(n)
      const content = await page.getTextContent()
      text += content.items.map((i) => i.str).join(" ") + "\n"
    }
    return { pages: pdf.numPages, thumbnail: canvasToDataUrl(canvas), text: text.slice(0, MAX_TEXT) }
  } finally {
    pdf.destroy()
  }
}

/** Reads a file's details and saves them on the item. Quietly does nothing it can't do. */
export async function deriveDetails(item, blob) {
  const preview = item.file?.preview
  try {
    let data = null
    if (preview === "pdf") data = await pdfDetails(blob)
    else if (preview === "image") data = { thumbnail: await imageThumbnail(blob) }
    else if (preview === "text" || preview === "table") data = { text: (await blob.text()).slice(0, MAX_TEXT) }
    if (!data) return null
    const res = await docsApi.setDerived(item._id, { version: item.file.no, ...data })
    return res.data.data
  } catch {
    return null
  }
}
