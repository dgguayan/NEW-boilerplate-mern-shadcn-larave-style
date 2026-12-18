// One registry of how each curated report card is drawn, keyed by `view` (for example "revenue.topClients").
// Several cards share one special report and differ only in which rows, columns or series they show, so a saved report,
// a pinned widget and the card on its tab all look the view up here: a card and its saved copy can't drift apart.
//
// An entry holds only presentation. What data is fetched (dataset, measure, range, filters) is the card's own query, and
// who may see it is decided by the server. The backend keeps the list of keys, and the report each belongs to, in
// backend/services/reports/views.js; views.test.js checks the two agree.
//
// Entry fields:
//   dataset      the report (special report key, or dataset) the view belongs to; the server accepts the view only with it
//   special      true when `dataset` is a special report (the card asks for it by name; its measure is "value")
//   asOf         true for a view that shows figures as of now: the server supplies the hidden date, and there is no range
//   kind         "chart" (default) or "list": a list is a table of records (columns, rowKey, emptyText)
//   title, description, chart, allowTypes, goodWhen, firstColumn   as on a ReportCard
//   groupBy      the grouping `firstColumn` names: the column is labelled so only while the card is grouped that way
//   span         what the figures cover, for a list that never follows the range ("All time")
//   defaults     what a saved filter falls back on when it is cleared (the server's own default), shown instead of nothing
//   needs        saved filters the view is about ("overdue" for overdue projects): their chip on an open report can't be cleared
//   rowsOf(result)  lifts a list out of the result into rows (lost reasons, weekdays, top clients)
//   series       the lines or bars to draw from the rows; valueKey and unit say which number and how to write it
//   columns      for a list: `{ header, align?, cell(row, { currency, meta }), csv(row, { currency, meta }) }`
//   footer(result)  a note under the figures
import { HealthBadge } from "@/components/clients/shared.jsx"
import { label } from "@/components/clients/format.js"
import { Status } from "@/components/teams/shared.jsx"
import { formatDay } from "./days.js"
import { clientLink, money, RecordLink } from "./tabs/parts.jsx"

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

// ---- charts: rows, series and units
const rows = (result) => result.rows || []
const reasons = (result) => (result.lostReasons || []).map((r) => ({ key: r.reason ?? "Hidden", label: r.reason ?? "Hidden", value: r.count, drill: r.drill }))
const weekdays = (result) => (result.meta?.perWeekday || []).map((d) => ({ key: String(d.weekday), label: WEEKDAYS[d.weekday - 1], value: d.count }))
const categories = (result) => (result.meta?.perCategory || []).map((c) => ({ key: c.name, label: c.name, value: c.count }))
const resources = (result) => (result.meta?.resources || []).map((r) => ({ key: r.id ?? r.name, label: r.name, value: Math.round(r.utilization * 100) }))

const COLLECTED_SERIES = [{ key: "invoiced", label: "Invoiced" }, { key: "collected", label: "Collected" }]
const OUTSTANDING_SERIES = [{ key: "outstanding", label: "Outstanding" }]
const LIFECYCLE_SERIES = [
  { key: "new", label: "New" },
  { key: "churned", label: "Churned" },
  { key: "reactivated", label: "Reactivated" },
  { key: "net", label: "Net change", line: true },
]

function historyNote(result) {
  const start = result.meta?.historyStart
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      {start ? `Churned and reactivated counts start on ${formatDay(start)}; earlier changes weren’t recorded.` : "No status changes have been recorded yet, so churned and reactivated counts are 0."}
    </p>
  )
}

// ---- lists: columns
const TOP_COLUMNS = [
  { header: "Client", cell: (row) => clientLink(row.client), csv: (row) => row.client.name },
  { header: "Collected", align: "right", cell: (row, { currency }) => money(row.revenue, currency), csv: (row) => row.revenue },
]
const clientKey = (row, index) => row.client?.id ?? index

