import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { exportLabels, filtersForTab, ignoredNote, kpiCurrencyNote, printLine, splitFilters, TAB_REPORTS, usedBy } from "./applied.js"
import { VIEWS } from "./views.jsx"

const f = (...keys) => keys.map((key) => ({ key }))
const catalog = {
  seesMoney: true,
  datasets: [
    { key: "calendar", kind: "special", filters: [] },
    { key: "clients", kind: "dataset", measures: [{ key: "count" }], filters: f("status", "owner", "team", "tag") },
    { key: "clientLifecycle", kind: "special", filters: f("owner", "team", "tier") },
    { key: "clientHealth", kind: "special", filters: f("owner", "team", "noContactDays") },
    { key: "deals", kind: "dataset", measures: [{ key: "count" }, { key: "value", money: true }], filters: [...f("owner", "client"), { key: "currency", moneyOnly: true }] },
    { key: "pipelineFunnel", kind: "special", money: true, filters: f("owner", "client", "currency") },
    { key: "projects", kind: "dataset", measures: [{ key: "count" }], filters: f("owner", "client") },
    { key: "projectBudget", kind: "special", money: true, filters: f("client", "currency") },
  ],
}

describe("the bar offers only what something on the tab uses", () => {
  it("takes it from the catalog", () => {
    expect(filtersForTab("calendar", catalog)).toEqual([])
    expect(filtersForTab("clients", catalog)).toEqual(["owner", "team", "tag"])
    expect(filtersForTab("projects", catalog)).toEqual(["owner", "client", "currency"])
    expect(filtersForTab("overview", catalog)).toEqual(["currency"])
    expect(filtersForTab("overview", { datasets: [] })).toEqual([])
  })
  it("the list of reports per tab is what the tab files draw", () => {
    for (const [tab, reports] of Object.entries(TAB_REPORTS)) {
      const source = fs.readFileSync(path.join(__dirname, "tabs", `${tab[0].toUpperCase()}${tab.slice(1)}Tab.jsx`), "utf8")
      const drawn = [...source.matchAll(/(?:dataset: |special=|report: )"(\w+)"/g)].map((m) => m[1])
      const views = [...source.matchAll(/view="([\w.]+)"/g)].map((m) => VIEWS[m[1]].dataset)
      expect([...new Set([...drawn, ...views])].sort(), tab).toEqual([...reports].sort())
    }
  })
})

describe("what one card uses", () => {
  it("a tag does nothing on lifecycle and health, and the card says so", () => {
    const filters = { owner: "u1", tag: "vip" }
    expect(splitFilters({ dataset: "clients", measure: "count" }, filters, catalog)).toEqual({ applied: filters, ignored: [] })
    for (const dataset of ["clientLifecycle", "clientHealth"]) {
      expect(splitFilters({ dataset, measure: "value" }, filters, catalog)).toEqual({ applied: { owner: "u1" }, ignored: ["tag"] })
    }
    expect(ignoredNote(["tag"])).toBe("Tag filter doesn’t apply here.")
    expect(ignoredNote(["owner", "tag"])).toBe("Owner, Tag filters don’t apply here.")
    expect(ignoredNote([])).toBe("")
  })
  it("a currency narrows money and every special report that lists it, not a plain count", () => {
    expect(usedBy({ dataset: "deals", measure: "value" }, catalog)).toContain("currency")
    expect(usedBy({ dataset: "deals", measure: "count" }, catalog)).not.toContain("currency")
    expect(usedBy({ dataset: "pipelineFunnel", measure: "value" }, catalog)).toContain("currency")
    expect(usedBy({ dataset: "pipelineFunnel", measure: "value", view: "pipeline.funnel" }, catalog)).toContain("currency")
    expect(usedBy({ dataset: "pipelineFunnel", measure: "value", view: "pipeline.lostReasons" }, catalog)).toContain("currency")
  })
})

describe("the key figures of the Overview", () => {
  const kpis = [{ label: "Collected", format: "money", currency: "EUR" }, { label: "Win rate", format: "percent", currency: "EUR" }, { label: "New clients", format: "number" }]
  it("say which of them a chosen currency leaves alone", () => {
    expect(kpiCurrencyNote(kpis, "EUR")).toBe("Currency filter doesn’t apply to New clients.")
    expect(kpiCurrencyNote([...kpis, { label: "Events held", format: "number" }], "EUR")).toBe("Currency filter doesn’t apply to New clients or Events held.")
    expect(kpiCurrencyNote([...kpis, { label: "A", format: "number" }, { label: "B", format: "number" }], "EUR")).toBe("Currency filter doesn’t apply to New clients, A or B.")
    expect(kpiCurrencyNote(kpis, "")).toBe("")
    expect(kpiCurrencyNote(kpis.slice(0, 2), "EUR")).toBe("")
  })
})

describe("what a download and a print say", () => {
  const names = { owner: new Map([["u1", "Ann Lee"]]) }
  const params = { range: "last30", owner: "u1", tag: "vip", currency: "", compare: "previous", names }
  it("leaves out a filter the card ignores", () => {
    expect(exportLabels({ dataset: "clientLifecycle" }, params, ["tag"])).toEqual({ rangeLabel: "Last 30 days", filtersLabel: "Owner: Ann Lee" })
    expect(exportLabels({ dataset: "clients" }, params).filtersLabel).toBe("Owner: Ann Lee; Tag: vip")
  })
  it("names no range a list doesn’t follow", () => {
    expect(exportLabels({ dataset: "revenueSummary", view: "revenue.topLifetime" }, params).rangeLabel).toBe("All time")
    expect(exportLabels({ dataset: "revenueSummary", view: "revenue.topClients" }, params).rangeLabel).toBe("Last 30 days")
    expect(exportLabels({ dataset: "projects", view: "projects.byStatus" }, params).rangeLabel).toBe("As of now")
    expect(exportLabels({ dataset: "invoiceAgeing" }, params).rangeLabel).toBe("As of now")
  })
  it("a printed page starts with its range, currency and the filters it uses", () => {
    expect(printLine({ ...params, used: ["owner", "currency"] }, { seesMoney: true })).toBe("Range: Last 30 days · Compared with: previous period · Currency: all (each card shows its own) · Filters: Owner: Ann Lee")
    expect(printLine({ ...params, currency: "EUR", owner: "", tag: "" }, { seesMoney: true, range: "each widget’s own" })).toBe("Range: each widget’s own · Compared with: previous period · Currency: EUR · Filters: None")
    expect(printLine({ ...params, used: ["owner"] }, { seesMoney: true })).not.toContain("Currency")
    expect(printLine(params, { seesMoney: false })).not.toContain("Currency")
  })
})
