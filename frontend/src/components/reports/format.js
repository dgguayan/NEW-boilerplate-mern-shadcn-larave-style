// Numbers, changes and chart data for the Reports page. Pure, so they can be tested without a browser.
import { formatMoney } from "@/components/clients/format.js"

const integer = new Intl.NumberFormat("en-US")
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })
const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 })

const missing = (value) => value === null || value === undefined || Number.isNaN(Number(value))

export const count = (n) => (Math.abs(n) >= 10_000 ? compact.format(n) : integer.format(n))

/** "1,234", "$1,234.50", "12.5%", "3.5 days" or "2 KB" for a `number`, `money`, `percent`, `duration` or `bytes` value. */
export function formatValue(value, format = "number", currency) {
  if (missing(value)) return "—"
  const n = Number(value)
  switch (format) {
    case "money": return formatMoney(n, currency || "USD")
    case "percent": return `${decimal.format(n)}%`
    case "duration": return `${decimal.format(n)} ${n === 1 ? "day" : "days"}`
    case "bytes": {
      const units = ["B", "KB", "MB", "GB", "TB"]
      let size = Math.abs(n)
      let unit = 0
      while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1 }
      return `${n < 0 ? "−" : ""}${decimal.format(size)} ${units[unit]}`
    }
    default: return count(n)
  }
}

/** "+12.5%", "−3%", "0%", or "—" when there is no earlier figure to compare with. */
export function formatChange(value, previous) {
  if (missing(value) || missing(previous) || Number(previous) === 0) return "—"
  const change = Math.round(((Number(value) - Number(previous)) / Math.abs(Number(previous))) * 1000) / 10
  if (change === 0) return "0%"
  return `${change > 0 ? "+" : "−"}${decimal.format(Math.abs(change))}%`
}

/** Whether a change is good news. Pass `goodWhen = "down"` where less is better (overdue, at risk). */
export function changeTone(change, goodWhen = "up") {
  if (missing(change) || Number(change) === 0) return "neutral"
  return (Number(change) > 0) === (goodWhen === "up") ? "good" : "bad"
}

/**
 * Any report result as rows a chart or table can draw: `{ key, label, value, change, previous, drill, ... }`.
 * Engine rows carry `keys`; special reports return flat rows. `valueKey` picks another field of a flat row.
 * Rows in another currency than `currency` are left out, so figures are never added across currencies.
 */
export function tableOf(result, { currency, valueKey = "value" } = {}) {
  const meta = result?.meta || {}
  const rows = (result?.rows || [])
    .filter((row) => !currency || !row.currency || row.currency === currency)
    .map((row) => {
      const keys = row.keys ? keyList(row, meta) : []
      const label = row.keys ? keys.map((k) => k.label).join(" · ") || "Total" : row.label ?? String(row.key ?? "")
      const key = row.keys ? keys.map((k) => k.value).join("|") : String(row.key ?? row.stage ?? row.bucket ?? row.label ?? "")
      // A row can count different records in different fields (`drills`); the field shown decides which link is the row's.
      const own = row.drills?.[valueKey]
      return { ...row, key, label, value: Number(row[valueKey] ?? 0), change: row.change ?? null, previous: row.previous ?? null, drill: own ?? row.drill ?? null, ...((own || valueKey !== "value") && { drills: undefined }) }
    })
  return { rows, meta, format: meta.format || (meta.currency || meta.currencies?.length ? "money" : "number") }
}

// A row's own keys, the time bucket first: `meta.dims` lists only the groupBy dimensions, and a
// special report such as revenueSummary lists none, so the row is the source of truth.
function keyList(row, meta) {
  const names = Object.keys(row.keys)
  const ordered = [...(names.includes("date") ? ["date"] : []), ...(meta.dims || []).filter((d) => d !== "date"), ...names]
  return [...new Set(ordered)].map((name) => row.keys[name]).filter(Boolean)
}

/**
 * Two groups can carry one name (two people called Ann Lee): the later ones get a number, so a legend, a table and a
 * CSV can tell them apart. Groups keep their own values; only the label changes.
 */
function tellApart(items) {
  const used = new Set(items.map((item) => item.label))
  const seen = new Set()
  return items.map((item) => {
    if (!seen.has(item.label)) { seen.add(item.label); return item }
    let n = 2
    while (used.has(`${item.label} (${n})`)) n += 1
    const label = `${item.label} (${n})`
    used.add(label)
    return { ...item, label }
  })
}

// A group's own value, or its name in a stored result that kept only names.
const groupValue = (k) => String(k.value === undefined ? k.label : k.value)
// Never the name itself: a tag called "value" must not land on a row's own total. Encoded, as it also goes into a style name.
const seriesKey = (keys) => `s_${keys.map((k) => encodeURIComponent(groupValue(k))).join("_.")}`

/**
 * Rows with a time bucket or two groupings turned into one row per first key with a column per the rest. `series` is
 * `[{ key, label }]`: the key comes from the groups' values, the label is only what is shown. Each row keeps a link per series
 * (`drills`), and its own `drill` is for the row as a whole, without the split.
 */
export function pivot(result, options = {}) {
  const { rows: flat } = tableOf(result, options)
  const meta = result?.meta || {}
  const sources = (result?.rows || []).filter((row) => !options.currency || !row.currency || row.currency === options.currency)
  // Dates are already one row each; their labels are left as they are.
  const groupsOf = (rows) => (sources.some((row) => row.keys?.date) ? rows : tellApart(rows))
  const split = sources.length > 0 && sources.every((row) => row.keys && keyList(row, meta).length > 1)
  if (!split) return { rows: groupsOf(flat), series: [] }
  const series = new Map()
  const byGroup = new Map()
  flat.forEach((row, i) => {
    const [group, ...rest] = keyList(sources[i], meta)
    const name = seriesKey(rest)
    if (!series.has(name)) series.set(name, { key: name, label: rest.map((k) => k.label).join(" · ") })
    const at = groupValue(group)
    if (!byGroup.has(at)) byGroup.set(at, { key: at, label: group.label, drill: sources[i].rowDrill ?? row.drill, drills: {}, value: 0 })
    const entry = byGroup.get(at)
    entry[name] = (entry[name] || 0) + row.value
    entry.drills[name] = row.drill
    entry.value += row.value
  })
  return { rows: groupsOf([...byGroup.values()]), series: tellApart([...series.values()]) }
}

/** Where a mark leads: a series' own records when the row keeps a link per series, else the row's. The earlier period has none. */
export const linkOf = (row, series) => (series?.key === "previous" ? null : row?.drills ? row.drills[series.key] : row?.drill) || null

/** Other currencies the result has figures in: "Also in EUR, GBP". */
export const otherCurrencies = (meta, current) => (meta?.currencies || []).filter((c) => c !== current)
