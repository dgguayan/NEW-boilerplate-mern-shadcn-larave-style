import { useEffect, useId, useMemo, useState } from "react"
import { LoaderCircle } from "lucide-react"
import { toast } from "sonner"

import { createGoal, errorMessage, runReport, updateGoal } from "@/api/reports.api"
import { readTeamDirectory } from "@/api/teams.api"
import { fieldClass } from "@/components/admin/shared"
import { ErrorNotice, Field } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { dateFieldLabel, entryOf, measureOptions } from "./builder.js"
import { formatValue } from "./format.js"
import { canPreview, changeGoal, emptyGoal, goalBlock, goalBody, goalGroups, goalToDraft, isMoneyGoal, PERIODS, todayQuery } from "./goalView.js"
import { ACCESS_MESSAGE, MONEY_MESSAGE } from "./messages.js"

const ZONES = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []
const VISIBILITY = [{ value: "private", label: "Private (only me)" }, { value: "team", label: "A team" }, { value: "tenant", label: "Everyone in the workspace" }]

/** Today's value for the choices so far, so the target can be set against a real figure. */
function useToday(catalog, draft) {
  const [state, setState] = useState({ status: "idle" })
  const ready = canPreview(catalog, draft)
  const key = ready ? JSON.stringify(todayQuery(draft)) : ""
  useEffect(() => {
    if (!key) { setState({ status: "idle" }); return undefined }
    const controller = new AbortController()
    setState({ status: "loading" })
    const timer = setTimeout(() => {
      runReport(JSON.parse(key), { signal: controller.signal })
        .then((result) => setState({ status: "ready", result }))
        .catch((err) => { if (!controller.signal.aborted) setState({ status: "error", message: errorMessage(err, "Couldn’t load today’s value.") }) })
    }, 400)
    return () => { clearTimeout(timer); controller.abort() }
  }, [key])
  return state
}

/**
 * Create or edit a goal: one number (a dataset, a measure and filters), a target and a period. Only datasets that give a single number
 * are offered, a money goal needs one currency, and today’s value for the choices is shown before saving.
 */
