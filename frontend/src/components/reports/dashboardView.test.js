import { describe, expect, it } from "vitest"
import { differsFromStored, readOverride, savedRunBody, widgetNotes, widgetPlan, writeOverride } from "./dashboardView.js"

const sp = (text = "") => new URLSearchParams(text)
const catalog = {
  datasets: [
    { key: "clients", kind: "dataset", filters: [{ key: "owner" }, { key: "tag" }] },
    { key: "invoices", kind: "dataset", filters: [{ key: "client" }, { key: "currency" }] },
    { key: "pipelineFunnel", kind: "special", filters: [] },
    { key: "projects", kind: "dataset", filters: [{ key: "owner" }] },
  ],
}
const INLINE = { dataset: "clients", measure: "count", groupBy: ["status"], range: { preset: "last7" }, compare: "previous", filters: { tier: "pro" } }

describe("readOverride", () => {
  it("is empty when the address and the dashboard set nothing", () => {
    expect(readOverride(sp(), {})).toEqual({ range: null, compare: "", filters: {}, custom: null, active: false })
  })
  it("starts from what the dashboard stores", () => {
    const dash = { range: { preset: "last30" }, filters: { owner: "u1", _bad: "x" } }
    expect(readOverride(sp(), dash)).toMatchObject({ range: { preset: "last30" }, filters: { owner: "u1" }, active: true })
  })
  it("the address wins, and range=own and off=… switch the stored ones off", () => {
    const dash = { range: { preset: "last30" }, filters: { owner: "u1", tag: "vip" } }
    expect(readOverride(sp("range=thisYear&owner=u2"), dash)).toMatchObject({ range: { preset: "thisYear" }, filters: { owner: "u2", tag: "vip" } })
    expect(readOverride(sp("range=own&off=owner"), dash)).toMatchObject({ range: null, filters: { tag: "vip" } })
  })
  it("reads a custom range only with both days, and a comparison only with a range", () => {
    expect(readOverride(sp("range=custom&from=2026-01-01&to=2026-01-31&compare=year"), {})).toMatchObject({ range: { from: "2026-01-01", to: "2026-01-31" }, compare: "year" })
    expect(readOverride(sp("range=custom&from=2026-01-01"), {}).range).toBe(null)
    expect(readOverride(sp("compare=previous"), {}).compare).toBe("")
    expect(readOverride(sp("range=bogus&owner= "), {})).toMatchObject({ range: null, filters: {} })
  })
})

describe("writeOverride", () => {
  it("writes a range and a filter, and drops them again", () => {
    const one = writeOverride(sp(), { range: "last30" }, {})
    expect(one.toString()).toBe("range=last30")
    const two = writeOverride(one, { owner: "u1", compare: "previous" }, {})
    expect(two.get("owner")).toBe("u1")
    expect(two.get("compare")).toBe("previous")
    expect(writeOverride(two, { range: "", owner: "" }, {}).toString()).toBe("")
  })
  it("does not repeat what the dashboard stores, and says when a stored setting is switched off", () => {
    const dash = { range: { preset: "last30" }, filters: { owner: "u1" } }
    expect(writeOverride(sp(), { tag: "vip" }, dash).toString()).toBe("tag=vip")
    expect(writeOverride(sp(), { range: "", owner: "" }, dash).toString()).toBe("range=own&off=owner")
    expect(writeOverride(sp("range=own&off=owner"), { range: "last30", owner: "u1" }, dash).toString()).toBe("")
  })
  it("a custom range keeps its days, and leaving custom forgets them", () => {
    const custom = writeOverride(sp(), { range: "custom", from: "2026-02-01", to: "2026-02-28" }, {})
    expect(custom.toString()).toBe("range=custom&from=2026-02-01&to=2026-02-28")
    expect(writeOverride(custom, { to: "2026-03-05" }, {}).get("to")).toBe("2026-03-05")
    expect(writeOverride(custom, { range: "last7" }, {}).toString()).toBe("range=last7")
  })
  it("choosing custom waits for both days: the bar shows the fields, the widgets keep what they had", () => {
    const pending = writeOverride(sp(), { range: "custom", from: "", to: "" }, {})
    expect(pending.toString()).toBe("range=custom")
    expect(readOverride(pending, {})).toMatchObject({ range: null, custom: { from: "", to: "" } })
    const half = writeOverride(pending, { from: "2026-02-01" }, {})
    expect(half.toString()).toBe("range=custom&from=2026-02-01")
    expect(readOverride(half, {}).range).toBe(null)
    const full = writeOverride(half, { to: "2026-02-10" }, {})
    expect(readOverride(full, {})).toMatchObject({ range: { from: "2026-02-01", to: "2026-02-10" }, custom: { from: "2026-02-01", to: "2026-02-10" } })
  })
  it("a stored custom range can have one day changed", () => {
    const dash = { range: { from: "2026-01-01", to: "2026-01-31" } }
    expect(writeOverride(sp(), { to: "2026-02-05" }, dash).toString()).toBe("range=custom&from=2026-01-01&to=2026-02-05")
  })
  it("a comparison without a range is not kept", () => {
    expect(writeOverride(sp("range=last7&compare=year"), { range: "" }, {}).toString()).toBe("")
  })
})

describe("differsFromStored", () => {
  it("compares with what is stored", () => {
    const dash = { range: { preset: "last30" }, filters: { owner: "u1" } }
    expect(differsFromStored(readOverride(sp(), dash), dash)).toBe(false)
    expect(differsFromStored(readOverride(sp("range=last7"), dash), dash)).toBe(true)
    expect(differsFromStored(readOverride(sp("off=owner"), dash), dash)).toBe(true)
  })
})

