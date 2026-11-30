import { useEffect, useState } from "react"
import { Download, FileText, Mic, Users, X } from "lucide-react"

import * as messagesApi from "@/api/messages.api"
import { formatFileSize } from "@/components/documents/lib"
import { initials } from "@/components/admin/shared"
import { cn } from "@/lib/utils"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { durationText } from "./lib"

/* ── Signed file links ────────────────────────────────── */

// Files load through short-lived links signed for the signed-in person. Requests made in the
// same moment are sent together; links are reused until shortly before they expire.
const cache = new Map() // fileId → { url, expiresAt }
const waiting = new Map() // fileId → [resolve]
let timer = null
const fresh = (entry) => entry && new Date(entry.expiresAt).getTime() - Date.now() > 60_000

async function flush() {
  timer = null
  const ids = [...waiting.keys()]
  const resolvers = new Map(waiting)
  waiting.clear()
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100)
    let links = {}
    try {
      links = (await messagesApi.fileLinks(batch)).data.data.links
    } catch {
      /* resolved as unavailable below */
    }
    for (const id of batch) {
      const link = links[id]
      if (link) cache.set(id, { url: `${messagesApi.API_BASE}${link.url}`, expiresAt: link.expiresAt })
      for (const resolve of resolvers.get(id) || []) resolve(link ? cache.get(id).url : null)
    }
  }
}

export function fileUrl(fileId) {
  const hit = cache.get(fileId)
  if (fresh(hit)) return Promise.resolve(hit.url)
  return new Promise((resolve) => {
    waiting.set(fileId, [...(waiting.get(fileId) || []), resolve])
    timer ??= setTimeout(flush, 30)
  })
}

/** The link for a file: undefined while loading, null when it isn't available to this person. */
export function useFileUrl(fileId) {
  const [url, setUrl] = useState(() => (fresh(cache.get(fileId)) ? cache.get(fileId).url : undefined))
  useEffect(() => {
    if (!fileId) return undefined
    let cancelled = false
    let refresh
    const load = () =>
      fileUrl(fileId).then((u) => {
        if (cancelled) return
        setUrl(u)
        const entry = cache.get(fileId)
        if (entry) refresh = setTimeout(load, Math.max(30_000, new Date(entry.expiresAt).getTime() - Date.now() - 60_000))
      })
    load()
    return () => {
      cancelled = true
      clearTimeout(refresh)
    }
  }, [fileId])
  return url
}

/* ── Avatars ──────────────────────────────────────────── */

export function PresenceDot({ online, className }) {
  if (!online) return null
  return <span className={cn("absolute right-0 bottom-0 size-2.5 rounded-full bg-emerald-500 ring-2 ring-background", className)} aria-hidden="true" />
}

/** A person's initials, or a group's photo (or group icon), with an online dot for people. */
export function ConversationAvatar({ conversation, name, online, size = "default", className }) {
  const photo = useFileUrl(conversation?.photoFileId || null)
  const group = conversation?.type === "group"
  const label = name ?? conversation?.name ?? ""
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <Avatar size={size}>
        {group && conversation.photoFileId && photo && <AvatarImage src={photo} alt="" />}
        <AvatarFallback className="bg-muted text-xs font-medium text-muted-foreground">
          {group ? <Users className="size-4" aria-hidden="true" /> : initials(label)}
        </AvatarFallback>
      </Avatar>
      <PresenceDot online={online} />
    </span>
  )
}

/* ── Attachments in messages ──────────────────────────── */

function ImageAttachment({ attachment, onOpen }) {
  const url = useFileUrl(attachment.fileId)
  const ratio = attachment.width && attachment.height ? `${attachment.width} / ${attachment.height}` : "4 / 3"
  if (url === null) return <Unavailable name={attachment.name} />
  return (
    <button
      type="button"
      onClick={() => url && onOpen(attachment, url)}
      className="block max-w-full cursor-zoom-in overflow-hidden rounded-lg bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      style={{ aspectRatio: ratio, width: `min(100%, ${Math.max(Math.min(attachment.width || 320, 320), 96)}px)` }}
      aria-label={`Open image ${attachment.name}`}
    >
      {url && <img src={url} alt={attachment.name} className="size-full object-cover" loading="lazy" />}
    </button>
  )
}

