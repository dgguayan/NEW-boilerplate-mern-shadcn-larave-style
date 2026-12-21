// Which of the page's filters a report really uses. The catalog says what each report can be filtered by; the bar, the cards, the dashboard
// widgets, the downloads and the print all ask here, so a filter is never shown as applied where it does nothing. Pure.
import { entryOf, filterOptions } from "./builder.js"
import { COMPARES, FILTER_KEYS, FILTER_LABELS, filtersLabel, rangeLabel } from "./params.js"
import { isAsOfView, viewDef } from "./views.jsx"

// The reports each tab is drawn from (applied.test.js checks this against the tabs themselves). The key figures of the Overview
// cover everything, so only a currency narrows that page.
export const TAB_REPORTS = {
  revenue: ["revenueSummary", "invoiceAgeing", "payments"],
  pipeline: ["pipelineFunnel", "deals", "forecast"],
  clients: ["clientLifecycle", "clients", "clientHealth"],
  projects: ["projects", "projectBudget"],
  teams: ["teamTasks", "teamWorkload"],
  calendar: ["calendar"],
  documents: ["documents", "docActivity", "docShares"],
  messaging: ["messages", "messageReports"],
  activity: ["audit"],
}

/** The bar's filters one report (`{ dataset, measure, view }`) uses. A currency narrows a plain measure only when it is money (filterOptions), and every figure of a special report that lists it. */
export function usedBy(report, catalog) {
  return filterOptions(entryOf(catalog, report?.dataset), report).map((f) => f.key).filter((key) => FILTER_KEYS.includes(key))
}

/** The bar's filters that at least one card of a tab uses. */
export function filtersForTab(tab, catalog) {
  if (tab === "overview") return catalog?.seesMoney ? ["currency"] : []
  const keys = new Set((TAB_REPORTS[tab] || []).flatMap((key) => (entryOf(catalog, key)?.filters || []).map((f) => f.key)))
  return FILTER_KEYS.filter((key) => keys.has(key))
}

/** The chosen filters in two: what applies to this report, and the keys that do nothing on it. */
export function splitFilters(report, filters, catalog) {
  const used = usedBy(report, catalog)
  const applied = {}
  const ignored = []
  for (const [key, value] of Object.entries(filters || {})) {
    if (used.includes(key)) applied[key] = value
    else ignored.push(key)
  }
  return { applied, ignored }
}

/** "Tag filter doesn’t apply here.", or "" when everything applies. */
export function ignoredNote(keys) {
  if (!keys.length) return ""
  return `${keys.map((key) => FILTER_LABELS[key] || key).join(", ")} ${keys.length === 1 ? "filter doesn’t" : "filters don’t"} apply here.`
}

/** On the Overview a chosen currency narrows the money figures and the win rate; this names the ones it leaves alone. */
export function kpiCurrencyNote(kpis, currency) {
  const rest = currency ? kpis.filter((k) => !k.failed && !k.currency && k.format !== "money").map((k) => k.label) : []
  if (!rest.length) return ""
  return `Currency filter doesn’t apply to ${rest.length > 1 ? `${rest.slice(0, -1).join(", ")} or ${rest.at(-1)}` : rest[0]}.`
}

// Reports that don't follow the page's range: what their figures cover instead.
const SPAN = { invoiceAgeing: "As of now", clientHealth: "As of now", forecast: "Open deals as of now, next 6 months" }

/** What one card's figures cover and are narrowed by, as the labels of its download. `keys` are the filters it ignores. */
export function exportLabels({ dataset, view, dateField }, params, ignored = []) {
  const own = viewDef(view)?.span || SPAN[dataset] || (isAsOfView(view) || dateField === "_asOf" ? "As of now" : "")
  const mine = { ...params, ...Object.fromEntries(ignored.map((key) => [key, ""])) }
  return { rangeLabel: own || rangeLabel(params), filtersLabel: filtersLabel(mine) }
}

/** The first line of a printed tab or dashboard: range, comparison, currency and the other filters in effect. `range` words a dashboard that sets none. */
export function printLine(params, { seesMoney, range } = {}) {
  const compare = COMPARES.find((c) => c.value === params.compare)
  const parts = [`Range: ${range || rangeLabel(params)}`]
  if (compare) parts.push(`Compared with: ${compare.label.toLowerCase()}`)
  const money = seesMoney && (!params.used || params.used.includes("currency"))
  if (money) parts.push(`Currency: ${params.currency || "all (each card shows its own)"}`)
  parts.push(`Filters: ${filtersLabel({ ...params, currency: "" })}`)
  return parts.join(" · ")
}