const AT_RISK_COLUMNS = [
  { header: "Client", cell: (row) => clientLink(row.client), csv: (row) => row.client.name },
  { header: "Health", cell: (row) => <HealthBadge health={{ band: "at_risk", score: row.score }} />, csv: (row) => row.score },
  { header: "Owner", cell: (row) => row.ownerName || "—", csv: (row) => row.ownerName || "" },
]
const NO_CONTACT_COLUMNS = [
  { header: "Client", cell: (row) => clientLink(row.client), csv: (row) => row.client.name },
  { header: "Last contact", cell: (row) => (row.lastContactAt ? formatDay(row.lastContactAt) : "Never"), csv: (row) => (row.lastContactAt ? formatDay(row.lastContactAt) : "Never") },
  { header: "Days", align: "right", cell: (row) => row.days ?? "—", csv: (row) => row.days ?? "" },
]
const BUDGET_COLUMNS = [
  { header: "Project", cell: (row) => <RecordLink to={row.drill}>{row.project.title}</RecordLink>, csv: (row) => row.project.title },
  { header: "Client", cell: (row) => row.client?.name || "—", csv: (row) => row.client?.name || "" },
  { header: "Budget", align: "right", cell: (row, { currency }) => money(row.budget, currency), csv: (row) => row.budget },
  { header: "Spent", align: "right", cell: (row, { currency }) => money(row.spent, currency), csv: (row) => row.spent },
  {
    header: "Used",
    align: "right",
    cell: (row) => <span className={row.overBudget ? "font-medium text-destructive" : undefined}>{row.usedPct}%{row.overBudget && " (over)"}</span>,
    csv: (row) => `${row.usedPct}%`,
  },
  { header: "Invoiced", align: "right", cell: (row, { currency }) => money(row.invoiced, currency), csv: (row) => row.invoiced },
]
const WORKLOAD_COLUMNS = [
  { header: "Member", cell: (row) => <RecordLink to={row.drill}>{row.label}</RecordLink>, csv: (row) => row.label },
  { header: "Availability", cell: (row) => (row.availability ? <Status value={row.availability} /> : "—"), csv: (row) => (row.availability ? label(row.availability) : "") },
  { header: "Open", align: "right", cell: (row) => row.open, csv: (row) => row.open },
  { header: "Blocked", align: "right", cell: (row) => row.blocked, csv: (row) => row.blocked },
  { header: "Overdue", align: "right", cell: (row) => row.overdue, csv: (row) => row.overdue },
  { header: "Completed", align: "right", cell: (row) => row.completed, csv: (row) => row.completed },
]
const budgetNote = (result) => result.truncated && <p className="mt-2 text-xs text-muted-foreground">Showing the 50 projects that have used the most of their budget.</p>
const workloadNote = (result) => result.truncated && <p className="mt-2 text-xs text-muted-foreground">Showing the 50 people with the most open tasks.</p>

// A list that was cut says how much of it is shown.
const cutNote = (shown, total) => total > shown && <p className="mt-2 text-xs text-muted-foreground">Showing {shown} of {total}.</p>
const atRiskNote = (result) => cutNote((result.atRisk || []).length, result.totals?.atRisk)
const noContactNote = (result) => cutNote((result.noContact || []).length, result.totals?.noContact)

export const VIEWS = {
  // Revenue
  "revenue.collectedVsInvoiced": {
    dataset: "revenueSummary", special: true,
    title: "Collected vs invoiced", description: "Money invoiced and money collected, by month.",
    chart: "line", allowTypes: ["line", "area", "bar"], series: COLLECTED_SERIES,
  },
  "revenue.outstanding": {
    dataset: "revenueSummary", special: true,
    title: "Outstanding at month end", description: "What clients still owed at the end of each month.",
    chart: "area", allowTypes: ["area", "line", "bar"], series: OUTSTANDING_SERIES, goodWhen: "down",
  },
  "revenue.topClients": {
    dataset: "revenueSummary", special: true, kind: "list",
    title: "Top clients by revenue", description: "Most collected in the range.",
    rowsOf: (result) => result.topClients || [], columns: TOP_COLUMNS, rowKey: clientKey,
  },
  "revenue.topLifetime": {
    dataset: "revenueSummary", special: true, kind: "list",
    title: "Top clients, all time", span: "All time", description: "Most collected since the start.",
    rowsOf: (result) => result.topLifetime || [], columns: TOP_COLUMNS, rowKey: clientKey, emptyText: "Nothing collected yet.",
  },
  // Pipeline
  "pipeline.funnel": {
    dataset: "pipelineFunnel", special: true,
    title: "Pipeline funnel", description: "Deals created in the range, by stage.",
    chart: "funnel", allowTypes: ["funnel", "bar", "donut"], valueKey: "count", unit: "number",
  },
  "pipeline.lostReasons": {
    dataset: "pipelineFunnel", special: true,
    title: "Lost reasons", description: "Why deals closed in the range were lost.",
    chart: "bar", allowTypes: ["bar", "donut"], rowsOf: reasons, unit: "number",
  },
  // Clients
  "clients.lifecycle": {
    dataset: "clientLifecycle", special: true,
    title: "New, churned and reactivated", description: "Clients gained and lost each month, with the net change as a line.",
    chart: "stackedBar", allowTypes: ["stackedBar", "bar", "line"], series: LIFECYCLE_SERIES, footer: historyNote,
  },
  "clients.atRisk": {
    dataset: "clientHealth", special: true, kind: "list",
    title: "Clients at risk", description: "Lowest health scores first.",
    rowsOf: (result) => result.atRisk || [], columns: AT_RISK_COLUMNS, rowKey: clientKey, emptyText: "No clients are at risk.", footer: atRiskNote,
  },
  "clients.noContact": {
    dataset: "clientHealth", special: true, kind: "list",
    title: "No recent contact", description: "Longest silence first.",
    rowsOf: (result) => result.noContact || [], columns: NO_CONTACT_COLUMNS, rowKey: clientKey, emptyText: "Every client has been contacted recently.", footer: noContactNote,
    defaults: { noContactDays: 30 },
  },
  // Projects
  "projects.budget": {
    dataset: "projectBudget", special: true, kind: "list",
    title: "Budget vs spent", description: "Projects with a budget, in the currency of their client.",
    rowsOf: rows, columns: BUDGET_COLUMNS, rowKey: (row, index) => row.project?.id ?? index, emptyText: "No projects have a budget.", footer: budgetNote,
  },
  // Teams
  "teams.workload": {
    dataset: "teamWorkload", special: true, kind: "list",
    title: "Workload", description: "Open, blocked and overdue tasks as they are now; completed tasks are those finished in the range.",
    rowsOf: rows, columns: WORKLOAD_COLUMNS, rowKey: (row, index) => row.user?.id || row.label || index, emptyText: "No workload to show.", footer: workloadNote,
  },
  // Calendar
  "calendar.weekday": {
    dataset: "calendar", special: true,
    title: "Events by weekday", chart: "bar", allowTypes: ["bar", "donut"], rowsOf: weekdays, unit: "number",
  },
  "calendar.category": {
    dataset: "calendar", special: true,
    title: "Events by category", chart: "donut", allowTypes: ["donut", "bar"], rowsOf: categories, unit: "number",
  },
  "calendar.resources": {
    dataset: "calendar", special: true,
    title: "Resource use", description: "Booked hours as a share of working hours (Monday to Friday, 9 to 6).",
    chart: "bar", allowTypes: ["bar"], rowsOf: resources, unit: "percent",
  },
  // "As of now": every project as it stands today, whenever it was created. The server supplies the date.
  "projects.byStatus": {
    dataset: "projects", asOf: true,
    title: "Projects by status", description: "All projects, as they are now.",
    chart: "donut", allowTypes: ["donut", "bar"],
  },
  "projects.byCategory": {
    dataset: "projects", asOf: true,
    title: "Projects by category", description: "All projects, as they are now.",
    chart: "bar", allowTypes: ["bar", "donut"],
  },
  "projects.overdue": {
    dataset: "projects", asOf: true,
    title: "Overdue projects", description: "Past their due date and not finished, by client.",
    chart: "table", allowTypes: ["bar", "donut"], goodWhen: "down", firstColumn: "Client", groupBy: ["client"], needs: ["overdue"],
  },
}

