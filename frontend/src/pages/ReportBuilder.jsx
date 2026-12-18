import { useEffect, useMemo, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { ArrowLeft, LoaderCircle, X } from "lucide-react"
import { toast } from "sonner"

import { listClients, listMembers } from "@/api/clients.api"
import { createSaved, errorMessage, getCatalog, getSaved, runSaved, updateSaved, wasCancelled } from "@/api/reports.api"
import { readTeamDirectory } from "@/api/teams.api"
import { fieldClass, PageHeader } from "@/components/admin/shared"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  CHART_LABELS, INTERVAL_OPTIONS, cardChart, changeDraft, chartOptions, configToDraft, datasetGroups, dateFieldLabel, dateFieldOptions, describeFilter, describeFilterParts, dimensionOptions, emptyDraft, entryOf,
  filterOptions, hintFor, isMoneyDraft, measureOptions, queryOf, sameDraft, settleDelay,
} from "@/components/reports/builder.js"
import { deniedMessage } from "@/components/reports/messages.js"
import { LeaveGuard } from "@/components/reports/LeaveGuard.jsx"
import { ReportNotFound } from "@/components/reports/OpenReport.jsx"
import { COMPARES, PRESETS, ReportScope, readReportParams } from "@/components/reports/params.js"
import { ReportCard } from "@/components/reports/ReportCard.jsx"
import { SaveReportDialog } from "@/components/reports/SaveReportDialog.jsx"
import { isAsOfView, viewLossNote } from "@/components/reports/views.jsx"

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
const PRESET_OPTIONS = PRESETS.filter((p) => p.value !== "custom")
const OUT_OF_DATE_MESSAGE = "This report uses something that has changed since it was saved, so it can’t be edited here. You can still open it from Reports."
const noop = () => {}

const dayOf = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA")

/** One numbered step of the left panel. */
function Step({ number, title, hint, children }) {
  return (
    <li className="grid gap-2 rounded-xl border bg-card p-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs tabular-nums" aria-hidden="true">{number}</span>
        {title}
      </h2>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {children}
    </li>
  )
}

function Labeled({ id, label, children }) {
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-muted-foreground">{label}</label>
      {children}
    </div>
  )
}

function Select({ id, label, value, onChange, disabled, children }) {
  return (
    <Labeled id={id} label={label}>
      <select id={id} className={fieldClass} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>{children}</select>
    </Labeled>
  )
}

/** Why this saved report can't be built from: the run's own answer. A report that runs but doesn't fit the builder is merely out of date. */
async function unavailableReason(id) {
  try {
    const out = await runSaved(id, { zone: ZONE })
    if (out?.unavailable) return deniedMessage(out.reason)
    return OUT_OF_DATE_MESSAGE
  } catch (err) {
    return errorMessage(err, "Couldn’t check this report.")
  }
}

