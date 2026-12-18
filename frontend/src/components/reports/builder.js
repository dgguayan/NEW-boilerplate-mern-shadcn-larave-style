// The pure rules of the report builder: which choices are valid after each step, the query they make, how a
// curated card turns into a saved report, and where a new dashboard widget goes. No React in here, so it can be tested.
import { DateTime } from "luxon"
import { calendarRange } from "./days.js"
import { configView, isAsOfView, isListView, viewFor } from "./views.jsx"

export const INTERVAL_OPTIONS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "year", label: "Year" },
]
const INTERVALS = INTERVAL_OPTIONS.map((o) => o.value)

export const CHART_LABELS = { bar: "Bar", stackedBar: "Stacked bar", line: "Line", area: "Area", donut: "Donut", funnel: "Funnel", table: "Table", kpi: "Number" }

export const MAX_WIDGETS = 24
export const WIDGET_SIZE = { w: 6, h: 3 }

const clean = (filters = {}) => Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== "" && value !== null && value !== undefined))

export const emptyDraft = (range = { preset: "last90" }) => ({
  dataset: "", measure: "", groupBy: [], dateField: "", interval: "", filters: {}, chart: "bar", range, compare: "", view: "",
})

export const entryOf = (catalog, key) => (catalog?.datasets || []).find((entry) => entry.key === key) || null
const isSpecial = (entry) => entry?.kind === "special"

const titleCase = (text) => String(text).replace(/^./, (c) => c.toUpperCase())

/** Datasets grouped by module for the first step, in the order the catalog lists them. */
export function datasetGroups(catalog) {
  const groups = []
  for (const entry of catalog?.datasets || []) {
    let group = groups.find((g) => g.module === entry.module)
    if (!group) groups.push((group = { module: entry.module, label: titleCase(entry.module), items: [] }))
    group.items.push({ key: entry.key, label: entry.label, special: isSpecial(entry) })
  }
  return groups
}

/** The measures to pick from. A special report has one figure, which the engine calls "value". */
export const measureOptions = (entry) => (!entry ? [] : isSpecial(entry) ? [{ key: "value", label: entry.label, format: "number", money: false }] : entry.measures || [])
export const dateFieldOptions = (entry) => (entry && !isSpecial(entry) ? entry.dateFields || [] : [])

const measureIsMoney = (entry, key) => Boolean(measureOptions(entry).find((m) => m.key === key)?.money)

/** The filters the catalog lists for this entry. A money-only one (currency on deals) narrows only a money measure, so it waits for one. */
export const filterOptions = (entry, draft) => (entry?.filters || []).filter((f) => !f.moneyOnly || measureIsMoney(entry, draft?.measure))
/** The groupings still free for one of the two slots: not the one already taken by the other slot. */
export const dimensionOptions = (entry, draft, slot) => (isSpecial(entry) ? [] : (entry?.dimensions || []).filter((d) => draft.groupBy[1 - slot] !== d.key))

/** Chart types that fit the shape of the result. */
export function chartOptions(catalog, draft) {
  const entry = entryOf(catalog, draft.dataset)
  // A list view is a table of records: no chart to choose.
  if (isListView(draft.view)) return ["table"]
  if (isSpecial(entry)) return ["bar", "line", "area", "donut", "funnel", "table", "kpi"]
  const groups = draft.groupBy.length
  if (draft.interval) return ["line", "area", "bar", ...(groups ? ["stackedBar"] : []), "table"]
  if (groups === 2) return ["stackedBar", "bar", "table"]
  if (groups === 1) return ["bar", "donut", "funnel", "table"]
  return ["kpi", "table"]
}

