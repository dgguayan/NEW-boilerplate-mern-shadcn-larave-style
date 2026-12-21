// What an open saved report runs with and shows. It runs with its own range, comparison and filters until the reader
// chooses one in the filter bar: only choices that are in the address count, and each one replaces just its own part.
import { describeFilterParts } from "./builder.js"
import { calendarRange } from "./days.js"
import { COMPARES, FILTER_KEYS, offKeys, rangeLabel } from "./params.js"

/** Which of the page's settings the address carries (a default range or `compare=none` counts: the reader picked it). */
export function explicitOf(searchParams, locked = []) {
  const range = searchParams.has("range") || searchParams.has("from") || searchParams.has("to")
  const compare = searchParams.has("compare")
  const filters = FILTER_KEYS.filter((key) => (searchParams.get(key) || "").trim())
  // A filter the report is about (overdue, for overdue projects) can't be switched off, even by a hand-written address.
  const off = offKeys(searchParams.get("off") || "").filter((key) => !locked.includes(key))
  return { range, compare, filters, off, any: range || compare || filters.length > 0 || off.length > 0 }
}

function configRange(stored = { preset: "last90" }) {
  const range = calendarRange(stored)
  return range.from ? { range: "custom", from: range.from, to: range.to } : { range: range.preset, from: "", to: "" }
}
const rangeOf = (shown) => (shown.range === "custom" && shown.from && shown.to ? { from: shown.from, to: shown.to } : { preset: shown.range === "custom" ? "last90" : shown.range })

/** The page's params with the report's own settings underneath: what the filter bar shows. `extra` holds saved filters the bar has no field for. */
export function effectiveParams(config, params, explicit) {
  const shown = { ...params, ...(explicit.range ? {} : configRange(config.range)), compare: explicit.compare ? params.compare : config.compare || "" }
  // A custom range without dates runs as the default, so it is shown as that.
  if (shown.range === "custom" && !(shown.from && shown.to)) Object.assign(shown, { range: "last90", from: "", to: "" })
  // Filters the reader switched off are not in effect, whatever the report saved.
  const saved = Object.fromEntries(Object.entries(config.filters || {}).filter(([key]) => !explicit.off.includes(key)))
  const extra = {}
  for (const [key, value] of Object.entries(saved)) {
    if (!FILTER_KEYS.includes(key) && value !== "" && value != null) extra[key] = value
  }
  for (const key of FILTER_KEYS) shown[key] = explicit.filters.includes(key) ? params[key] : saved[key] != null ? String(saved[key]) : ""
  return { ...shown, extra }
}

/** The body `/saved/:id/run` takes: the effective range and comparison (`null` for none) and the saved filters with the reader's laid over them. */
export function runBodyOf(config, params, explicit) {
  const shown = effectiveParams(config, params, explicit)
  const filters = Object.fromEntries(Object.entries(config.filters || {}).filter(([key]) => !explicit.off.includes(key)))
  for (const key of explicit.filters) filters[key] = params[key]
  // Only the saved filters really switched off need telling to the server.
  const omit = explicit.off.filter((key) => key in (config.filters || {}) && !(key in filters))
  return { range: rangeOf(shown), compare: shown.compare || null, filters, ...(omit.length && { omit }) }
}

/** The query the card of an open saved report is drawn from: the report's own, with the filters in effect (switched-off ones left out). */
export const cardQueryOf = (config, run) => ({
  dataset: config.dataset, measure: config.measure, groupBy: config.groupBy, dateField: config.dateField, interval: config.interval,
  limit: config.limit, sort: config.sort, filters: run.filters,
})

/** What `runSaved` is called with for a card body: the filters of that body (so a cleared one stays out), and `omit` for the server. */
export const runArgsOf = (run, body) => ({ range: run.range, compare: run.compare, filters: body.filters, ...(run.omit && { omit: run.omit }), zone: body.zone })

/** "Last 7 days, compared with the previous period. The report’s own settings." */
export function viewSummary(shown, explicit) {
  // "As of now" has no range or comparison of its own to change; only the filters can differ from the saved ones.
  if (shown.asOf) return `As of now, whatever the date range. ${explicit.filters.length || explicit.off.length ? "Changed from the report’s own settings." : "The report’s own settings."}`
  const compare = COMPARES.find((c) => c.value === shown.compare)
  const range = rangeLabel(shown)
  return `${range}${compare ? `, compared with ${compare.label.toLowerCase().replace("same period last year", "the same period last year").replace(/^previous period$/, "the previous period")}` : ""}. ${explicit.any ? "Changed from the report’s own settings." : "The report’s own settings."}`
}

/** The saved filters in effect that the filter bar has no field for, as `{ key, label, value }` for a clearable chip. */
export const filterChips = (extra = {}, entry, names = {}) => Object.entries(extra).map(([key, value]) => ({ key, ...describeFilterParts(entry, key, value, names) }))

/** Filters of a view that are not set (cleared, or never saved) run on the server's default: a fixed chip that says so. */
export const defaultChips = (defaults = {}, extra = {}, entry, names = {}) => Object.entries(defaults)
  .filter(([key]) => extra[key] == null || extra[key] === "")
  .map(([key, value]) => {
    const part = describeFilterParts(entry, key, value, names)
    return { key, label: part.label, value: `${part.value} (default)`, fixed: true }
  })

/** The address for a report opened from the list: none of the range, comparison or filters set on another tab. */
export const openReportParams = (id) => new URLSearchParams({ tab: "saved", report: id })