function Builder({ id }) {
  const navigate = useNavigate()
  const [catalog, setCatalog] = useState(null)
  const [saved, setSaved] = useState(null)
  const [load, setLoad] = useState({ status: "loading" })
  const [draft, setDraft] = useState(() => emptyDraft())
  const [baseline, setBaseline] = useState({ draft: emptyDraft(), name: "" })
  const [name, setName] = useState("")
  const [dialog, setDialog] = useState(null)
  const [busy, setBusy] = useState(false)
  const [people, setPeople] = useState({ owners: [], clients: [], teams: [] })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    ;(async () => {
      try {
        const cat = await getCatalog({ signal })
        setCatalog(cat)
        if (!id) return setLoad({ status: "ready" })
        const report = await getSaved(id, { signal })
        if (report.unavailable) return setLoad({ status: "unavailable", message: deniedMessage(report.reason), report })
        const next = configToDraft(cat, report.config, report.chart)
        if (!next) return setLoad({ status: "unavailable", message: await unavailableReason(id), report })
        setSaved(report)
        setDraft(next)
        setName(report.name)
        setBaseline({ draft: next, name: report.name })
        setLoad({ status: "ready" })
      } catch (err) {
        if (wasCancelled(err)) return
        setLoad(err?.response?.status === 404 && id ? { status: "missing" } : { status: "error", message: errorMessage(err, "Couldn’t open the builder.") })
      }
    })()
    return () => controller.abort()
  }, [id])

  // The pickers are a convenience: a list that fails to load leaves its filter on "Any".
  useEffect(() => {
    const controller = new AbortController()
    listMembers().then((res) => setPeople((old) => ({ ...old, owners: res.data.data.members }))).catch(noop)
    listClients({}, controller.signal).then((res) => setPeople((old) => ({ ...old, clients: res.data.data.items }))).catch(noop)
    readTeamDirectory(false, controller.signal).then((data) => setPeople((old) => ({ ...old, teams: data.items }))).catch(noop)
    return () => controller.abort()
  }, [])

  const entry = entryOf(catalog, draft.dataset)
  const change = (patch) => setDraft((old) => changeDraft(catalog, old, patch))
  const hint = catalog ? hintFor(catalog, draft) : ""
  const config = useMemo(() => (catalog ? queryOf(catalog, draft) : null), [catalog, draft])
  const dirty = !sameDraft(draft, baseline.draft) || name.trim() !== baseline.name
  const money = catalog ? isMoneyDraft(catalog, draft) : false

  // The preview waits for 400 ms of quiet, and keeps the last good picture on screen while the next one loads.
  // The chart type travels with the query, so a settled picture is never drawn as a chart type chosen after it.
  const current = config ? JSON.stringify({ config, chart: draft.chart }) : ""
  const [settled, setSettled] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setSettled(current), settleDelay(settled, current))
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current])
  const shownPreview = useMemo(() => (settled ? JSON.parse(settled) : null), [settled])
  const preview = shownPreview?.config || null
  const { range, compare, ...query } = preview || {}
  const stale = settled !== current
  const scope = useMemo(() => {
    if (!preview) return null
    const custom = Boolean(range?.from)
    const params = { ...readReportParams(new URLSearchParams()), range: custom ? "custom" : range.preset, from: range?.from || "", to: range?.to || "", compare: compare || "" }
    return { params, base: { range, ...(compare && { compare }), filters: {}, zone: ZONE }, zone: ZONE, seesMoney: Boolean(catalog?.seesMoney), registry: null, setParams: noop }
  }, [preview, range, compare, catalog])

  const canEdit = Boolean(saved?.canEdit)
  const asOf = isAsOfView(draft.view)
  const charts = catalog ? chartOptions(catalog, draft) : []
  const customRange = Boolean(draft.range.from)

  function setRangeChoice(value) {
    if (value === "custom") change({ range: { from: dayOf(-29), to: dayOf(0) } })
    else change({ range: { preset: value } })
  }

  async function saveChanges() {
    setBusy(true)
    try {
      const updated = await updateSaved(saved.id, { name: name.trim(), config, chart: draft.chart })
      setSaved(updated)
      setBaseline({ draft, name: updated.name })
      toast.success("Report saved")
    } catch (err) {
      toast.error(errorMessage(err, "Couldn’t save this report."))
    } finally {
      setBusy(false)
    }
  }

  if (load.status === "loading") return <div className="grid gap-3" aria-busy="true"><Skeleton className="h-8 w-full" /><Skeleton className="h-64 w-full" /></div>
  if (load.status === "missing") return <ReportNotFound />
  if (load.status === "error") return <ErrorNotice message={load.message} />
  if (load.status === "unavailable") {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center" role="status">
        <h2 className="text-lg font-semibold">{load.report.name}</h2>
        <p className="max-w-sm text-sm text-muted-foreground">{load.message}</p>
        <Button asChild variant="outline" size="sm"><Link to="/reports?tab=saved">Back to Reports</Link></Button>
      </div>
    )
  }

  const offered = filterOptions(entry, draft).filter((f) => !f.moneyOnly || catalog.seesMoney)
  const carried = Object.entries(draft.filters).filter(([key]) => !offered.some((f) => f.key === key))
  const names = {
    User: new Map(people.owners.map((m) => [m.id, m.name])),
    Client: new Map(people.clients.map((c) => [c._id, c.name])),
    Team: new Map(people.teams.map((t) => [t._id, t.name])),
  }
  const referenceOptions = { User: people.owners.map((m) => ({ value: m.id, label: m.name })), Client: people.clients.map((c) => ({ value: c._id, label: c.name })), Team: people.teams.map((t) => ({ value: t._id, label: t.name })) }
  const setFilter = (key, value) => change({ filters: { ...draft.filters, [key]: value } })
  const filterField = (f) => {
    const id = `builder-filter-${f.key}`
    const value = draft.filters[f.key]
    if (f.kind === "flag") {
      return (
        <label key={f.key} htmlFor={id} className="flex items-center gap-2 text-sm">
          <input id={id} type="checkbox" className="size-4" checked={value === true || value === "true"} onChange={(e) => setFilter(f.key, e.target.checked ? true : "")} />
          {f.label}
        </label>
      )
    }
    if (f.kind === "enum" || f.kind === "reference") {
      const options = f.kind === "enum" ? f.options : referenceOptions[f.ref] || []
      return (
        <Select key={f.key} id={id} label={f.label} value={value ? String(value) : ""} onChange={(next) => setFilter(f.key, next)}>
          <option value="">Any</option>
          {value && !options.some((o) => o.value === String(value)) && <option value={String(value)}>{describeFilterParts(entry, f.key, value, names).value}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      )
    }
    return (
      <Labeled key={f.key} id={id} label={f.label}>
        <input id={id} type={f.kind === "number" ? "number" : "text"} className={fieldClass} value={value ?? ""} maxLength={100} onChange={(e) => setFilter(f.key, e.target.value)} />
      </Labeled>
    )
  }

  return (
    <>
      <LeaveGuard when={dirty} />
      <PageHeader title={saved ? "Edit report" : "New report"} description="Pick a dataset, a measure and how to slice it. The preview updates as you go.">
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="sm"><Link to={saved ? `/reports?tab=saved&report=${saved.id}` : "/reports?tab=saved"}><ArrowLeft data-icon="inline-start" /> {saved ? "Back to report" : "Back to Reports"}</Link></Button>
          {saved && canEdit && <Button variant="outline" size="sm" onClick={() => setDialog("details")}>Sharing and details</Button>}
          {saved && <Button variant="outline" size="sm" disabled={!config} onClick={() => setDialog("new")}>Save as new</Button>}
          {(!saved || canEdit) && (
            <Button size="sm" disabled={!config || busy || (saved && (!dirty || !name.trim()))} onClick={() => (saved ? saveChanges() : setDialog("new"))}>
              {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{saved ? "Save changes" : "Save report"}
            </Button>
          )}
        </div>
      </PageHeader>
      {saved && !canEdit && <p className="mb-3 text-sm text-muted-foreground">This report belongs to {saved.ownerName || "someone else"}. You can change it here and save the result as your own copy.</p>}

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <ol className="grid min-w-0 content-start gap-3" aria-label="Report steps">
          <Step number={1} title="Dataset">
            <Select id="builder-dataset" label="Dataset" value={draft.dataset} onChange={(dataset) => change({ dataset })}>
              <option value="">Choose a dataset</option>
              {datasetGroups(catalog).map((group) => (
                <optgroup key={group.module} label={group.label}>
                  {group.items.map((item) => <option key={item.key} value={item.key}>{item.label}{item.special ? " (summary)" : ""}</option>)}
                </optgroup>
              ))}
            </Select>
            {draft.view && <p className="text-xs text-muted-foreground" data-testid="view-note">{viewLossNote(draft.view)}</p>}
          </Step>
          <Step number={2} title="Measure" hint={entry?.kind === "special" ? "This summary has one figure." : undefined}>
            <Select id="builder-measure" label="Measure" value={draft.measure} onChange={(measure) => change({ measure })} disabled={!entry || entry.kind === "special"}>
              <option value="">{entry ? "Choose a measure" : "Choose a dataset first"}</option>
              {measureOptions(entry).map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </Select>
          </Step>
          <Step number={3} title="Group by" hint={entry?.kind === "special" ? "This summary is grouped for you." : "Up to two. Leave empty for one total."}>
            {[0, 1].map((slot) => (
              <Select
                key={slot}
                id={`builder-group-${slot}`}
                label={slot === 0 ? "Group by" : "Then by"}
                value={draft.groupBy[slot] || ""}
                disabled={!entry || entry.kind === "special" || (slot === 1 && !draft.groupBy[0])}
                onChange={(value) => change({ groupBy: slot === 0 ? (value ? [value, ...draft.groupBy.slice(1)] : []) : [draft.groupBy[0], value].filter(Boolean) })}
              >
                <option value="">None</option>
                {dimensionOptions(entry, draft, slot).map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
              </Select>
            ))}
          </Step>
          <Step number={4} title="When">
            {asOf && (
              <>
                <p className="text-sm">As of now</p>
                <p className="text-xs text-muted-foreground">This report counts every project as it stands today, so it has no date range. With a date range it counts only projects created in that range, and the “as of now” drawing is lost.</p>
                <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => change({ view: "", range: { preset: "last90" }, compare: "" })}>Use a date range instead</Button>
              </>
            )}
            {!asOf && dateFieldOptions(entry).length > 0 && (
              <Select id="builder-date-field" label="Date field" value={draft.dateField} onChange={(dateField) => change({ dateField })} disabled={dateFieldOptions(entry).length < 2}>
                {dateFieldOptions(entry).map((f) => <option key={f} value={f}>{dateFieldLabel(f)}</option>)}
              </Select>
            )}
            {!asOf && (
            <Select id="reports-range" label="Date range" value={customRange ? "custom" : draft.range.preset} onChange={setRangeChoice}>
              {PRESET_OPTIONS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              <option value="custom">Custom range</option>
            </Select>
            )}
            {!asOf && customRange && (
              <div className="grid grid-cols-2 gap-2">
                <Labeled id="builder-from" label="From"><input id="builder-from" type="date" className={fieldClass} value={draft.range.from} max={draft.range.to} onChange={(e) => e.target.value && change({ range: { ...draft.range, from: e.target.value } })} /></Labeled>
                <Labeled id="builder-to" label="To"><input id="builder-to" type="date" className={fieldClass} value={draft.range.to} min={draft.range.from} onChange={(e) => e.target.value && change({ range: { ...draft.range, to: e.target.value } })} /></Labeled>
              </div>
            )}
            {!asOf && (
              <>
                <Select id="builder-compare" label="Compare with" value={draft.compare} onChange={(compare) => change({ compare })}>
                  <option value="">No comparison</option>
                  {COMPARES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                </Select>
                <Select id="builder-interval" label="Break down over time" value={draft.interval} onChange={(interval) => change({ interval })} disabled={!draft.dateField}>
                  <option value="">Not over time</option>
                  {INTERVAL_OPTIONS.map((o) => <option key={o.value} value={o.value}>By {o.label.toLowerCase()}</option>)}
                </Select>
              </>
            )}
          </Step>
          <Step number={5} title="Filters" hint={offered.length || carried.length ? undefined : "This dataset has no filters here."}>
            {offered.map(filterField)}
            {carried.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" aria-label="Other filters on this report">
                {carried.map(([key, value]) => (
                  <li key={key} className="flex items-center gap-1 rounded-full border bg-muted/50 py-0.5 pr-1 pl-2.5 text-xs">
                    {describeFilter(entry, key, value, names)}
                    <Button variant="ghost" size="icon-sm" className="size-5" aria-label={`Remove the ${describeFilterParts(entry, key, value, names).label} filter`} onClick={() => change({ filters: Object.fromEntries(Object.entries(draft.filters).filter(([k]) => k !== key)) })}><X aria-hidden="true" /></Button>
                  </li>
                ))}
              </ul>
            )}
          </Step>
          <Step number={6} title="Chart type">
            <Select id="builder-chart" label="Chart type" value={draft.chart} onChange={(chart) => change({ chart })} disabled={!entry}>
              {(charts.length ? charts : [draft.chart]).map((c) => <option key={c} value={c}>{CHART_LABELS[c]}</option>)}
            </Select>
          </Step>
          <Step number={7} title="Name">
            <Labeled id="builder-name" label="Report name"><input id="builder-name" className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Untitled report" /></Labeled>
          </Step>
        </ol>

        <section className="min-w-0" aria-label="Preview">
          {!scope ? (
            <div className="flex min-h-64 items-center justify-center rounded-xl border border-dashed bg-card p-4">
              <p role="status" className="text-center text-sm text-muted-foreground">{hint || "Preparing the preview…"}</p>
            </div>
          ) : (
            <ReportScope.Provider value={scope}>
              <ReportCard key={`${query.dataset}:${query.view || ""}`} title={name.trim() || "Preview"} query={query} view={query.view} chart={cardChart(shownPreview.chart)} keepPrevious dimmed={stale || !config} saveable={false} />
            </ReportScope.Provider>
          )}
          {scope && hint && <p role="status" className="mt-2 text-sm text-muted-foreground">{hint}</p>}
        </section>
      </div>

      {dialog === "new" && (
        <SaveReportDialog
          heading={saved ? "Save as new report" : "Save report"}
          description={saved ? "Saves this version as a new report that you own. The original stays as it is." : undefined}
          submitLabel={saved ? "Save as new" : "Save report"}
          initial={{ name: saved ? `Copy of ${name || saved.name}`.slice(0, 80) : name, description: saved?.description || "" }}
          money={money}
          onClose={() => setDialog(null)}
          onSubmit={async (values) => {
            const item = await createSaved({ ...values, config, chart: draft.chart })
            setBaseline({ draft, name: name.trim() })
            toast.success(`Saved “${item.name}”`)
            navigate(`/reports/builder/${item.id}`, { replace: true })
          }}
        />
      )}
      {dialog === "details" && (
        <SaveReportDialog
          heading="Sharing and details"
          description="Who can see this report, and how it is described. Changes here save at once; your other edits stay unsaved."
          submitLabel="Save details"
          initial={{ name: saved.name, description: saved.description, visibility: saved.visibility, teamId: saved.teamId || "" }}
          money={money}
          onClose={() => setDialog(null)}
          onSubmit={async (values) => {
            const updated = await updateSaved(saved.id, values)
            setSaved(updated)
            setName((old) => (old.trim() === baseline.name ? updated.name : old))
            setBaseline((old) => ({ ...old, name: updated.name }))
            toast.success("Details saved")
          }}
        />
      )}
    </>
  )
}

export default function ReportBuilder() {
  const { id } = useParams()
  return (
    <div className="reports-page flex w-full min-w-0 flex-col p-4">
      <Builder key={id || "new"} id={id} />
    </div>
  )
}
