import { useCallback, useEffect, useRef, useState } from "react"
import { CornerUpLeft, LoaderCircle, Mic, Paperclip, Pencil, RotateCcw, SendHorizontal, Smile, Square, Trash2, X } from "lucide-react"
import { toast } from "sonner"

import * as messagesApi from "@/api/messages.api"
import { formatFileSize } from "@/components/documents/lib"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { EmojiPicker } from "./EmojiPicker"
import { ACCEPT, MAX_FILES, attachmentWord, durationText, fileProblem, kindOf, mediaDetails, readDraft, writeDraft } from "./lib"

const MAX_TEXT = 4000
const MAX_VOICE_MS = 5 * 60 * 1000

/* ── Uploads waiting to be sent ───────────────────────── */

let nextKey = 1

function useUploads(conversationId) {
  const [items, setItems] = useState([])
  const controllers = useRef(new Map())

  const patch = (key, p) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...p } : i)))

  const start = useCallback(
    async (item) => {
      const controller = new AbortController()
      controllers.current.set(item.key, controller)
      patch(item.key, { status: "uploading", progress: 0, error: null })
      try {
        const details = item.details ?? (await mediaDetails(item.file))
        const res = await messagesApi.uploadAttachment(
          conversationId,
          item.file,
          { ...details, ...(item.voice && { voice: "1" }) },
          { signal: controller.signal, onProgress: (p) => patch(item.key, { progress: p }) }
        )
        patch(item.key, { status: "done", progress: 1, upload: res.data.data })
      } catch (err) {
        if (controller.signal.aborted) return
        patch(item.key, { status: "failed", error: messagesApi.errorMessage(err, "The upload failed.") })
      } finally {
        controllers.current.delete(item.key)
      }
    },
    [conversationId]
  )

  const itemsRef = useRef(items)
  itemsRef.current = items

  const add = useCallback(
    (files, extra = {}) => {
      const room = MAX_FILES - itemsRef.current.length
      const accepted = []
      for (const file of files) {
        const problem = fileProblem(file)
        if (problem) toast.error(problem)
        else if (accepted.length >= room) {
          toast.error(`You can send up to ${MAX_FILES} files in one message.`)
          break
        } else accepted.push({ key: nextKey++, file, kind: extra.voice ? "voice" : kindOf(file.name), status: "queued", progress: 0, ...extra })
      }
      if (!accepted.length) return
      itemsRef.current = [...itemsRef.current, ...accepted]
      setItems(itemsRef.current)
      accepted.forEach(start)
    },
    [start]
  )

  const remove = useCallback((item) => {
    controllers.current.get(item.key)?.abort()
    if (item.upload) messagesApi.cancelUpload(item.upload.id).catch(() => {})
    setItems((list) => list.filter((i) => i.key !== item.key))
  }, [])

  const reset = useCallback(() => setItems([]), [])

  // Uploads left behind when the conversation changes are cancelled (the server also clears them after a day).
  useEffect(
    () => () => {
      for (const c of controllers.current.values()) c.abort()
    },
    [conversationId]
  )

  return { items, add, remove, retry: start, reset }
}