/** Makes `draft` consistent with the catalog: whatever an earlier step no longer allows is cleared or moved to a valid choice. */
function normalize(catalog, draft) {
  const entry = entryOf(catalog, draft.dataset)
  if (!entry) return { ...draft, dataset: "", measure: "", groupBy: [], dateField: "", interval: "", filters: {}, chart: draft.chart || "bar", view: "" }
  const measures = measureOptions(entry)
  let measure = measures.some((m) => m.key === draft.measure) ? draft.measure : ""
  if (!measure && measures.length === 1) measure = measures[0].key
  const dims = new Set((entry.dimensions || []).map((d) => d.key))
  const groupBy = isSpecial(entry) ? [] : [...new Set(draft.groupBy)].filter((key) => dims.has(key)).slice(0, 2)
  const fields = dateFieldOptions(entry)
  const dateField = fields.length ? (fields.includes(draft.dateField) ? draft.dateField : entry.defaultDateField || fields[0]) : ""
  const interval = dateField && INTERVALS.includes(draft.interval) ? draft.interval : ""
  // Filters a curated card brought along (a status, "overdue") have no picker here but still count; a new dataset drops them.
  const kept = clean(draft.filters)
  // A money-only filter does nothing to a count, so it goes when the measure is not money.
  if (measure && !measureIsMoney(entry, measure)) for (const f of entry.filters || []) if (f.moneyOnly) delete kept[f.key]
  // A view belongs to one report; it goes when the dataset is not that report.
  const view = viewFor(draft.view, entry.key) ? draft.view : ""
  const next = { ...draft, measure, groupBy, dateField, interval, filters: kept, view }
  const charts = chartOptions(catalog, next)
  return { ...next, chart: charts.includes(draft.chart) ? draft.chart : charts[0] }
}

/** Applies one step's change and everything that follows from it. A new dataset starts the later steps over. */
export function changeDraft(catalog, draft, patch) {
  const fresh = patch.dataset !== undefined && patch.dataset !== draft.dataset
  const base = fresh ? { ...draft, measure: "", groupBy: [], dateField: "", interval: "", filters: {}, limit: undefined, sort: undefined, view: "" } : draft
  return normalize(catalog, { ...base, ...patch })
}

/** What is still missing before a preview can run, or "" when nothing is. */
export function hintFor(catalog, draft) {
  if (!entryOf(catalog, draft.dataset)) return "Choose a dataset to see a preview."
  if (!draft.measure) return "Choose a measure to see a preview."
  return ""
}

/** The config the API takes (`/query` and a saved report), or null while the required steps are not done. */
export function queryOf(catalog, draft) {
  if (hintFor(catalog, draft)) return null
  const entry = entryOf(catalog, draft.dataset)
  const view = viewFor(draft.view, draft.dataset) ? draft.view : ""
  // "As of now": the server supplies the date, so there is no date field, interval, comparison or range of the reader's.
  if (isAsOfView(view)) {
    return { dataset: draft.dataset, measure: draft.measure, filters: clean(draft.filters), range: { preset: "today" }, groupBy: draft.groupBy, view, ...(draft.limit && { limit: draft.limit }), ...(draft.sort && { sort: draft.sort }) }
  }
  const base = { dataset: draft.dataset, measure: isSpecial(entry) ? "value" : draft.measure, filters: clean(draft.filters), range: draft.range, ...(draft.compare && { compare: draft.compare }), ...(view && { view }) }
  if (isSpecial(entry)) return base
  return { ...base, groupBy: draft.groupBy, ...(draft.limit && { limit: draft.limit }), ...(draft.sort && { sort: draft.sort }), ...(draft.dateField && { dateField: draft.dateField }), ...(draft.interval && { interval: draft.interval }) }
}

export function isMoneyDraft(catalog, draft) {
  return Boolean(measureOptions(entryOf(catalog, draft.dataset)).find((m) => m.key === draft.measure)?.money)
}

/** A saved config read back into the steps, or null when this viewer's catalog cannot build it (no access, or it changed). */
export function configToDraft(catalog, config, chart) {
  const entry = entryOf(catalog, config?.dataset)
  if (!entry) return null
  const dims = new Set((entry.dimensions || []).map((d) => d.key))
  if (!isSpecial(entry)) {
    if (!measureOptions(entry).some((m) => m.key === config.measure)) return null
    if ((config.groupBy || []).some((key) => !dims.has(key))) return null
    if (config.dateField && !dateFieldOptions(entry).includes(config.dateField)) return null
  }
  const fields = dateFieldOptions(entry)
  return {
    dataset: config.dataset,
    measure: isSpecial(entry) ? "value" : config.measure,
    groupBy: isSpecial(entry) ? [] : config.groupBy || [],
    dateField: fields.length ? config.dateField || entry.defaultDateField || fields[0] : "",
    interval: isSpecial(entry) ? "" : config.interval || "",
    filters: clean(config.filters),
    chart: chart || "bar",
    range: calendarRange(config.range) || { preset: "last90" },
    compare: config.compare || "",
    // A view this build doesn't know, or one that isn't this report's, is let go: the report opens drawn plain.
    view: configView(config) || "",
    ...(config.limit && !isSpecial(entry) && { limit: config.limit }),
    ...(config.sort && !isSpecial(entry) && { sort: config.sort }),
  }
}

