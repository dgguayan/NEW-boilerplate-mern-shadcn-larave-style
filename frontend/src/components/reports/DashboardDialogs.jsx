import { useEffect, useId, useMemo, useState } from "react"

import { errorMessage, listSaved } from "@/api/reports.api"
import { fieldClass } from "@/components/admin/shared"
import { ErrorNotice, Field } from "@/components/clients/shared.jsx"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { deniedMessage, VISIBILITY_LABELS } from "./messages.js"

/** A one-field dialog for a widget's title. */
export function WidgetTitleDialog({ widget, current, onClose, onSubmit }) {
  const formId = useId()
  const [title, setTitle] = useState(current)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Rename widget</DialogTitle>
          <DialogDescription>Only this widget’s title changes here. The report it shows keeps its own name.</DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={(event) => { event.preventDefault(); onSubmit(widget, title.trim()); onClose() }} className="grid gap-3">
          <Field label="Title">{(id) => <input id={id} className={fieldClass} value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={80} autoFocus />}</Field>
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={!title.trim() || title.trim() === current}>Rename</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Picks a saved report to add to the dashboard: the ones this person made and the ones shared with them. */
export function AddWidgetDialog({ taken, onClose, onAdd }) {
  const [state, setState] = useState({})
  const [query, setQuery] = useState("")
  const searchId = useId()

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([listSaved({ scope: "mine" }, { signal: controller.signal }), listSaved({ scope: "shared" }, { signal: controller.signal })])
      .then(([mine, shared]) => setState({ items: [...mine, ...shared.filter((s) => !mine.some((m) => m.id === s.id))] }))
      .catch((err) => { if (!controller.signal.aborted) setState({ error: errorMessage(err, "Couldn’t load your saved reports.") }) })
    return () => controller.abort()
  }, [])

  const shown = useMemo(() => (state.items || []).filter((item) => item.name.toLowerCase().includes(query.trim().toLowerCase())), [state.items, query])
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a widget</DialogTitle>
          <DialogDescription>Pick a saved report. It is added at the bottom, and you can move it from there. To add any other chart, use “Pin to dashboard” in its menu.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <label htmlFor={searchId} className="block text-sm font-medium">Search saved reports</label>
          <input id={searchId} className={fieldClass} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name" />
        </div>
        {state.error && <ErrorNotice message={state.error} />}
        {!state.items && !state.error && <div className="grid gap-2" aria-busy="true"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>}
        {state.items && state.items.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">You have no saved reports yet. Build one in the builder, or save a card from any tab.</p>}
        {state.items && state.items.length > 0 && shown.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">No saved report has that name.</p>}
        {shown.length > 0 && (
          <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border" aria-label="Saved reports">
            {shown.map((item) => (
              <li key={item.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{item.unavailable ? deniedMessage(item.reason) : item.mine ? "Saved by you" : `Saved by ${item.ownerName || "a former account"}`}</span>
                </span>
                <Badge variant="outline">{VISIBILITY_LABELS[item.visibility]}</Badge>
                <Button size="sm" variant="outline" aria-label={`Add ${item.name}`} disabled={item.unavailable} onClick={() => { onAdd(item); onClose() }}>
                  {taken.has(item.id) ? "Add again" : "Add"}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