describe("widgetPlan", () => {
  const none = { range: null, compare: "", filters: {} }
  it("keeps the widget's own range, comparison and filters when the bar sets nothing", () => {
    const plan = widgetPlan(INLINE, none, catalog)
    expect(plan.query).toEqual(INLINE)
    expect(plan.ignored).toEqual([])
    expect(plan.ranged).toBe(false)
  })
  it("a range on the bar replaces the widget's range and its comparison", () => {
    const plan = widgetPlan(INLINE, { range: { preset: "last30" }, compare: "year", filters: {} }, catalog)
    expect(plan.query).toMatchObject({ range: { preset: "last30" }, compare: "year", filters: { tier: "pro" } })
    expect(plan.params).toMatchObject({ range: "last30", compare: "year" })
    const without = widgetPlan(INLINE, { range: { from: "2026-01-01", to: "2026-01-31" }, compare: "", filters: {} }, catalog)
    expect(without.query.compare).toBeUndefined()
    expect(without.params).toMatchObject({ range: "custom", from: "2026-01-01", to: "2026-01-31" })
  })
  it("a bar filter applies only to a dataset that has it, and the rest say so", () => {
    const override = { range: null, compare: "", filters: { owner: "u1", currency: "EUR" } }
    const clients = widgetPlan(INLINE, override, catalog)
    expect(clients.query.filters).toEqual({ tier: "pro", owner: "u1" })
    expect(clients.ignored).toEqual(["Currency"])
    expect(widgetNotes(clients)).toEqual(["Currency filter doesn’t apply here."])
    const invoices = widgetPlan({ dataset: "invoices", measure: "total", filters: {} }, override, catalog)
    expect(invoices.query.filters).toEqual({ currency: "EUR" })
    expect(invoices.ignored).toEqual(["Owner"])
    const special = widgetPlan({ dataset: "pipelineFunnel", measure: "value", filters: {} }, override, catalog)
    expect(special.query.filters).toEqual({})
    expect(widgetNotes(special)).toEqual(["Owner, Currency filters don’t apply here."])
  })
  it("a bar filter replaces the widget's own value for the same filter", () => {
    const plan = widgetPlan({ ...INLINE, filters: { owner: "old" } }, { range: null, compare: "", filters: { owner: "new" } }, catalog)
    expect(plan.query.filters.owner).toBe("new")
  })
  it("an as-of widget ignores the range and says so, but still takes a filter", () => {
    const asOf = { dataset: "projects", measure: "count", groupBy: ["status"], range: { preset: "today" }, view: "projects.byStatus", filters: {} }
    const plan = widgetPlan(asOf, { range: { preset: "last7" }, compare: "previous", filters: { owner: "u1" } }, catalog)
    expect(plan.query.range).toEqual({ preset: "today" })
    expect(plan.query.compare).toBeUndefined()
    expect(plan.query.view).toBe("projects.byStatus")
    expect(plan.query.filters).toEqual({ owner: "u1" })
    expect(plan.asOf).toBe(true)
    expect(widgetNotes(plan)).toEqual(["As of now"])
  })
  it("keeps the view of an inline widget, and never adds one", () => {
    expect(widgetPlan({ ...INLINE, view: "clients.lifecycle", dataset: "clients" }, none, catalog).query.view).toBe("clients.lifecycle")
    expect("view" in widgetPlan(INLINE, none, catalog).query).toBe(false)
  })
  it("without a catalog nothing is applied", () => {
    const plan = widgetPlan(INLINE, { range: null, compare: "", filters: { owner: "u1" } }, null)
    expect(plan.query.filters).toEqual({ tier: "pro" })
    expect(plan.ignored).toEqual(["Owner"])
  })
})

describe("widgets that depend on a filter of their own", () => {
  const cat = { datasets: [{ key: "projects", kind: "dataset", filters: [{ key: "owner" }, { key: "overdue" }] }, { key: "clientsNoContact", kind: "special", filters: [{ key: "owner" }] }] }
  it("keeps the filter a view is about while a bar filter is added, and the bar's own value wins only for the same key", () => {
    const overdue = { dataset: "projects", measure: "count", view: "projects.overdue", range: { preset: "last90" }, filters: { overdue: true, owner: "saved" } }
    const plan = widgetPlan(overdue, { range: { preset: "last7" }, compare: "", filters: { owner: "bar" } }, cat)
    expect(plan.query.filters).toEqual({ overdue: true, owner: "bar" })
    expect(plan.query.view).toBe("projects.overdue")
  })
  it("keeps noContactDays on a no-contact widget", () => {
    const widget = { dataset: "clientsNoContact", measure: "value", view: "clients.noContact", filters: { noContactDays: 14 } }
    const plan = widgetPlan(widget, { range: null, compare: "", filters: { owner: "u1" } }, cat)
    expect(plan.query.filters).toEqual({ noContactDays: 14, owner: "u1" })
  })
  it("a saved widget sends the same filters the card asked for, so what runs is what is shown", () => {
    const plan = widgetPlan({ dataset: "projects", measure: "count", filters: { overdue: true } }, { range: null, compare: "", filters: { owner: "u" } }, cat)
    expect(savedRunBody({ ...plan.query, zone: "UTC" }).filters).toEqual({ overdue: true, owner: "u" })
  })
})

describe("savedRunBody", () => {
  it("sends the effective range, comparison and filters", () => {
    expect(savedRunBody({ range: { preset: "last7" }, compare: "previous", filters: { owner: "u" }, zone: "UTC" })).toEqual({ range: { preset: "last7" }, compare: "previous", filters: { owner: "u" }, zone: "UTC" })
    expect(savedRunBody({ filters: undefined, zone: "UTC" })).toEqual({ compare: null, filters: {}, zone: "UTC" })
  })
})