const canonical = (draft) => JSON.stringify([
  draft.dataset, draft.measure, draft.groupBy, draft.dateField, draft.interval, draft.chart, draft.compare || "", draft.limit || 0, draft.sort || "", draft.view || "",
  draft.range?.preset ? ["p", draft.range.preset] : ["r", draft.range?.from, draft.range?.to],
  Object.entries(clean(draft.filters)).sort(([a], [b]) => a.localeCompare(b)),
])
export const sameDraft = (a, b) => canonical(a) === canonical(b)

// ---------------------------------------------------------------- saving a curated card

const hidden = (value) => typeof value === "string" && value.startsWith("_")

/**
 * "" when a card can be saved or pinned, else why not. The API rejects fields starting with an underscore, and a saved
 * report draws plain rows unless it carries a `view` (see views.jsx) that says how the card draws them. An "as of now" view
 * supplies its own hidden date on the server, so that one field is let through.
 */
export function cardSaveBlock({ body, rowsOf, valueKey = "value", special, series, view }) {
  const known = viewFor(view, body.dataset)
  const asOf = Boolean(known?.asOf) && body.dateField === "_asOf" && body.range?.preset === "today"
  const fields = [body.measure, asOf ? "" : body.dateField, ...(body.groupBy || []), ...Object.keys(body.filters || {})]
  if (fields.some(hidden)) return "This card shows figures as of now, which a saved report can’t reproduce."
  if (known) return ""
  if (rowsOf || valueKey !== "value" || (special && series)) return "This card draws custom columns that a saved report can’t reproduce."
  return ""
}

/** The saved-report config and chart for the card as it is on screen: its own query, the page's range and filters, and its view. `chart` is the card's view (a chart type, "number" or "table"). */
export function cardConfig({ body, chart, view }) {
  const known = viewFor(view, body.dataset)
  const asOf = Boolean(known?.asOf)
  const config = {
    dataset: body.dataset,
    measure: body.measure,
    ...(body.groupBy?.length && { groupBy: body.groupBy }),
    // An "as of now" view supplies the date field and the range itself.
    ...(!asOf && body.dateField && { dateField: body.dateField }),
    ...(!asOf && body.interval && { interval: body.interval }),
    ...(body.limit && { limit: body.limit }),
    ...(body.sort && { sort: body.sort }),
    range: asOf ? { preset: "today" } : body.range,
    ...(!asOf && body.compare && { compare: body.compare }),
    filters: clean(body.filters),
    ...(known && { view }),
  }
  return { config, chart: chart === "number" ? "kpi" : chart }
}

/** What the card's `chart` prop takes for a saved chart type. */
export const cardChart = (chart) => (chart === "kpi" ? "number" : chart)

// ---------------------------------------------------------------- sharing

export function visibilityNote(visibility, { teamName, money } = {}) {
  if (visibility === "private") return "Only you can see this report."
  const who = visibility === "tenant" ? "Everyone in the workspace can open and run it." : teamName ? `Everyone on “${teamName}” can open and run it.` : "Pick a team. Everyone on it can open and run the report."
  const notice = money ? " People who can’t see money figures get a notice instead of the figures." : ""
  return `${who} Only you and administrators can change it.${notice}`
}

// ---------------------------------------------------------------- dashboards

/** A widget as the API takes it back: its position and what it shows. A widget this viewer couldn't use goes back as only its id and position. */
export function widgetForSave(widget) {
  const { id, x, y, w, h } = widget
  if (widget.unavailable) return { id, x, y, w, h, unavailable: true }
  const out = { id, x, y, w, h, chart: widget.chart, title: widget.title }
  if (widget.savedReportId) out.savedReportId = widget.savedReportId
  else out.config = widget.config
  return out
}
export const widgetsForSave = (widgets) => widgets.map(widgetForSave)

