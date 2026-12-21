// The one rule for what a report card shows: which currency, in what unit, which series and rows, and the headline figure.
// The live card, the record list, the figures row and a stored copy all read a result through here, so they can't drift apart. Pure.
import { formatValue, otherCurrencies, pivot } from "./format.js"
import { drawing, isListView } from "./views.jsx"

/** The currency a live result is shown in: the one asked for, else the report's own, else the first it has figures in. */
export const currencyOf = (meta, asked) => asked || meta?.currency || meta?.currencies?.[0] || null

/** How the values are written. A result that names currencies is money unless it says otherwise. */
const unitOf = (draw, meta) => draw.unit || meta.format || (meta.currency || meta.currencies?.length ? "money" : "number")

const has = (value) => value !== null && value !== undefined && Number.isFinite(Number(value))

/**
 * The currencies a stored result holds a figure for. A number holds one per `totals.byCurrency` entry; rows hold one per `row.currency`.
 * A special report stores the figures of a single currency whatever `meta.currencies` lists, so it holds none to pick from.
 */
export function heldCurrencies({ number, result, rows }) {
  // Only a plain dataset result (it names its `meta.measure`) has totals.byCurrency in its own measure; a special report’s holds
  // something else (a project budget’s holds budgets while its totals.value is spent).
  if (number) return result.meta?.measure ? Object.entries(result.totals?.byCurrency || {}).filter(([, v]) => has(v)).map(([code]) => code) : []
  return [...new Set((rows || []).map((row) => row?.currency).filter(Boolean))]
}

// A stored result can't be asked again: the reader picks among the currencies it holds. One currency’s rows are all that
// survived a cut: that is the one to show, whatever the metadata lists first.
function storedCurrency({ held, number, meta, asked }) {
  if (held.length > 1) return held.includes(asked) ? asked : [meta.currency, ...(meta.currencies || [])].find((c) => held.includes(c)) || held[0]
  return (held.length === 1 && !number ? held[0] : null) || currencyOf(meta) || held[0] || null
}

/**
 * Read one result for a card. `view` is its view key, `currency` the reader's pick, and the rest are the card's own props (see `drawing`),
 * which win over the view's. `stored` reads a saved copy. Returns `{ draw, title, chart, kind, unit, currency, choices, others, series,
 * rows, compared, empty, headline, headlineValue, valueKey }`; `kind` is "list", "number", "table" or "chart".
 */
export function readCard(result, { view, currency: asked, stored = false, ...props } = {}) {
  const draw = drawing(view, props)
  const meta = result?.meta || {}
  const chart = draw.chart ?? "bar"
  const kind = isListView(view) ? "list" : ["number", "table"].includes(chart) ? chart : "chart"
  const valueKey = draw.valueKey ?? "value"
  const unit = unitOf(draw, meta)
  const isMoney = unit === "money"
  // `rowsOf` lifts a list that is not the result's rows (lost reasons, top clients) into rows.
  const source = (result && (draw.rowsOf ? draw.rowsOf(result) : result.rows)) || []
  const held = stored && isMoney ? heldCurrencies({ number: kind === "number", result: result || {}, rows: source }) : []
  const choices = stored ? (held.length > 1 ? held : []) : isMoney ? meta.currencies || [] : []
  const currency = stored ? (isMoney ? storedCurrency({ held, number: kind === "number", meta, asked }) : null) : currencyOf(meta, asked)
  // With a stored pick, a row that carries no currency belongs to none of them: it is left out, not shown under every currency.
  const rowsIn = stored && choices.length ? source.filter((row) => row?.currency === currency) : source
  const others = stored ? (isMoney && !choices.length ? otherCurrencies(meta, currency) : []) : isMoney || kind === "list" ? otherCurrencies(meta, currency) : []
  const common = { draw, title: draw.title, chart, kind, unit, currency, choices, others, valueKey }

  if (kind === "list") return { ...common, rows: rowsIn, series: [], compared: false, empty: rowsIn.length === 0, headline: null, headlineValue: null }

  const base = pivot({ ...result, rows: rowsIn }, { currency: currency || undefined, valueKey })
  const series = base.series.length ? base.series : draw.series || [{ key: "value", label: draw.title }]
  const rows = base.rows
  const headlineValue = kind !== "number" ? null : (stored && choices.length ? result?.totals?.byCurrency?.[currency] : result?.totals?.[valueKey]) ?? null
  return {
    ...common, rows, series,
    compared: series.length === 1 && rows.some((row) => row.previous !== null && row.previous !== undefined),
    empty: rows.length === 0 || rows.every((row) => series.every((s) => !row[s.key])),
    headline: kind === "number" ? formatValue(headlineValue, unit, currency) : null,
    headlineValue,
    hasHeadline: kind === "number" && has(headlineValue),
  }
}
