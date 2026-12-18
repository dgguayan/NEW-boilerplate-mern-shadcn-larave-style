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

/** The currencies a reader may pick between: only those the stored figures really hold (see `heldCurrencies`). */
export const storedCurrencies = (card) => (card.unit === "money" && (card.choices || []).length > 1 ? card.choices : [])

/**
 * The currencies this stored result holds a figure for. A number holds one per `totals.byCurrency` entry; rows hold one per `row.currency`.
 * A special report stores the figures of a single currency whatever `meta.currencies` lists, so it holds none to pick from.
 */
export function heldCurrencies({ number, result, rows }) {
  // Only a plain dataset result (it names its `meta.measure`) has totals.byCurrency in its own measure; a special report’s holds
  // something else (a project budget’s holds budgets while its totals.value is spent).
  if (number) return result.meta?.measure ? Object.entries(result.totals?.byCurrency || {}).filter(([, v]) => Number.isFinite(Number(v))).map(([code]) => code) : []
  return [...new Set((rows || []).map((row) => row?.currency).filter(Boolean))]
}

const SHORT_EMPTY = "This list is shortened: none of its rows were kept."

/**
 * What to draw for one stored result. `view` and `chart` are the stored ones; `title` the report or widget name; `currency` the reader’s
 * pick. The answer says which `kind` of card it is (`unavailable`, `empty`, `number`, `list`, `table` or `chart`) and carries what that
 * kind needs. Money is shown one currency at a time, never added together, and no row leads anywhere.
 */
export function storedCard({ view: viewKey, chart: chartKey, title: titleProp, result: raw, unavailable, currency: picked, asOf }) {
  const known = viewDef(viewKey) ? viewKey : undefined
  // The saved chart type and grouping win over the view’s, as they do on the live card.
  const groupBy = raw?.meta?.dims?.length ? raw.meta.dims : undefined
  const draw = drawing(known, { title: titleProp || undefined, chart: chartKey ? cardChart(chartKey) : undefined, groupBy })
  const title = draw.title || titleProp || "Report"
  // A frozen as-of card says "As of <date>" beside its title; "as they are now" would contradict it.
  const description = asOf && draw.description ? draw.description.replace(/,? as they are now/, "") : draw.description
  const base = { title, description }
  if (unavailable || raw?.unavailable) return { ...base, kind: "unavailable", reason: unavailable || raw.reason }
  const result = stripLinks(raw || {})
  const meta = result.meta || {}
  const unit = draw.unit || meta.format || (meta.currency || meta.currencies?.length ? "money" : "number")
  const chart = draw.chart ?? "bar"
  const listed = isListView(known)
  const valueKey = draw.valueKey ?? "value"
  const isNumber = !listed && chart === "number"
  const rowsAll = listed || draw.rowsOf ? draw.rowsOf(result) : result.rows
  const rowSource0 = rowsAll
  const held = unit === "money" ? heldCurrencies({ number: isNumber, result, rows: rowsAll }) : []
  const choices = held.length > 1 ? held : []
  // One currency’s rows are all that survived a cut: that is the one to show, whatever the metadata lists first.
  const fixed = (held.length === 1 && !isNumber ? held[0] : null) || meta.currency || meta.currencies?.[0] || held[0] || null
  const currency = unit !== "money" ? null : choices.length ? (choices.includes(picked) ? picked : [meta.currency, ...(meta.currencies || [])].find((c) => choices.includes(c)) || choices[0]) : fixed
  const shortened = Boolean(result.rowsTruncated)
  // With a picker, a row that carries no currency belongs to none of them: it is left out, not shown under every currency.
  const rowSource = choices.length ? rowSource0.filter((row) => row?.currency === currency) : rowSource0
  const common = { ...base, result, unit, currency, currencies: meta.currencies || [], choices, others: unit === "money" && !choices.length ? otherCurrencies(meta, currency) : [], shortened, footer: draw.footer, meta }

  if (listed) {
    const rows = rowSource
    return { ...common, kind: rows.length ? "list" : "empty", emptyText: shortened && !rows.length ? SHORT_EMPTY : draw.emptyText || "Nothing in this range.", rows, columns: draw.columns, rowKey: draw.rowKey, context: { currency, meta } }
  }

  if (isNumber) {
    // A share of a curated view keeps no totals, so there is nothing to print; a signed-in snapshot stores them and shows them as the live card does.
    const value = choices.length ? result.totals.byCurrency[currency] : result.totals?.[valueKey]
    return Number.isFinite(Number(value)) && value !== null && value !== undefined
      ? { ...common, kind: "number", headline: formatValue(value, unit, currency) }
      : { ...common, kind: "empty", emptyText: "This snapshot holds no headline figure." }
  }
  const pivoted = pivot({ ...result, rows: rowSource }, { currency, valueKey })
  const series = pivoted.series.length ? pivoted.series.map((name) => ({ key: name, label: name })) : draw.series || [{ key: "value", label: title }]
  // No row of a stored result leads anywhere, whatever a view’s own rows say.
  const rows = pivoted.rows.map((row) => ({ ...row, drill: null }))
  const compared = series.length === 1 && rows.some((row) => row.previous !== null && row.previous !== undefined)
  const empty = rows.length === 0 || rows.every((row) => series.every((s) => !row[s.key]))
  return {
    ...common, kind: empty ? "empty" : chart === "table" ? "table" : "chart", emptyText: shortened && empty ? SHORT_EMPTY : "Nothing in this range.", type: chart === "table" ? "bar" : chart, rows, series, compared, goodWhen: draw.goodWhen ?? "up",
    firstColumn: draw.firstColumn || (meta.dims?.[0] === "date" || meta.interval ? "Period" : "Group"),
  }
}