function UploadTray({ uploads }) {
  if (!uploads.items.length) return null
  return (
    <ul className="flex gap-2 overflow-x-auto px-3 pt-2" aria-label="Files to send">
      {uploads.items.map((item) => (
        <li key={item.key} className="relative flex w-48 shrink-0 flex-col gap-1 rounded-lg border bg-background p-2">
          <div className="flex items-start gap-2">
            {item.kind === "image" ? (
              <Preview file={item.file} />
            ) : (
              <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-[0.625rem] font-medium uppercase text-muted-foreground">
                {item.kind === "voice" ? <Mic className="size-4" aria-hidden="true" /> : item.file.name.split(".").pop()}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium" title={item.file.name}>{item.kind === "voice" ? "Voice message" : item.file.name}</p>
              <p className="text-[0.6875rem] text-muted-foreground">
                {item.kind === "voice" && item.details?.durationMs ? durationText(item.details.durationMs) : formatFileSize(item.file.size)}
              </p>
            </div>
            <Button variant="ghost" size="icon" className="-mt-1 -mr-1 size-6" onClick={() => uploads.remove(item)} aria-label={`Remove ${item.file.name}`}>
              <X />
            </Button>
          </div>
          {item.status === "uploading" || item.status === "queued" ? (
            <Progress value={Math.round(item.progress * 100)} className="h-1" aria-label={`Uploading ${item.file.name}`} />
          ) : item.status === "failed" ? (
            <div className="flex items-center justify-between gap-1">
              <p className="line-clamp-2 text-[0.6875rem] text-destructive" role="alert">{item.error}</p>
              <Button variant="outline" size="sm" className="h-6 shrink-0 px-1.5 text-xs" onClick={() => uploads.retry(item)}>
                <RotateCcw data-icon="inline-start" />
                Retry
              </Button>
            </div>
          ) : (
            <p className="text-[0.6875rem] text-muted-foreground">Ready</p>
          )}
        </li>
      ))}
    </ul>
  )
}

function Preview({ file }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    const u = URL.createObjectURL(file)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [file])
  return url ? <img src={url} alt="" className="size-10 shrink-0 rounded-md object-cover" /> : <span className="size-10 shrink-0 rounded-md bg-muted" />
}

/* ── Voice recording ──────────────────────────────────── */

const VOICE_TYPES = [
  ["audio/webm;codecs=opus", "webm"],
  ["audio/ogg;codecs=opus", "ogg"],
  ["audio/mp4", "m4a"],
  ["audio/webm", "webm"],
]

function useRecorder(onDone) {
  const [recording, setRecording] = useState(null) // { startedAt }
  const [elapsed, setElapsed] = useState(0)
  const rec = useRef(null)

  const stop = useCallback((keep) => {
    const r = rec.current
    if (!r) return
    r.keep = keep
    if (r.recorder.state !== "inactive") r.recorder.stop()
  }, [])

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast.error("This browser can’t record audio.")
      return
    }
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      toast.error(err?.name === "NotAllowedError" ? "Microphone access is blocked. Allow it in your browser’s site settings to record voice messages." : "Couldn’t start the microphone.")
      return
    }
    const [mimeType, ext] = VOICE_TYPES.find(([t]) => MediaRecorder.isTypeSupported?.(t)) || ["", "webm"]
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
    const chunks = []
    const startedAt = Date.now()
    rec.current = { recorder, stream, keep: false }
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop())
      const { keep } = rec.current || {}
      rec.current = null
      setRecording(null)
      const durationMs = Date.now() - startedAt
      if (!keep) return
      if (durationMs < 700) return toast.error("That recording was too short.")
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" })
      onDone(new File([blob], `voice-message.${ext}`, { type: blob.type }), durationMs)
    }
    recorder.start(250)
    setElapsed(0)
    setRecording({ startedAt })
  }

  useEffect(() => {
    if (!recording) return undefined
    const t = setInterval(() => {
      const ms = Date.now() - recording.startedAt
      setElapsed(ms)
      if (ms >= MAX_VOICE_MS) stop(true)
    }, 250)
    return () => clearInterval(t)
  }, [recording, stop])

  useEffect(() => () => stop(false), [stop])

  return { recording: Boolean(recording), elapsed, start, stop }
}

/* ── Composer ─────────────────────────────────────────── */

/**
 * Writing a message: text (kept as a draft per chat), emoji, files, voice notes, replying and
 * editing. Enter sends, Shift+Enter starts a new line.
 */