export function GoalDialog({ goal, catalog, people, zone, onClose, onSaved }) {
  const formId = useId()
  const [draft, setDraft] = useState(() => (goal ? goalToDraft(goal) : { ...emptyGoal(), timeZone: zone }))
  const [teams, setTeams] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const today = useToday(catalog, draft)
  const set = (patch) => setDraft((old) => changeGoal(catalog, old, patch))
  const entry = entryOf(catalog, draft.dataset)
  const measures = measureOptions(entry)
  const money = isMoneyGoal(catalog, draft)
  const groups = useMemo(() => goalGroups(catalog), [catalog])
  const filters = (entry?.filters || []).filter((f) => !f.moneyOnly || money)
  const refs = { User: people.members.map((m) => ({ value: m.id, label: m.name })), Client: people.clients.map((c) => ({ value: c._id, label: c.name })), Team: people.teams.map((t) => ({ value: t._id, label: t.name })) }

  useEffect(() => {
    if (draft.visibility !== "team" || teams) return undefined
    const controller = new AbortController()
    readTeamDirectory(false, controller.signal).then((data) => setTeams(data.items.map((t) => ({ id: String(t._id || t.id), name: t.name })))).catch(() => !controller.signal.aborted && setTeams([]))
    return () => controller.abort()
  }, [draft.visibility, teams])

  async function submit(event) {
    event.preventDefault()
    const block = goalBlock(catalog, draft)
    if (block) return setError(block)
    setBusy(true)
    setError("")
    try {
      const out = goal ? await updateGoal(goal.id, goalBody(draft)) : await createGoal(goalBody(draft))
      toast.success(goal ? "Goal saved" : "Goal created")
      onSaved(out)
      onClose()
    } catch (err) {
      setError(errorMessage(err, "Couldn’t save this goal."))
      setBusy(false)
    }
  }

  const setFilter = (key, value) => set({ filters: { ...draft.filters, [key]: value } })
  const filterField = (f) => {
    const id = `goal-filter-${f.key}`
    const required = f.key === "currency" && money
    if (f.kind === "flag") {
      return (
        <label key={f.key} className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4" checked={draft.filters[f.key] === true} onChange={(e) => setFilter(f.key, e.target.checked ? true : "")} />{f.label}
        </label>
      )
    }
    if (f.kind === "enum" || f.kind === "reference") {
      const options = f.kind === "enum" ? f.options : refs[f.ref] || []
      return (
        <Field key={f.key} label={required ? `${f.label} (required)` : f.label}>
          {(fid) => (
            <select id={fid} className={fieldClass} value={draft.filters[f.key] ? String(draft.filters[f.key]) : ""} onChange={(e) => setFilter(f.key, e.target.value)} required={required}>
              <option value="">{required ? "Choose one" : "Any"}</option>
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          )}
        </Field>
      )
    }
    return <Field key={f.key} label={f.label}>{(fid) => <input id={fid || id} className={fieldClass} value={draft.filters[f.key] ?? ""} maxLength={100} onChange={(e) => setFilter(f.key, e.target.value)} />}</Field>
  }

  const fmt = today.status === "ready" ? formatValue(today.result.totals?.value, today.result.meta?.format, draft.filters.currency) : ""

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{goal ? "Edit goal" : "New goal"}</DialogTitle>
          <DialogDescription>A goal is one number measured over the current month, quarter or year, against a target.</DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={submit} className="grid gap-3">
          <Field label="Name">{(id) => <input id={id} className={fieldClass} value={draft.name} onChange={(e) => set({ name: e.target.value })} required maxLength={80} autoFocus />}</Field>
          <Field label="What to measure">
            {(id) => (
              <select id={id} className={fieldClass} value={draft.dataset} onChange={(e) => set({ dataset: e.target.value })} required>
                <option value="">Choose a dataset</option>
                {groups.map((g) => <optgroup key={g.module} label={g.label}>{g.items.map((i) => <option key={i.key} value={i.key}>{i.label}</option>)}</optgroup>)}
              </select>
            )}
          </Field>
          {entry && (
            <Field label="Measure">
              {(id) => (
                <select id={id} className={fieldClass} value={draft.measure} onChange={(e) => set({ measure: e.target.value })} required>
                  <option value="">Choose a measure</option>
                  {measures.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                </select>
              )}
            </Field>
          )}
          {entry && (entry.dateFields || []).length > 1 && (
            <Field label="Counted by">
              {(id) => <select id={id} className={fieldClass} value={draft.dateField} onChange={(e) => set({ dateField: e.target.value })}>{entry.dateFields.map((f) => <option key={f} value={f}>{dateFieldLabel(f)}</option>)}</select>}
            </Field>
          )}
          {filters.length > 0 && <div className="grid gap-3 sm:grid-cols-2">{filters.map(filterField)}</div>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={`Target${money && draft.filters.currency ? ` (${draft.filters.currency})` : ""}`}>
              {(id) => <input id={id} type="number" min="0" step="any" className={fieldClass} value={draft.target} onChange={(e) => set({ target: e.target.value })} required />}
            </Field>
            <Field label="Period">
              {(id) => <select id={id} className={fieldClass} value={draft.period} onChange={(e) => set({ period: e.target.value })}>{PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select>}
            </Field>
          </div>
          <Field label="Time zone" hint="The period starts and ends in this zone.">
            {(id) => (
              <select id={id} className={fieldClass} value={draft.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>
                {[...new Set([draft.timeZone, "UTC", ...ZONES])].filter(Boolean).map((z) => <option key={z} value={z}>{z}</option>)}
              </select>
            )}
          </Field>
          <Field label="Who can see it">
            {(id) => <select id={id} className={fieldClass} value={draft.visibility} onChange={(e) => set({ visibility: e.target.value })}>{VISIBILITY.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}
          </Field>
          {draft.visibility === "team" && (
            <Field label="Team">
              {(id) => (
                <select id={id} className={fieldClass} value={draft.teamId} onChange={(e) => set({ teamId: e.target.value })} required disabled={!teams}>
                  <option value="">{teams ? "Choose a team" : "Loading teams…"}</option>
                  {(teams || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              )}
            </Field>
          )}
          <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm" role="status" aria-live="polite">
            {today.status === "idle" && (money ? "Choose a currency to see today’s value." : "Choose what to measure to see today’s value.")}
            {today.status === "loading" && "Checking today’s value…"}
            {today.status === "error" && today.message}
            {today.status === "ready" && today.result.unavailable && (today.result.reason === "money" ? MONEY_MESSAGE : ACCESS_MESSAGE)}
            {today.status === "ready" && !today.result.unavailable && <>Today’s value this {draft.period}: <span className="font-semibold tabular-nums">{fmt}</span></>}
          </p>
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{goal ? "Save goal" : "Create goal"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
