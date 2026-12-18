// A stored report (a snapshot or a shared copy) drawn with no way to leave it. Pure, so it is tested without a browser.
import { DateTime } from "luxon"

import { cardChart } from "./builder.js"
import { formatDay } from "./days.js"
import { formatValue, otherCurrencies, pivot } from "./format.js"
import { drawing, isListView, viewDef } from "./views.jsx"

export { formatDay }

/** A copy of a stored result with every link and id taken out, so nothing in it can lead anywhere. */
export function stripLinks(value) {
  if (Array.isArray(value)) return value.map(stripLinks)
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !["drill", "id", "_id"].includes(key)).map(([key, item]) => [key, stripLinks(item)]))
  }
  return value
}

const zoneOf = (zone) => zone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
const at = (value, zone) => DateTime.fromISO(String(value), { zone: zoneOf(zone) }).setLocale("en-US")

/** "Dec 19, 2026, 10:00 AM UTC": an instant in the reader’s zone, with the zone named. */
export function stamp(value, zone) {
  const date = at(value, zone)
  return date.isValid ? date.toFormat("LLL d, yyyy, h:mm a ZZZZ") : "—"
}

export function asOfText(takenAt, zone) {
  const date = at(takenAt, zone)
  return date.isValid ? `As of ${date.toFormat("LLL d, yyyy")}` : "As of the snapshot"
}

/** What is said about the dates a report covers. An as-of report has no range: it says when it was taken instead. */
export function rangeText({ range, asOf, takenAt, zone }) {
  if (asOf) return asOfText(takenAt, zone)
  return range?.label || ""
}

/** “Shared report · snapshot from <date> · expires <date>” */
export const bannerText = ({ takenAt, expiresAt, zone }) => `Shared report · snapshot from ${stamp(takenAt, zone)} · expires ${stamp(expiresAt, zone)}`

/** Why a public link did not open, in plain words. A closed link reads the same however it was closed. */
export function publicFailure(err) {
  const status = err?.response?.status
  if (status === 404) return { kind: "closed", title: "This link doesn’t work", text: "This link has expired or was turned off." }
  if (status === 429) return { kind: "busy", title: "Too many requests", text: "This link has been opened too many times in a short while. Wait a minute and try again." }
  return { kind: "error", title: "The report couldn’t be loaded", text: "Check your connection and try again." }
}

/** Widgets top to bottom, then left to right, each with its width in a 12 column grid. */
export const storedLayout = (widgets = []) =>
  [...widgets].sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0)).map((w) => ({ ...w, span: Math.min(12, Math.max(1, Math.round(Number(w.w) || 12))) }))

export const storedCurrencies = (card) => (card.unit === "money" && (card.currencies || []).length > 1 ? card.currencies : [])

/**
 * What to draw for one stored result. `view` and `chart` are the stored ones; `title` the report or widget name; `currency` the reader’s
 * pick. The answer says which `kind` of card it is (`unavailable`, `empty`, `number`, `list`, `table` or `chart`) and carries what that
 * kind needs. Money is shown one currency at a time, never added together, and no row leads anywhere.
 */
export function storedCard({ view: viewKey, chart: chartKey, title: titleProp, result: raw, unavailable, currency: picked }) {
  const known = viewDef(viewKey) ? viewKey : undefined
  const draw = drawing(known, { title: titleProp || undefined })
  const title = draw.title || titleProp || "Report"
  const base = { title, description: draw.description }
  if (unavailable || raw?.unavailable) return { ...base, kind: "unavailable", reason: unavailable || raw.reason }
  const result = stripLinks(raw || {})
  const meta = result.meta || {}
  const unit = draw.unit || meta.format || (meta.currency || meta.currencies?.length ? "money" : "number")
  const currency = unit === "money" ? picked || meta.currency || meta.currencies?.[0] || null : null
  const common = { ...base, result, unit, currency, currencies: meta.currencies || [], others: unit === "money" ? otherCurrencies(meta, currency) : [], shortened: Boolean(result.rowsTruncated), footer: draw.footer, meta }

  if (isListView(known)) {
    const rows = draw.rowsOf(result)
    return { ...common, kind: rows.length ? "list" : "empty", emptyText: draw.emptyText || "Nothing in this range.", rows, columns: draw.columns, rowKey: draw.rowKey, context: { currency, meta } }
  }

  const chart = draw.chart ?? cardChart(chartKey) ?? "bar"
  const valueKey = draw.valueKey ?? "value"
  if (chart === "number") {
    // A share of a curated view keeps no totals: a headline there would be empty or zero, so it is not printed.
    const value = known ? undefined : result.totals?.[valueKey]
    return Number.isFinite(Number(value)) && value !== null && value !== undefined
      ? { ...common, kind: "number", headline: formatValue(value, unit, currency) }
      : { ...common, kind: "empty", emptyText: "This snapshot holds no headline figure." }
  }
  const pivoted = pivot(draw.rowsOf ? { ...result, rows: draw.rowsOf(result) } : result, { currency, valueKey })
  const series = pivoted.series.length ? pivoted.series.map((name) => ({ key: name, label: name })) : draw.series || [{ key: "value", label: title }]
  // No row of a stored result leads anywhere, whatever a view’s own rows say.
  const rows = pivoted.rows.map((row) => ({ ...row, drill: null }))
  const compared = series.length === 1 && rows.some((row) => row.previous !== null && row.previous !== undefined)
  const empty = rows.length === 0 || rows.every((row) => series.every((s) => !row[s.key]))
  return {
    ...common, kind: empty ? "empty" : chart === "table" ? "table" : "chart", emptyText: "Nothing in this range.", type: chart === "table" ? "bar" : chart, rows, series, compared, goodWhen: draw.goodWhen ?? "up",
    firstColumn: draw.firstColumn || (meta.dims?.[0] === "date" || meta.interval ? "Period" : "Group"),
  }
}
