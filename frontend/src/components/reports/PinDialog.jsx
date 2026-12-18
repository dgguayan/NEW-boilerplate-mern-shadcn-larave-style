import { useEffect, useId, useState } from "react"
import { LoaderCircle } from "lucide-react"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"

import { createDashboard, errorMessage, getDashboard, listDashboards, updateDashboard } from "@/api/reports.api"
import { fieldClass } from "@/components/admin/shared"
import { ErrorNotice, Field } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { appendWidget, newWidgetId, pinChoices } from "./builder.js"
import { pinToDashboard } from "./pinning.js"
import { isConflict } from "./saver.js"

const NEW = "__new"

/**
 * Pins a report to a dashboard: it is added at the bottom of the grid. `widget` is `{ savedReportId | config, chart, title }`.
 * Lists the dashboards this person can edit; with none, it offers to create one by name.
 */
export function PinDialog({ widget, onClose }) {
  const formId = useId()
  const navigate = useNavigate()
  const [dashboards, setDashboards] = useState(null)
  const [choice, setChoice] = useState("")
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    const controller = new AbortController()
    listDashboards({ signal: controller.signal })
      .then((items) => {
        const { options, initial } = pinChoices(items.filter((d) => d.canEdit))
        setDashboards(options)
        setChoice(initial || NEW)
      })
      .catch((err) => { if (!controller.signal.aborted) setError(errorMessage(err, "Couldn’t load your dashboards.")) })
    return () => controller.abort()
  }, [])

  const creating = choice === NEW

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError("")
    try {
      const entry = { id: newWidgetId(), ...widget }
      let target
      if (creating) {
        target = await createDashboard({ name: name.trim(), widgets: appendWidget([], entry) })
      } else {
        // The widgets already there go back exactly as they were read, then the new one. If the dashboard was saved elsewhere
        // meanwhile, it is read again and the widget goes onto that.
        target = await pinToDashboard({ id: choice, entry, get: getDashboard, update: updateDashboard })
      }
      toast.success(`Pinned to “${target.name}”`, { action: { label: "Open dashboard", onClick: () => navigate(`/reports/dashboards/${target.id}`) } })
      onClose()
    } catch (err) {
      setError(err?.code === "dashboard-full" ? err.message : isConflict(err) ? "This dashboard keeps changing in another tab or window. Try again in a moment." : errorMessage(err, "Couldn’t pin this report."))
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Pin to dashboard</DialogTitle>
          <DialogDescription>The report is added at the bottom of the dashboard. You can move it there later.</DialogDescription>
        </DialogHeader>
        {!dashboards && !error && <Skeleton className="h-9 w-full" aria-busy="true" />}
        {dashboards && (
          <form id={formId} onSubmit={submit} className="grid gap-3">
            {dashboards.length > 0 && (
              <Field label="Dashboard">
                {(id) => (
                  <select id={id} className={fieldClass} value={choice} onChange={(e) => setChoice(e.target.value)}>
                    {dashboards.map((d) => <option key={d.id} value={d.id} disabled={d.full}>{d.full ? `${d.name} (full)` : d.name}</option>)}
                    <option value={NEW}>New dashboard…</option>
                  </select>
                )}
              </Field>
            )}
            {creating && (
              <Field label="Dashboard name" hint={dashboards.length === 0 ? "You have no dashboards yet. This creates a private one." : dashboards.every((d) => d.full) ? "Your dashboards are full (24 widgets each). This creates a new private one." : "Private until you share it."}>
                {(id) => <input id={id} className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoFocus />}
              </Field>
            )}
          </form>
        )}
        {error && <ErrorNotice message={error} />}
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy || !dashboards || (creating && !name.trim())}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{creating ? "Create and pin" : "Pin"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