/** The entry for a view key, or null for none or one this build doesn't know (an older client, a removed view): drawn plain. */
export const viewDef = (key) => (typeof key === "string" && Object.hasOwn(VIEWS, key) ? VIEWS[key] : null)

/** The entry for a view only when it belongs to `dataset`; a view on another report is not drawn. */
export const viewFor = (key, dataset) => {
  const view = viewDef(key)
  return view && (!dataset || view.dataset === dataset) ? view : null
}

/** The saved filters a view cannot be drawn without (their chip is shown but not clearable). */
export const viewNeeds = (key) => viewDef(key)?.needs || []

/** What the server falls back on for a filter of this view that is not set: `{ key: value }`. */
export const viewDefaults = (key) => viewDef(key)?.defaults || {}

export const isListView = (key) => viewDef(key)?.kind === "list"
export const isAsOfView = (key) => Boolean(viewDef(key)?.asOf)

/** What a card is drawn with: its own props, and for each one it leaves out, the view's. */
const DRAWN = ["title", "description", "chart", "allowTypes", "series", "valueKey", "unit", "rowsOf", "goodWhen", "firstColumn", "footer", "columns", "rowKey", "emptyText"]
export function drawing(key, props = {}) {
  const view = viewDef(key)
  const out = {}
  for (const name of DRAWN) out[name] = props[name] !== undefined ? props[name] : view?.[name]
  // The view's first column names its own grouping: grouped another way (in the builder), it would mislabel the column.
  const grouped = props.groupBy
  if (props.firstColumn === undefined && view?.groupBy && grouped && view.groupBy.join() !== grouped.join()) out.firstColumn = undefined
  return { ...out, special: props.special !== undefined ? props.special : view?.special ? view.dataset : undefined }
}

/** The view a saved config carries when this build knows it and it belongs to the config's dataset, else undefined. */
export const configView = (config) => (viewFor(config?.view, config?.dataset) ? config.view : undefined)

/** What is lost when a draft with this view changes dataset, said before it happens. "" when there is no view. */
export function viewLossNote(key) {
  const view = viewDef(key)
  if (!view) return ""
  if (view.asOf) return "This report shows figures as of now. A different dataset draws it as a plain chart over a date range."
  return `This report is drawn as “${view.title}”${view.kind === "list" ? ", a list" : ""}. A different dataset draws it as a plain chart.`
}
