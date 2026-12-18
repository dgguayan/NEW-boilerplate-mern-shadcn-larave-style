import { createContext, useContext } from "react"

// The Reports page keeps its state in the address bar. These helpers read it, write it back (leaving
// defaults out so links stay short) and turn it into what the API takes.

export const TABS = ["overview", "revenue", "pipeline", "clients", "projects", "teams", "calendar", "documents", "messaging", "activity", "saved"]

export const PRESETS = [
  { value: "today", label: "Today" },
  { value: "last7", label: "Last 7 days" },
  { value: "last30", label: "Last 30 days" },
  { value: "last90", label: "Last 90 days" },
  { value: "thisMonth", label: "This month" },
  { value: "lastMonth", label: "Last month" },
  { value: "thisQuarter", label: "This quarter" },
  { value: "lastQuarter", label: "Last quarter" },
  { value: "thisYear", label: "This year" },
  { value: "lastYear", label: "Last year" },
  { value: "ytd", label: "Year to date" },
  { value: "custom", label: "Custom range" },
]

export const COMPARES = [
  { value: "previous", label: "Previous period" },
  { value: "year", label: "Same period last year" },
]

export const FILTER_KEYS = ["owner", "team", "client", "tag", "currency"]

export const DEFAULTS = { tab: "overview", range: "last90" }

// Which filters a tab can use. The server ignores a filter a report has no use for; the bar says so.
export const FILTERS_BY_TAB = {
  overview: ["currency"],
  revenue: ["client", "currency"],
  pipeline: ["owner", "client", "currency"],
  clients: ["owner", "team", "tag"],
  projects: ["owner", "client"],
  teams: ["team"],
  calendar: ["owner"],
  documents: ["owner"],
  messaging: [],
  activity: [],
  saved: FILTER_KEYS,
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const REPORT_ID = /^[a-f0-9]{24}$/i
const text = (searchParams, key) => (searchParams.get(key) || "").trim()

/** The address bar as `{ tab, range, from, to, compare, owner, team, client, tag, currency }`. */
export function readReportParams(searchParams) {
  const tab = text(searchParams, "tab")
  const range = text(searchParams, "range")
  const compare = text(searchParams, "compare")
  const from = text(searchParams, "from")
  const to = text(searchParams, "to")
  const params = {
    tab: TABS.includes(tab) ? tab : DEFAULTS.tab,
    range: PRESETS.some((p) => p.value === range) ? range : DEFAULTS.range,
    from: DAY.test(from) ? from : "",
    to: DAY.test(to) ? to : "",
    compare: COMPARES.some((c) => c.value === compare) ? compare : "",
    // The saved report that is open on the Saved tab.
    report: REPORT_ID.test(text(searchParams, "report")) ? text(searchParams, "report") : "",
  }
  for (const key of FILTER_KEYS) params[key] = key === "currency" ? text(searchParams, key).toUpperCase() : text(searchParams, key)
  return params
}

/** A new set of params with `patch` applied. Defaults and empty values are left out. */
export function writeReportParams(searchParams, patch) {
  const merged = { ...readReportParams(searchParams), ...patch }
  // Leaving "custom" forgets its dates.
  if (merged.range !== "custom") {
    merged.from = ""
    merged.to = ""
  }
  // An open saved report belongs to the Saved tab.
  if (merged.tab !== "saved") merged.report = ""
  // A saved report that is open runs with its own settings until the reader chooses: the default range and "no comparison"
  // are choices there, so they stay in the address (as `range=last90` and `compare=none`).
  const open = merged.tab === "saved" && Boolean(merged.report)
  const keepRange = open && (patch.range !== undefined ? Boolean(patch.range) : searchParams.has("range"))
  const keepNone = open && (patch.compare !== undefined ? patch.compare === "" : searchParams.get("compare") === "none")
  const next = new URLSearchParams()
  for (const key of ["tab", "report", "range", "from", "to", "compare", ...FILTER_KEYS]) {
    const value = merged[key]
    if (key === "compare" && !value && keepNone) {
      next.set(key, "none")
      continue
    }
    if (!value || (value === DEFAULTS[key] && !(key === "range" && keepRange))) continue
    next.set(key, value)
  }
  return next
}

/** Reset: every filter, range and comparison back to its default; the tab stays. */
export const resetParams = (searchParams) => {
  const { tab, report } = readReportParams(searchParams)
  return writeReportParams(new URLSearchParams(), { tab, report })
}

const rangeOf = (params) => (params.range === "custom" && params.from && params.to ? { from: params.from, to: params.to } : { preset: params.range === "custom" ? DEFAULTS.range : params.range })

/** The body `POST /reports/query` takes, minus dataset and measure. */
export function toQuery(params, zone, tab) {
  const filters = {}
  // A filter the tab does not use may still sit in the address bar; it must not narrow what the tab shows.
  const used = tab ? FILTERS_BY_TAB[tab] || [] : FILTER_KEYS
  for (const key of FILTER_KEYS) if (params[key] && used.includes(key)) filters[key] = params[key]
  return { range: rangeOf(params), ...(params.compare && { compare: params.compare }), filters, zone }
}

/** The flat query string `GET /reports/overview` takes. */
export function toOverviewParams(params, zone) {
  const range = rangeOf(params)
  return { ...(range.preset ? { range: range.preset } : range), ...(params.compare && { compare: params.compare }), ...(params.currency && { currency: params.currency }), zone }
}

/** "Last 90 days", or "Jan 1, 2026 to Jan 31, 2026" for a custom range. */
export function rangeLabel(params) {
  if (params.range === "custom" && params.from && params.to) return `${params.from} to ${params.to}`
  return (PRESETS.find((p) => p.value === params.range) || PRESETS[3]).label
}

/** The filters that are set, as text for a CSV header. */
export const filtersLabel = (params) => [...FILTER_KEYS.filter((k) => params[k]).map((k) => `${k}: ${params[k]}`), ...Object.entries(params.extra || {}).map(([k, v]) => `${k}: ${v}`)].join("; ") || "None"

/** What every card and tab on the Reports page shares: the params, the query base, the time zone and the export list. */
export const ReportScope = createContext(null)
export const useReportScope = () => useContext(ReportScope)

/** The request body of one card: the page's range, comparison and filters, unless the card sets its own range. */
export function cardBody({ special, query, base, currency }) {
  const own = Boolean(query?.range)
  return {
    ...(special ? { dataset: special, measure: "value" } : {}),
    ...query,
    range: own ? query.range : base.range,
    // A card with its own range is a snapshot; comparing it with an earlier period means nothing.
    ...(!own && base.compare && { compare: base.compare }),
    zone: base.zone,
    filters: { ...query?.filters, ...base.filters, ...(currency && { currency }) },
  }
}
