// What an open saved report runs with and shows. It runs with its own range, comparison and filters until the reader
// chooses one in the filter bar: only choices that are in the address count, and each one replaces just its own part.
import { COMPARES, FILTER_KEYS, PRESETS, rangeLabel } from "./params.js"

/** Which of the page's settings the address carries (a default range or `compare=none` counts: the reader picked it). */
export function explicitOf(searchParams) {
  const range = searchParams.has("range") || searchParams.has("from") || searchParams.has("to")
  const compare = searchParams.has("compare")
  const filters = FILTER_KEYS.filter((key) => (searchParams.get(key) || "").trim())
  return { range, compare, filters, any: range || compare || filters.length > 0 }
}

const configRange = (range = { preset: "last90" }) => (range.from ? { range: "custom", from: range.from, to: range.to } : { range: range.preset, from: "", to: "" })
const rangeOf = (shown) => (shown.range === "custom" && shown.from && shown.to ? { from: shown.from, to: shown.to } : { preset: shown.range === "custom" ? "last90" : shown.range })

/** The page's params with the report's own settings underneath: what the filter bar shows. `extra` holds saved filters the bar has no field for. */
export function effectiveParams(config, params, explicit) {
  const shown = { ...params, ...(explicit.range ? {} : configRange(config.range)), compare: explicit.compare ? params.compare : config.compare || "" }
  const saved = config.filters || {}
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
  const filters = { ...config.filters }
  for (const key of explicit.filters) filters[key] = params[key]
  return { range: rangeOf(shown), compare: shown.compare || null, filters }
}

/** "Last 7 days, compared with the previous period. The report’s own settings." */
export function viewSummary(shown, explicit) {
  const compare = COMPARES.find((c) => c.value === shown.compare)
  const range = PRESETS.some((p) => p.value === shown.range) ? rangeLabel(shown) : shown.range
  return `${range}${compare ? `, compared with ${compare.label.toLowerCase().replace("same period last year", "the same period last year").replace(/^previous period$/, "the previous period")}` : ""}. ${explicit.any ? "Changed from the report’s own settings." : "The report’s own settings."}`
}

/** The address for a report opened from the list: none of the range, comparison or filters set on another tab. */
export const openReportParams = (id) => new URLSearchParams({ tab: "saved", report: id })
