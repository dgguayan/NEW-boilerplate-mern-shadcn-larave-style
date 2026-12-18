// A report table as CSV text: what it is, the range and filters it covers, then the rows.
import { csvCell } from "@/lib/csv.js"

/**
 * `columns` is `[{ key, header, value? }]`; `value(row)` overrides `row[key]`. Cells go through the shared
 * `csvCell`, which quotes them and puts an apostrophe in front of anything a spreadsheet would run as a formula.
 */
export function toCsv(rows, columns, { title, rangeLabel, filtersLabel, currency } = {}) {
  const lines = []
  if (title) lines.push([title])
  if (rangeLabel) lines.push(["Range", rangeLabel])
  if (filtersLabel) lines.push(["Filters", filtersLabel])
  // Money is written as plain numbers, so the file says which currency they are in.
  if (currency) lines.push(["Currency", currency])
  if (lines.length) lines.push([])
  lines.push(columns.map((c) => c.header))
  for (const row of rows) lines.push(columns.map((c) => (c.value ? c.value(row) : row[c.key])))
  return lines.map((cells) => cells.map(csvCell).join(",")).join("\n")
}