function VideoAttachment({ attachment }) {
  const url = useFileUrl(attachment.fileId)
  if (url === null) return <Unavailable name={attachment.name} />
  return (
    <video
      controls
      preload="metadata"
      src={url || undefined}
      className="max-h-80 w-80 max-w-full rounded-lg bg-black"
      aria-label={`Video ${attachment.name}`}
    />
  )
}

function AudioAttachment({ attachment }) {
  const url = useFileUrl(attachment.fileId)
  const voice = attachment.kind === "voice"
  if (url === null) return <Unavailable name={attachment.name} />
  return (
    <div className="flex w-72 max-w-full flex-col gap-1">
      <span className="flex items-center gap-1.5 text-xs opacity-80">
        {voice ? <Mic className="size-3.5" aria-hidden="true" /> : <FileText className="size-3.5" aria-hidden="true" />}
        {voice ? "Voice message" : attachment.name}
        {attachment.durationMs ? ` · ${durationText(attachment.durationMs)}` : ""}
      </span>
      <audio controls preload="metadata" src={url || undefined} className="h-10 w-full" aria-label={voice ? "Voice message" : `Audio ${attachment.name}`} />
    </div>
  )
}

function FileAttachment({ attachment, mine }) {
  const url = useFileUrl(attachment.fileId)
  if (url === null) return <Unavailable name={attachment.name} />
  return (
    <div className={cn("flex w-72 max-w-full items-center gap-3 rounded-lg border p-2", mine ? "border-primary-foreground/20" : "bg-background")}>
      <FileText className="size-8 shrink-0 opacity-70" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={attachment.name}>{attachment.name}</p>
        <p className="text-xs opacity-70">{formatFileSize(attachment.size)}</p>
      </div>
      <Button asChild={Boolean(url)} variant="ghost" size="icon" disabled={!url} aria-label={`Download ${attachment.name}`} title="Download">
        {url ? (
          <a href={`${url}&download=1`} download={attachment.name}>
            <Download />
          </a>
        ) : (
          <Download />
        )}
      </Button>
    </div>
  )
}

function Unavailable({ name }) {
  return <p className="text-xs italic opacity-70">{name ? `“${name}” is no longer available.` : "This file is no longer available."}</p>
}

export function Attachments({ attachments, mine, onOpenImage }) {
  return (
    <div className="flex flex-col gap-1.5">
      {attachments.map((a) =>
        a.kind === "image" ? (
          <ImageAttachment key={a.fileId} attachment={a} onOpen={onOpenImage} />
        ) : a.kind === "video" ? (
          <VideoAttachment key={a.fileId} attachment={a} />
        ) : a.kind === "audio" || a.kind === "voice" ? (
          <AudioAttachment key={a.fileId} attachment={a} />
        ) : (
          <FileAttachment key={a.fileId} attachment={a} mine={mine} />
        )
      )}
    </div>
  )
}

/** Full-size image with a download button. */
export function ImageViewer({ image, onClose }) {
  return (
    <Dialog open={Boolean(image)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} className="max-h-[95svh] w-auto max-w-[95vw] gap-2 border-0 bg-transparent p-0 shadow-none sm:max-w-[95vw]">
        <DialogTitle className="sr-only">{image?.attachment.name}</DialogTitle>
        <DialogDescription className="sr-only">Full-size image</DialogDescription>
        <div className="flex justify-end gap-1">
          <Button asChild variant="secondary" size="sm">
            <a href={`${image?.url}&download=1`} download={image?.attachment.name}>
              <Download data-icon="inline-start" />
              Download
            </a>
          </Button>
          <Button variant="secondary" size="icon" className="size-8" onClick={onClose} aria-label="Close">
            <X />
          </Button>
        </div>
        {image && <img src={image.url} alt={image.attachment.name} className="max-h-[85svh] max-w-[95vw] rounded-lg object-contain" />}
      </DialogContent>
    </Dialog>
  )
}