export const newWidgetId = () => `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

/** The dashboard's widgets with a new one at the bottom of the grid. `widget` is `{ id, savedReportId | config, chart, title }`. */
export function appendWidget(widgets, widget) {
  if (widgets.length >= MAX_WIDGETS) throw Object.assign(new Error(`This dashboard already has ${MAX_WIDGETS} widgets.`), { code: "dashboard-full" })
  const bottom = widgets.reduce((max, w) => Math.max(max, w.y + w.h), 0)
  return [...widgetsForSave(widgets), { ...widget, x: 0, y: bottom, ...WIDGET_SIZE }]
}

// ---------------------------------------------------------------- chart notes

/** "Sep 26, 2026": a note's day. Notes sit on a calendar day, so it is read in UTC and never shifts with the viewer's time zone. */
export const noteDay = (date) => DateTime.fromISO(String(date).slice(0, 10), { zone: "UTC" }).toFormat("LLL d, yyyy")

/** "createdAt" as "Created at". */
export const dateFieldLabel = (field) => titleCase(field.replace(/([A-Z])/g, " $1").toLowerCase())


const next = (key, interval) => DateTime.fromISO(key, { zone: "UTC" }).plus({ [`${interval}s`]: 1 }).toISODate()

/**
 * Notes on a time series: each goes on the bucket whose days hold its date. Notes before the first bucket or after the last
 * are counted in `outside`. A chart without time buckets has no place for a marker.
 */
export function placeNotes(notes, rows, interval) {
  if (!interval || !rows.length) return { placed: [], outside: 0 }
  const end = next(rows[rows.length - 1].key, interval)
  const byKey = new Map()
  let outside = 0
  for (const note of notes) {
    const day = String(note.date).slice(0, 10)
    if (day < rows[0].key || day >= end) {
      outside += 1
      continue
    }
    let hit = rows[0]
    for (const row of rows) if (row.key <= day) hit = row
    if (!byKey.has(hit.key)) byKey.set(hit.key, { key: hit.key, label: hit.label, notes: [] })
    byKey.get(hit.key).notes.push(note)
  }
  return { placed: rows.filter((r) => byKey.has(r.key)).map((r) => byKey.get(r.key)), outside }
}

// ---------------------------------------------------------------- copy for filters, previews and pinning

/** "Unknown client": what a record that is not in the loaded list is called. Never its id. */
export const unknownName = (label) => `Unknown ${String(label).toLowerCase()}`

/** `{ label, value }` of a filter on an entry: the catalog's words, and a neutral name for a person, client or team that is not in the loaded lists. */
export function describeFilterParts(entry, key, value, names = {}) {
  const filter = (entry?.filters || []).find((f) => f.key === key)
  const label = filter?.label || titleCase(key.replace(/([A-Z])/g, " $1").toLowerCase())
  let shown = String(value)
  if (filter?.kind === "enum") shown = filter.options.find((o) => o.value === String(value))?.label || shown
  else if (filter?.kind === "reference") shown = names[filter.ref]?.get(String(value)) || unknownName(label)
  else if (filter?.kind === "flag" || value === true) shown = value === true || value === "true" ? "Yes" : "No"
  return { label, value: shown }
}

/** "Stage: Won" for a filter on an entry. */
export function describeFilter(entry, key, value, names = {}) {
  const { label, value: shown } = describeFilterParts(entry, key, value, names)
  return `${label}: ${shown}`
}

/** How long the preview waits before it asks: none for the first picture or when there is nothing to ask, else 400 ms. */
export const settleDelay = (settled, current) => (!settled || !current ? 0 : 400)

/** The dashboards to pick from when pinning: full ones are marked, and the start choice is the default or first with room ("" for a new dashboard). */
export function pinChoices(dashboards) {
  const options = dashboards.map((d) => ({ id: d.id, name: d.name, full: (d.widgetCount || 0) >= MAX_WIDGETS }))
  const open = dashboards.filter((d) => (d.widgetCount || 0) < MAX_WIDGETS)
  return { options, initial: (open.find((d) => d.isDefault) || open[0])?.id || "" }
}
