import { describe, expect, it } from "vitest"

import { configToDraft } from "./builder.js"
import { differsFromStored, readOverride, widgetPlan } from "./dashboardView.js"
import { calendarDay } from "./days.js"
import { rangeLabel } from "./params.js"
import { effectiveParams, runBodyOf } from "./savedView.js"

// Before the fix a range was stored as instants at midnight UTC. They name a day, not a moment: in New York they must not become the day before.
const LONG = { from: "2026-11-04T00:00:00.000Z", to: "2026-11-06T00:00:00.000Z" }
const DAYS = { from: "2026-11-04", to: "2026-11-06" }
const explicit = { range: false, compare: false, filters: [], off: [], any: false }
const params = { tab: "saved", range: "last90", from: "", to: "", compare: "", owner: "", team: "", client: "", tag: "", currency: "" }
const catalog = { datasets: [{ key: "clients", kind: "dataset", dateFields: ["createdAt"], dimensions: [], measures: [{ key: "count" }], filters: [] }] }

describe("a range stored in the long form is the days people chose", () => {
  it("calendarDay keeps the ten characters of a day and refuses anything else", () => {
    expect(calendarDay("2026-11-04")).toBe("2026-11-04")
    expect(calendarDay(LONG.from)).toBe("2026-11-04")
    expect([calendarDay("2026-13-04"), calendarDay("soon"), calendarDay(null), calendarDay("")]).toEqual(["", "", "", ""])
  })
  it("on an open saved report: the bar, its label and the run", () => {
    const config = { dataset: "clients", measure: "count", range: LONG }
    expect(effectiveParams(config, params, explicit)).toMatchObject({ range: "custom", ...DAYS })
    expect(rangeLabel(effectiveParams(config, params, explicit))).toBe("2026-11-04 to 2026-11-06")
    expect(runBodyOf(config, params, explicit).range).toEqual(DAYS)
  })
  it("on a dashboard: its own range is used, not dropped, and is not shown as changed", () => {
    const dashboard = { range: LONG, filters: {} }
    const override = readOverride(new URLSearchParams(), dashboard)
    expect(override.range).toEqual(DAYS)
    expect(differsFromStored(override, dashboard)).toBe(false)
  })
  it("on a widget that keeps its own range", () => {
    const plan = widgetPlan({ dataset: "clients", measure: "count", range: LONG }, { range: null, compare: "", filters: {} }, catalog)
    expect(plan.query.range).toEqual(DAYS)
    expect(plan.params).toMatchObject({ range: "custom", ...DAYS })
  })
  it("in the builder", () => {
    expect(configToDraft(catalog, { dataset: "clients", measure: "count", range: LONG }, "bar").range).toEqual(DAYS)
  })
})
