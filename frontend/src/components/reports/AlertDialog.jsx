import { useEffect, useId, useState } from "react"
import { LoaderCircle } from "lucide-react"
import { toast } from "sonner"

import { createAlert, errorMessage, runReport, updateAlert } from "@/api/reports.api"
import { fieldClass } from "@/components/admin/shared"
import { ErrorNotice, Field } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { announceAutomationsChanged, alertBlock, changedBody, alertBody, alertNowQuery, alertToDraft, CHECKS, CONDITIONS, emptyAlert, RANGE_CHOICES } from "./automation.js"
import { formatChange, formatValue } from "./format.js"
import { canPreview, changeGoal, isMoneyGoal } from "./goalView.js"
import { ACCESS_MESSAGE, MONEY_MESSAGE } from "./messages.js"
import { RecipientPicker, useMembers } from "./RecipientPicker.jsx"
import { SingleNumberFields } from "./SingleNumberFields.jsx"

const ZONES = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []

/** The figure the alert would read right now for the choices so far (and the previous period for a change alert). */
function useReading(catalog, draft) {
  const [state, setState] = useState({ status: "idle" })
  const ready = canPreview(catalog, draft)
  const key = ready ? JSON.stringify({ ...alertNowQuery(draft), ...(draft.condition === "changeBy" && { compare: "previous" }) }) : ""
  useEffect(() => {
    if (!key) { setState({ status: "idle" }); return undefined }
    const controller = new AbortController()
    setState({ status: "loading" })
    const timer = setTimeout(() => {
      runReport(JSON.parse(key), { signal: controller.signal })
        .then((result) => setState({ status: "ready", result }))
        .catch((err) => { if (!controller.signal.aborted) setState({ status: "error", message: errorMessage(err, "Couldn’t read the current value.") }) })
    }, 400)
    return () => { clearTimeout(timer); controller.abort() }
  }, [key])
  return state
}

/**
 * Create or edit an alert: one number (a dataset, a measure and filters over a range that moves with time), a condition and a threshold,
 * how often to check, how long to wait before alerting again, and who is told. Only datasets that give a single number are offered, a money
 * alert needs one currency, and the value it would read now is shown before saving.
 */
export function AlertDialog({ alert, catalog, people, zone, onClose, onSaved }) {
  const formId = useId()
  const { members, failed } = useMembers()
  const [draft, setDraft] = useState(() => (alert ? alertToDraft(alert) : emptyAlert(zone)))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const reading = useReading(catalog, draft)
  const set = (patch) => setDraft((old) => changeGoal(catalog, old, patch))
  const money = isMoneyGoal(catalog, draft)
  const me = members?.find((m) => m.isMe)?.id
  useEffect(() => { if (!alert && me) setDraft((old) => (old.recipients.length ? old : { ...old, recipients: [me] })) }, [me, alert])

  async function submit(event) {
    event.preventDefault()
    const block = alertBlock(catalog, draft)
    if (block) return setError(block)
    setBusy(true)
    setError("")
    try {
      // An edit sends only what changed: the whole config would restart the alert’s cooldown and run it at once.
      const patch = alert ? changedBody(alertBody(alertToDraft(alert)), alertBody(draft)) : null
      if (alert && !Object.keys(patch).length) { toast("Nothing was changed"); return onClose() }
      const out = alert ? await updateAlert(alert.id, patch) : await createAlert(alertBody(draft))
      toast.success(alert ? "Alert saved" : "Alert created", alert ? undefined : { description: "It is checked as soon as the next job runs." })
      announceAutomationsChanged()
      onSaved(out)
      onClose()
    } catch (err) {
      setError(errorMessage(err, "Couldn’t save this alert."))
      setBusy(false)
    }
  }

  const result = reading.status === "ready" ? reading.result : null
  const format = result?.meta?.format
  const currency = draft.filters.currency
  const thresholdLabel = draft.condition === "changeBy" ? "Change (percent)" : `Threshold${money && currency ? ` (${currency})` : ""}`

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{alert ? "Edit alert" : "New alert"}</DialogTitle>
          <DialogDescription>An alert checks one number and notifies people when it passes your threshold.</DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={submit} className="grid gap-3">
          <Field label="Name">{(id) => <input id={id} className={fieldClass} value={draft.name} onChange={(e) => set({ name: e.target.value })} required maxLength={80} autoFocus />}</Field>
          <SingleNumberFields catalog={catalog} draft={draft} people={people} set={set} />
          <Field label="Over" hint="The number is measured over this range, moving with time.">
            {(id) => <select id={id} className={fieldClass} value={draft.range} onChange={(e) => set({ range: e.target.value })}>{RANGE_CHOICES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select>}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Alert me when it">
              {(id) => <select id={id} className={fieldClass} value={draft.condition} onChange={(e) => set({ condition: e.target.value })}>{CONDITIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>}
            </Field>
            <Field label={thresholdLabel} hint={draft.condition === "changeBy" ? "Compared with the previous period." : undefined}>
              {(id) => <input id={id} type="number" step="any" min={draft.condition === "changeBy" ? "0" : undefined} className={fieldClass} value={draft.threshold} onChange={(e) => set({ threshold: e.target.value })} required />}
            </Field>
            <Field label="Check">
              {(id) => <select id={id} className={fieldClass} value={draft.checkEvery} onChange={(e) => set({ checkEvery: e.target.value })}>{CHECKS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>}
            </Field>
            <Field label="Wait before alerting again (hours)" hint="0 to 720.">
              {(id) => <input id={id} type="number" min="0" max="720" step="1" className={fieldClass} value={draft.cooldownHours} onChange={(e) => set({ cooldownHours: e.target.value })} required />}
            </Field>
          </div>
          <Field label="Time zone" hint="“This month” and similar ranges start and end in this zone.">
            {(id) => (
              <select id={id} className={fieldClass} value={draft.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>
                {[...new Set([draft.timeZone, "UTC", ...ZONES])].filter(Boolean).map((z) => <option key={z} value={z}>{z}</option>)}
              </select>
            )}
          </Field>
          <RecipientPicker members={members} failed={failed} known={alert?.recipients} value={draft.recipients} onChange={(next) => set({ recipients: next })} label="Tell" />
          <p className="text-xs text-muted-foreground">People who can’t open this data aren’t told, and never see its value.</p>
          <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm" role="status" aria-live="polite">
            {reading.status === "idle" && (money ? "Choose a currency to see the value now." : "Choose what to measure to see the value now.")}
            {reading.status === "loading" && "Checking the value now…"}
            {reading.status === "error" && reading.message}
            {result?.unavailable && (result.reason === "money" ? MONEY_MESSAGE : ACCESS_MESSAGE)}
            {result && !result.unavailable && (
              <>
                Value now: <span className="font-semibold tabular-nums">{formatValue(result.totals?.value, format, currency)}</span>
                {draft.condition === "changeBy" && <> · previous period <span className="tabular-nums">{formatValue(result.previousTotals?.value, format, currency)}</span> · change <span className="tabular-nums">{formatChange(result.totals?.value, result.previousTotals?.value)}</span></>}
              </>
            )}
          </p>
          {alert && !alert.mine && <p className="text-xs text-muted-foreground">The value above is read as you. The alert itself is checked as {alert.ownerName || "its owner"}, who may see more or less.</p>}
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{alert ? "Save alert" : "Create alert"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
