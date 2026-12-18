import { useId, useState } from "react"
import { LoaderCircle, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { createNote, deleteNote, errorMessage } from "@/api/reports.api"
import { fieldClass } from "@/components/admin/shared"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { noteDay } from "./builder.js"

const today = () => new Date().toLocaleDateString("en-CA")

/**
 * The notes on one saved report: a list with the author and day, a delete button on the ones this viewer may remove,
 * and a form to add one. Notes on a time series also show as markers on its chart.
 */
export function NotesPanel({ reportId, notes, onChanged, className, bare = false }) {
  const dateId = useId()
  const textId = useId()
  const [date, setDate] = useState(today)
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(null)

  async function add(event) {
    event.preventDefault()
    setBusy(true)
    try {
      await createNote(reportId, { date, text: text.trim() })
      setText("")
      onChanged()
    } catch (err) {
      toast.error(errorMessage(err, "Couldn’t add the note."))
    } finally {
      setBusy(false)
    }
  }

  const ask = (note) => setConfirm({
    title: "Delete this note?", description: "It’s removed from the chart for everyone who can see this report.", action: "Delete note", destructive: true,
    onConfirm: async () => {
      try {
        await deleteNote(note.id)
        toast.success("Note deleted")
        onChanged()
      } catch (err) {
        toast.error(errorMessage(err, "Couldn’t delete the note."))
      }
    },
  })

  return (
    <section id={bare ? undefined : "report-notes"} className={cn("rounded-xl border bg-card p-4", className)} aria-label="Notes">
      {!bare && <h2 className="text-sm font-semibold">Notes</h2>}
      {!bare && <p className="text-xs text-muted-foreground">Mark what happened on a day, like a launch or a price change. Time series show the note on that day.</p>}
      {notes.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">No notes yet.</p>
      ) : (
        <ul className="mt-2 divide-y">
          {notes.map((note) => (
            <li key={note.id} className="flex items-start gap-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <p className="break-words">{note.text}</p>
                <p className="text-xs text-muted-foreground">{noteDay(note.date)} · {note.createdByName || "Former account"}</p>
              </div>
              {note.canDelete && (
                <Button variant="ghost" size="icon-sm" aria-label={`Delete the note from ${noteDay(note.date)}`} onClick={() => ask(note)}><Trash2 aria-hidden="true" /></Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="mt-3 grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
        <div className="space-y-1">
          <label htmlFor={dateId} className="block text-sm font-medium">Day</label>
          <input id={dateId} type="date" className={fieldClass} value={date} onChange={(e) => setDate(e.target.value)} required />
        </div>
        <div className="space-y-1">
          <label htmlFor={textId} className="block text-sm font-medium">Note</label>
          <input id={textId} className={fieldClass} value={text} onChange={(e) => setText(e.target.value)} maxLength={200} required placeholder="What happened?" />
        </div>
        <Button type="submit" disabled={busy || !text.trim() || !date}>{busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Add note</Button>
      </form>
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </section>
  )
}
