import { useEffect, useId, useState } from "react"
import { LoaderCircle, Pause, Play, Send } from "lucide-react"
import { toast } from "sonner"

import { createSchedule, errorMessage, runScheduleNow, updateSchedule } from "@/api/reports.api"
import { fieldClass } from "@/components/admin/shared"
import { ErrorNotice, Field } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { afterRunNow, announceAutomationsChanged, changedBody, emptySchedule, FREQUENCIES, nextRunText, runNowOutcome, scheduleBlock, scheduleBody, scheduleState, scheduleToDraft, UNKNOWN_OUTCOME, unknownOutcome, WEEKDAYS } from "./automation.js"
import { RecipientPicker, useMembers } from "./RecipientPicker.jsx"

const ZONES = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []
const HOURS = Array.from({ length: 24 }, (_, hour) => ({ value: hour, label: `${hour % 12 || 12}:00 ${hour < 12 ? "AM" : "PM"}` }))
const TONE = { success: "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300", warning: "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-300", error: "border-destructive/30 bg-destructive/10 text-destructive" }

/**
 * Send a saved report or a dashboard on a schedule: how often, on which day, at which hour in which time zone, and to whom. Each person is
 * sent the report as they can see it. Editing an existing schedule also offers Pause or Resume and Run now, and says what Run now did.
 * `target` is `{ type: "report" | "dashboard", id, name }` for a new one; an existing `schedule` carries its own.
 */
export function ScheduleDialog({ target, schedule, zone, onClose, onChanged }) {
  const formId = useId()
  const { members, failed } = useMembers()
  const [draft, setDraft] = useState(() => (schedule ? scheduleToDraft(schedule) : { ...emptySchedule(zone) }))
  const [current, setCurrent] = useState(schedule || null)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [outcome, setOutcome] = useState(null)
  const kind = (schedule?.target || target).type
  const name = schedule?.target?.name || target?.name
  const set = (patch) => setDraft((old) => ({ ...old, ...patch }))
  // A new schedule starts with yourself chosen, once the list of people says who you are.
  const me = members?.find((m) => m.isMe)?.id
  useEffect(() => { if (!schedule && me) setDraft((old) => (old.recipients.length ? old : { ...old, recipients: [me] })) }, [me, schedule])

  async function save(event) {
    event.preventDefault()
    const block = scheduleBlock(draft)
    if (block) return setError(block)
    setBusy("save")
    setError("")
    try {
      const patch = current ? changedBody(scheduleBody(scheduleToDraft(current)), scheduleBody(draft)) : null
      if (current && !Object.keys(patch).length) { toast("Nothing was changed"); return onClose() }
      const out = current
        ? await updateSchedule(current.id, patch)
        : await createSchedule(scheduleBody(draft, kind === "dashboard" ? { dashboardId: target.id } : { savedReportId: target.id }))
      toast.success(current ? "Schedule saved" : "Schedule created", current ? undefined : { description: "Manage it under Automations in Saved." })
      announceAutomationsChanged()
      onChanged?.(out)
      onClose()
    } catch (err) {
      setError(errorMessage(err, "Couldn’t save this schedule."))
      setBusy("")
    }
  }

  async function toggle() {
    setBusy("toggle")
    setError("")
    try {
      const out = await updateSchedule(current.id, { active: !current.active })
      setCurrent(out)
      announceAutomationsChanged()
      onChanged?.(out)
      setOutcome(null)
    } catch (err) {
      setError(errorMessage(err, "Couldn’t change this schedule."))
    }
    setBusy("")
  }

  async function runNow() {
    setBusy("run")
    setError("")
    setOutcome(null)
    try {
      const result = await runScheduleNow(current.id)
      setOutcome(runNowOutcome(result))
      setCurrent((old) => afterRunNow(old, result))
      announceAutomationsChanged()
      onChanged?.()
    } catch (err) {
      if (unknownOutcome(err)) { setError(UNKNOWN_OUTCOME); announceAutomationsChanged() } else setError(errorMessage(err, "Couldn’t send this report."))
    }
    setBusy("")
  }
  // Run now sends the schedule as it is saved: edits not yet saved would be ignored, so it waits for them.
  const unsaved = current ? Object.keys(changedBody(scheduleBody(scheduleToDraft(current)), scheduleBody(draft))).length > 0 : false

  const state = current ? scheduleState(current) : ""
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{current ? "Edit schedule" : "Schedule"}{name ? ` · “${name}”` : ""}</DialogTitle>
          <DialogDescription>Each person gets a notification that opens a snapshot of the {kind}, taken when it is sent.</DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={save} className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="How often">
              {(id) => <select id={id} className={fieldClass} value={draft.frequency} onChange={(e) => set({ frequency: e.target.value })}>{FREQUENCIES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</select>}
            </Field>
            {draft.frequency === "weekly" && (
              <Field label="On">
                {(id) => <select id={id} className={fieldClass} value={draft.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })}>{WEEKDAYS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}</select>}
              </Field>
            )}
            {draft.frequency === "monthly" && (
              <Field label="On day" hint="1 to 28, so every month has it.">
                {(id) => <input id={id} type="number" min="1" max="28" step="1" className={fieldClass} value={draft.monthDay} onChange={(e) => set({ monthDay: e.target.value })} required />}
              </Field>
            )}
            <Field label="At">
              {(id) => <select id={id} className={fieldClass} value={draft.hour} onChange={(e) => set({ hour: Number(e.target.value) })}>{HOURS.map((h) => <option key={h.value} value={h.value}>{h.label}</option>)}</select>}
            </Field>
          </div>
          <Field label="Time zone" hint="The hour is read in this zone.">
            {(id) => (
              <select id={id} className={fieldClass} value={draft.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>
                {[...new Set([draft.timeZone, "UTC", ...ZONES])].filter(Boolean).map((z) => <option key={z} value={z}>{z}</option>)}
              </select>
            )}
          </Field>
          <RecipientPicker members={members} failed={failed} known={schedule?.recipients} value={draft.recipients} onChange={(next) => set({ recipients: next })} label="Send it to" />
          <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
            Each person is sent the {kind} as <strong>they</strong> can see it. Someone who can’t open it, or its money figures, is skipped and you are told.
            {kind === "dashboard" && " Widgets a person can’t open are left out of their copy."}
          </p>
          {current && (
            <div className="grid gap-2 rounded-lg border px-3 py-2 text-sm">
              <p><span className="text-muted-foreground">Next:</span> {nextRunText(current)}</p>
              {state && <p role="status" className="text-muted-foreground">{state}</p>}
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={toggle} disabled={Boolean(busy)}>
                  {busy === "toggle" ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : current.active ? <Pause data-icon="inline-start" /> : <Play data-icon="inline-start" />}
                  {current.active ? "Pause" : "Resume"}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={runNow} disabled={Boolean(busy) || unsaved}>
                  {busy === "run" ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <Send data-icon="inline-start" />}
                  Run now
                </Button>
              </div>
              {unsaved && <p className="text-xs text-muted-foreground">You have changes that aren’t saved. Run now sends the saved schedule, so save first.</p>}
              {outcome && <p role="status" className={cn("rounded-md border px-3 py-2", TONE[outcome.tone])}>{outcome.text}</p>}
            </div>
          )}
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={Boolean(busy)} onClick={onClose}>Close</Button>
          <Button type="submit" form={formId} disabled={Boolean(busy)}>
            {busy === "save" && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{current ? "Save schedule" : "Create schedule"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
