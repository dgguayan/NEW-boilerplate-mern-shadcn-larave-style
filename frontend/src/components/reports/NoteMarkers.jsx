import { useEffect, useId, useState } from "react"
import { LoaderCircle } from "lucide-react"
import { toast } from "sonner"

import { createNote, errorMessage, listNotes } from "@/api/reports.api"
import { fieldClass } from "@/components/admin/shared"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { noteDay } from "./builder.js"
import { NotesPanel } from "./NotesPanel.jsx"

export const NOTE_LIMIT = 200

/**
 * A note on a time series: a small flag at the top of a dashed line. The browser's own tooltip names author, date and text, and
 * Enter or a click opens the list of notes (where an allowed person can delete one).
 */
export function NoteMarker({ viewBox, notes, onOpen }) {
  const text = notes.map((n) => `${String(n.date).slice(0, 10)}, ${n.createdByName || "Someone"}: ${n.text}`).join("\n")
  const x = viewBox?.x ?? 0
  const y = viewBox?.y ?? 0
  return (
    <g
      tabIndex={0}
      role={onOpen ? "button" : "img"}
      aria-label={`${notes.length === 1 ? "Note" : `${notes.length} notes`}: ${text}`}
      className={`outline-none focus-visible:[&>circle]:stroke-ring ${onOpen ? "cursor-pointer" : "cursor-help"}`}
      onClick={onOpen}
      onKeyDown={(event) => { if (onOpen && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onOpen() } }}
    >
      <title>{text}</title>
      <circle cx={x} cy={y + 6} r={6} fill="var(--chart-4)" stroke="var(--background)" strokeWidth={1.5} />
      <text x={x} y={y + 9.5} textAnchor="middle" fontSize={9} fontWeight={700} fill="var(--background)" pointerEvents="none">{notes.length > 1 ? notes.length : "i"}</text>
    </g>
  )
}

/**
 * The date labels of a time series, each one a button: a click (or Enter) on a date asks to add a note on it.
 * `rows` are the chart rows, so the label maps back to its day.
 */
export function DateTick({ x, y, payload, rows, onPick }) {
  const row = rows.find((r) => r.label === payload?.value)
  if (!row?.key) return <g transform={`translate(${x},${y})`}><text dy={16} textAnchor="middle" className="fill-muted-foreground">{payload?.value}</text></g>
  return (
    <g
      transform={`translate(${x},${y})`}
      role="button"
      tabIndex={0}
      aria-label={`Add a note on ${payload.value}`}
      className="cursor-pointer outline-none hover:[&>text]:underline focus-visible:[&>text]:underline focus-visible:[&>text]:fill-foreground"
      // The chart opens a group's records on a click; a click on its date label is for the note only.
      onClick={(event) => { event.stopPropagation(); onPick(row) }}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPick(row) } }}
    >
      <title>Add a note on {payload.value}</title>
      <text dy={16} textAnchor="middle" className="fill-muted-foreground">{payload.value}</text>
    </g>
  )
}

/** The small "Add note" form: a day and up to 200 characters. `date` is the day it starts on (the one that was clicked). */
export function AddNoteDialog({ reportId, date, onClose, onAdded }) {
  const formId = useId()
  const dayId = useId()
  const textId = useId()
  const [day, setDay] = useState(String(date || "").slice(0, 10) || new Date().toLocaleDateString("en-CA"))
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError("")
    try {
      await createNote(reportId, { date: day, text: text.trim() })
      toast.success("Note added")
      onAdded()
      onClose()
    } catch (err) {
      setError(errorMessage(err, "Couldn’t add the note."))
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Add note</DialogTitle>
          <DialogDescription>Marks what happened on {day ? noteDay(day) : "a day"}. Everyone who can see this report sees it.</DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={submit} className="grid gap-3">
          <div className="space-y-1">
            <label htmlFor={dayId} className="block text-sm font-medium">Day</label>
            <input id={dayId} type="date" className={fieldClass} value={day} onChange={(e) => setDay(e.target.value)} required />
          </div>
          <div className="space-y-1">
            <label htmlFor={textId} className="block text-sm font-medium">Note</label>
            <input id={textId} className={fieldClass} value={text} onChange={(e) => setText(e.target.value)} maxLength={NOTE_LIMIT} required autoFocus placeholder="What happened?" aria-describedby={`${textId}-count`} />
            <p id={`${textId}-count`} className="text-right text-xs tabular-nums text-muted-foreground">{text.length}/{NOTE_LIMIT}</p>
          </div>
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy || !text.trim() || !day}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Add note
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** A report's notes in a dialog: the list (delete only on the ones this person may remove) and the form to add one. */
export function NotesDialog({ reportId, title, notes, onChanged, onClose }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Notes on “{title}”</DialogTitle>
          <DialogDescription>Notes show on the chart on the day they mark.</DialogDescription>
        </DialogHeader>
        <NotesPanel reportId={reportId} notes={notes} onChanged={onChanged} className="border-0 p-0" bare />
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** A saved report's notes: loads them while `enabled`, and reloads on `reload()`. Another report's notes are never shown. */
export function useReportNotes(id, { enabled = true } = {}) {
  const [notes, setNotes] = useState([])
  const [version, setVersion] = useState(0)
  // Another report's notes are not this one's, even while its own are on their way.
  useEffect(() => setNotes([]), [id, enabled])
  useEffect(() => {
    if (!id || !enabled) return undefined
    const controller = new AbortController()
    // Notes are extra: the report still opens without them.
    listNotes(id, { signal: controller.signal }).then(setNotes).catch(() => {})
    return () => controller.abort()
  }, [id, enabled, version])
  return { notes, reload: () => setVersion((v) => v + 1) }
}
