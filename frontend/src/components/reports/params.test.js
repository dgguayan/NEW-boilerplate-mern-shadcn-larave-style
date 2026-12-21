import { describe, expect, it } from "vitest"

import { cardBody, filtersLabel, readReportParams, resetParams, tabNotice, tabStep, toOverviewParams, toQuery, writeReportParams } from "./params.js"

describe("readReportParams", () => {
  it("falls back to the defaults", () => {
    expect(readReportParams(new URLSearchParams("tab=bogus&range=nope&compare=x"))).toMatchObject({ tab: "overview", range: "last90", compare: "" })
    expect(readReportParams(new URLSearchParams(""))).toMatchObject({ tab: "overview", range: "last90", owner: "", currency: "" })
  })
  it("reads what is set", () => {
    const params = readReportParams(new URLSearchParams("tab=revenue&range=custom&from=2026-01-01&to=2026-01-31&compare=year&owner=u1&currency=EUR"))
    expect(params).toMatchObject({ tab: "revenue", range: "custom", from: "2026-01-01", to: "2026-01-31", compare: "year", owner: "u1", currency: "EUR" })
  })
})

describe("tabNotice", () => {
  it("says when the address asks for a tab this role can’t see, and nothing otherwise", () => {
    const tabs = ["overview", "clients", "saved", "dashboards"]
    expect(tabNotice(new URLSearchParams("tab=revenue"), tabs)).toBe("You don’t have access to the Revenue reports, so this is the Overview.")
    for (const query of ["tab=clients", "tab=bogus", ""]) expect(tabNotice(new URLSearchParams(query), tabs)).toBe("")
  })
})

describe("tabStep", () => {
  it("counts one click that is reported twice as one step, and lets people come back to a tab", () => {
    const shown = { current: "overview" }
    expect([tabStep(shown, "revenue"), tabStep(shown, "revenue")]).toEqual([true, false])
    expect([tabStep(shown, "overview"), tabStep(shown, "revenue")]).toEqual([true, true])
  })
})

describe("writeReportParams", () => {
  it("drops defaults and empty values", () => {
    const next = writeReportParams(new URLSearchParams("tab=revenue&owner=u1"), { range: "last90", owner: "", tab: "overview" })
    expect(next.toString()).toBe("")
  })
  it("keeps the rest and clears a custom pair when the preset changes", () => {
    const start = new URLSearchParams("range=custom&from=2026-01-01&to=2026-01-31&tag=vip")
    expect(writeReportParams(start, { range: "last30" }).toString()).toBe("range=last30&tag=vip")
  })
})

describe("toQuery", () => {
  it("sends a custom range as a pair", () => {
    const query = toQuery(readReportParams(new URLSearchParams("range=custom&from=2026-01-01&to=2026-01-31")), "UTC")
    expect(query.range).toEqual({ from: "2026-01-01", to: "2026-01-31" })
    expect(query.zone).toBe("UTC")
  })
  it("sends a preset, the comparison and only the filters that are set", () => {
    const query = toQuery(readReportParams(new URLSearchParams("range=last30&compare=previous&owner=u1&tag=vip")), "Asia/Manila")
    expect(query).toEqual({ range: { preset: "last30" }, compare: "previous", filters: { owner: "u1", tag: "vip" }, zone: "Asia/Manila" })
  })
  it("treats a custom range with missing dates as the default", () => {
    expect(toQuery(readReportParams(new URLSearchParams("range=custom")), "UTC").range).toEqual({ preset: "last90" })
  })
})

describe("toOverviewParams", () => {
  it("flattens the range for the overview endpoint", () => {
    expect(toOverviewParams(readReportParams(new URLSearchParams("range=custom&from=2026-01-01&to=2026-01-31&currency=EUR")), "UTC"))
      .toEqual({ from: "2026-01-01", to: "2026-01-31", currency: "EUR", zone: "UTC" })
    expect(toOverviewParams(readReportParams(new URLSearchParams("compare=year")), "UTC")).toEqual({ range: "last90", compare: "year", zone: "UTC" })
  })
})

describe("filters by tab", () => {
  it("leaves out a filter the tab does not use", () => {
    const params = readReportParams(new URLSearchParams("owner=u1&client=c1&tag=vip"))
    expect(toQuery(params, "UTC", ["client", "currency"]).filters).toEqual({ client: "c1" })
    expect(toQuery(params, "UTC", []).filters).toEqual({})
    expect(toQuery(params, "UTC").filters).toEqual({ owner: "u1", client: "c1", tag: "vip" })
  })
})

describe("cardBody", () => {
  const base = toQuery(readReportParams(new URLSearchParams("range=lastYear&compare=previous")), "UTC")
  it("uses the page's range and comparison", () => {
    expect(cardBody({ query: { dataset: "x", measure: "count" }, base })).toMatchObject({ range: { preset: "lastYear" }, compare: "previous" })
  })
  it("lets a card keep its own range and drops the comparison", () => {
    const body = cardBody({ query: { dataset: "x", measure: "count", range: { preset: "today" } }, base })
    expect(body.range).toEqual({ preset: "today" })
    expect(body).not.toHaveProperty("compare")
  })
})

describe("the open saved report", () => {
  const id = "64b7f0c2a1b2c3d4e5f60718"
  it("is read only when it looks like an id", () => {
    expect(readReportParams(new URLSearchParams(`tab=saved&report=${id}`)).report).toBe(id)
    expect(readReportParams(new URLSearchParams("tab=saved&report=nope")).report).toBe("")
  })
  it("survives a change of range and a reset, and goes when the tab changes", () => {
    const start = new URLSearchParams(`tab=saved&report=${id}`)
    expect(writeReportParams(start, { range: "last30" }).toString()).toBe(`tab=saved&report=${id}&range=last30`)
    expect(resetParams(new URLSearchParams(`tab=saved&report=${id}&range=last30&owner=u1`)).toString()).toBe(`tab=saved&report=${id}`)
    expect(writeReportParams(start, { tab: "revenue" }).toString()).toBe("tab=revenue")
  })
  it("lets the saved tab use every filter", () => {
    expect(toQuery(readReportParams(new URLSearchParams("tab=saved&owner=u1&currency=eur")), "UTC").filters).toEqual({ owner: "u1", currency: "EUR" })
  })
})

describe("filtersLabel", () => {
  const names = { owner: new Map([["u1", "Maria Santos"]]), client: new Map(), team: new Map() }
  it("uses labels and names, never keys or ids", () => {
    expect(filtersLabel({ used: ["owner", "client", "currency"], owner: "u1", client: "c9", currency: "USD", names })).toBe("Owner: Maria Santos; Client: Unknown client; Currency: USD")
  })
  it("lists only what the tab applies", () => {
    expect(filtersLabel({ used: ["team"], owner: "u1", team: "t1", tag: "vip", names })).toBe("Team: Unknown team")
    expect(filtersLabel({ used: [], owner: "u1", names })).toBe("None")
  })
  it("adds a saved report's other filters, already worded", () => {
    expect(filtersLabel({ owner: "", tag: "none", extraText: ["Stage: Open"], names })).toBe("Tag: none; Stage: Open")
  })
})
