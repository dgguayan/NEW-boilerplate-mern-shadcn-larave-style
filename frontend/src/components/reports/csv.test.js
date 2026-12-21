import { describe, expect, it } from "vitest"

import { toCsv } from "./csv.js"

const columns = [{ key: "label", header: "Name" }, { key: "value", header: "Total" }]

describe("toCsv", () => {
  it("starts with the title, range and filters, then the header", () => {
    const lines = toCsv([{ label: "A", value: 1 }], columns, { title: "Revenue", rangeLabel: "Last 90 days", filtersLabel: "None" }).split("\n")
    expect(lines.slice(0, 3)).toEqual(['"Revenue"', '"Range","Last 90 days"', '"Filters","None"'])
    expect(lines[4]).toBe('"Name","Total"')
    expect(lines[5]).toBe('"A","1"')
  })
  it("names the currency of money, which is written as plain numbers", () => {
    const lines = toCsv([], columns, { title: "Revenue", rangeLabel: "All time", filtersLabel: "None", currency: "EUR" }).split("\n")
    expect(lines[3]).toBe('"Currency","EUR"')
    expect(toCsv([], columns, { title: "Clients", currency: null })).not.toContain("Currency")
  })
  it("escapes commas, quotes and newlines", () => {
    const csv = toCsv([{ label: "a,b", value: 'say "hi"\nthere' }], columns, { title: "T" })
    expect(csv).toContain('"a,b"')
    expect(csv).toContain('"say ""hi""\nthere"')
  })
  it("keeps a spreadsheet from running a formula", () => {
    expect(toCsv([{ label: "=SUM(1)", value: "@x" }], columns, { title: "T" })).toContain(`"'=SUM(1)","'@x"`)
  })
})
