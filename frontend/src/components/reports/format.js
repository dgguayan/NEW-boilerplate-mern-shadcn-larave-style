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
      return { ...row, key, label, value: Number(row[valueKey] ?? 0), change: row.change ?? null, previous: row.previous ?? null, drill: row.drill ?? null }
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

/** Rows with a time bucket or two groupings turned into one row per first key with a column per the rest. */
export function pivot(result, options = {}) {
  const { rows: flat } = tableOf(result, options)
  const sources = (result?.rows || []).filter((row) => !options.currency || !row.currency || row.currency === options.currency)
  const split = sources.length > 0 && sources.every((row) => row.keys && keyList(row, result.meta || {}).length > 1)
  if (!split) return { rows: flat, series: [] }
  const series = []
  const byGroup = new Map()
  flat.forEach((row, i) => {
    const [group, ...rest] = keyList(sources[i], result.meta || {})
    const name = rest.map((k) => k.label).join(" · ")
    if (!series.includes(name)) series.push(name)
    if (!byGroup.has(group.value)) byGroup.set(group.value, { key: String(group.value), label: group.label, drill: row.drill, value: 0 })
    const entry = byGroup.get(group.value)
    entry[name] = (entry[name] || 0) + row.value
    entry.value += row.value
  })
  return { rows: [...byGroup.values()], series }
}

/** Other currencies the result has figures in: "Also in EUR, GBP". */
export const otherCurrencies = (meta, current) => (meta?.currencies || []).filter((c) => c !== current)