export function Composer({ conversation, me, replyTo, editing, onCancelReply, onCancelEdit, onSend, onSaveEdit, onTyping, disabledReason }) {
  // The Thread remounts per conversation, so the draft is read once here.
  const [text, setText] = useState(() => readDraft(me, conversation.id))
  const [saving, setSaving] = useState(false)
  const box = useRef(null)
  const typingSent = useRef(0)
  const uploads = useUploads(conversation.id)
  const recorder = useRecorder((file, durationMs) => uploads.add([file], { voice: true, details: { durationMs } }))

  // Editing borrows the box; the draft comes back afterwards.
  const editingId = editing?.id
  const wasEditing = useRef(false)
  useEffect(() => {
    if (editingId) {
      wasEditing.current = true
      setText(editing.text)
    } else if (wasEditing.current) {
      wasEditing.current = false
      setText(readDraft(me, conversation.id))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId])

  useEffect(() => {
    if (replyTo || editing) box.current?.focus()
  }, [replyTo, editing])

  // Grow with the text, up to a limit.
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 192)}px`
  }, [text])

  const stopTyping = useCallback(() => {
    if (typingSent.current) {
      typingSent.current = 0
      onTyping(false)
    }
  }, [onTyping])

  // "Stopped typing" goes out when leaving the chat, not on every re-render.
  const stopRef = useRef(stopTyping)
  stopRef.current = stopTyping
  useEffect(() => () => stopRef.current(), [])

  // Ready to type on opening a chat, where there's a mouse (phones would pop up the keyboard).
  useEffect(() => {
    if (window.matchMedia?.("(pointer: fine)").matches) box.current?.focus({ preventScroll: true })
  }, [])

  const change = (value) => {
    setText(value)
    if (editing) return
    writeDraft(me, conversation.id, value)
    const now = Date.now()
    if (value.trim() && now - typingSent.current > 2500) {
      if (onTyping(true)) typingSent.current = now
    } else if (!value.trim()) stopTyping()
  }

  const busy = uploads.items.some((i) => i.status !== "done")
  const ready = uploads.items.filter((i) => i.status === "done")
  const trimmed = text.trim()
  const tooLong = trimmed.length > MAX_TEXT
  const canSend = !disabledReason && !busy && !tooLong && (trimmed || ready.length) && !recorder.recording

  const submit = async () => {
    if (editing) {
      if (!trimmed && !editing.attachments?.length) return toast.error("A message can’t be empty. Unsend it instead.")
      if (tooLong) return
      setSaving(true)
      try {
        await onSaveEdit(editing, trimmed)
        onCancelEdit()
      } finally {
        setSaving(false)
      }
      return
    }
    if (!canSend) {
      if (busy) toast.error("Wait for the files to finish uploading, or remove the ones that failed.")
      return
    }
    onSend({ text: trimmed, attachments: ready.map((i) => i.upload) })
    setText("")
    writeDraft(me, conversation.id, "")
    uploads.reset()
    stopTyping()
  }

  const onKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      submit()
    } else if (e.key === "Escape") {
      if (editing) onCancelEdit()
      else if (replyTo) onCancelReply()
    }
  }

  const onPaste = (e) => {
    const files = [...(e.clipboardData?.files || [])]
    if (files.length && !editing) {
      e.preventDefault()
      uploads.add(files)
    }
  }

  const insertEmoji = (emoji) => {
    const el = box.current
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    const next = text.slice(0, start) + emoji + text.slice(end)
    change(next)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + emoji.length, start + emoji.length)
    })
  }

  const fileInput = useRef(null)

  if (disabledReason) {
    return <div className="border-t px-4 py-3 text-center text-sm text-muted-foreground">{disabledReason}</div>
  }

  return (
    <div
      className="border-t bg-background pb-[env(safe-area-inset-bottom)]"
      onDragOver={(e) => {
        if (!editing && e.dataTransfer?.types?.includes("Files")) e.preventDefault()
      }}
      onDrop={(e) => {
        if (editing || !e.dataTransfer?.files?.length) return
        e.preventDefault()
        uploads.add([...e.dataTransfer.files])
      }}
    >
      {(replyTo || editing) && (
        <div className="flex items-center gap-2 border-b px-3 py-2 text-sm">
          {editing ? <Pencil className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <CornerUpLeft className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium">{editing ? "Editing message" : `Replying to ${replyTo.senderId === me ? "yourself" : replyTo.senderName}`}</p>
            {replyTo && <p className="truncate text-xs text-muted-foreground">{replyTo.text || attachmentWord(replyTo.attachments?.[0]?.kind)}</p>}
          </div>
          <Button variant="ghost" size="icon" className="size-7" onClick={editing ? onCancelEdit : onCancelReply} aria-label={editing ? "Cancel editing" : "Cancel reply"}>
            <X />
          </Button>
        </div>
      )}
      <UploadTray uploads={uploads} />
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          uploads.add([...e.target.files])
          e.target.value = ""
        }}
      />
      {recorder.recording ? (
        <div className="flex items-center gap-2 px-3 py-2" role="status" aria-live="polite">
          <span className="size-2.5 animate-pulse rounded-full bg-destructive" aria-hidden="true" />
          <span className="flex-1 text-sm tabular-nums">Recording {durationText(recorder.elapsed)}</span>
          <Button variant="ghost" size="sm" onClick={() => recorder.stop(false)}>
            <Trash2 data-icon="inline-start" />
            Cancel
          </Button>
          <Button size="sm" onClick={() => recorder.stop(true)}>
            <Square data-icon="inline-start" />
            Stop
          </Button>
        </div>
      ) : (
        <div className="flex items-end gap-1 px-2 py-2">
          {!editing && (
            <Button variant="ghost" size="icon" onClick={() => fileInput.current?.click()} aria-label="Attach files" title="Attach files (up to 25 MB each)">
              <Paperclip />
            </Button>
          )}
          <EmojiPicker
            align="start"
            onPick={insertEmoji}
            trigger={
              <Button variant="ghost" size="icon" aria-label="Insert an emoji" title="Emoji">
                <Smile />
              </Button>
            }
          />
          <div className="min-w-0 flex-1">
            <label htmlFor="message-composer" className="sr-only">
              {editing ? "Edit your message" : `Message ${conversation.name}`}
            </label>
            <textarea
              id="message-composer"
              ref={box}
              rows={1}
              value={text}
              onChange={(e) => change(e.target.value)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onBlur={stopTyping}
              placeholder={editing ? "Edit your message" : "Write a message"}
              aria-invalid={tooLong || undefined}
              aria-describedby={tooLong ? "composer-error" : undefined}
              className="block max-h-48 min-h-9 w-full resize-none rounded-lg border border-input bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30"
            />
            {tooLong && (
              <p id="composer-error" className="mt-1 text-xs text-destructive">
                {trimmed.length - MAX_TEXT} characters over the 4,000 limit.
              </p>
            )}
          </div>
          {!editing && !trimmed && !ready.length && !busy ? (
            <Button variant="ghost" size="icon" onClick={recorder.start} aria-label="Record a voice message" title="Record a voice message">
              <Mic />
            </Button>
          ) : (
            <Button
              size="icon"
              onClick={submit}
              disabled={editing ? saving || tooLong : !canSend}
              aria-label={editing ? "Save the edit" : "Send"}
              title={editing ? "Save" : busy ? "Waiting for uploads" : "Send"}
              className={cn(busy && "cursor-wait")}
            >
              {saving || busy ? <LoaderCircle className="animate-spin" /> : <SendHorizontal />}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
