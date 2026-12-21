import { describe, expect, it } from "vitest"
import { amountText, barWidth, canCreateGoals, canPreview, changeGoal, emptyGoal, goalBlock, goalBody, goalGroups, goalToDraft, isMoneyGoal, periodLabel, showGoalsRow, sparkRows, statusDetail, STATUS, todayQuery, zoneNote } from "./goalView.js"

const catalog = {
  datasets: [
    { key: "clients", label: "Clients", module: "clients", kind: "dataset", dateFields: ["createdAt"], defaultDateField: "createdAt", measures: [{ key: "count", label: "Clients", format: "number", money: false }], filters: [{ key: "tier" }] },
    { key: "invoices", label: "Invoices", module: "clients", kind: "dataset", dateFields: ["issuedAt", "paidAt"], defaultDateField: "paidAt", measures: [{ key: "collected", label: "Collected", format: "money", money: true }, { key: "count", label: "Invoices", format: "number", money: false }], filters: [{ key: "currency", moneyOnly: true }] },
    { key: "pipelineFunnel", label: "Pipeline by stage", module: "clients", kind: "special", dateFields: [], filters: [] },
  ],
}

describe("who sees the goals row", () => {
  it("managers and admins can create; others only see goals that exist", () => {
    expect(["user", "manager", "admin", "superadmin"].map(canCreateGoals)).toEqual([false, true, true, true])
    expect(showGoalsRow([], "user")).toBe(false)
    expect(showGoalsRow([], "manager")).toBe(true)
    expect(showGoalsRow([{}], "user")).toBe(true)
    expect(showGoalsRow(null, "user")).toBe(true)
  })
})

describe("periodLabel and zoneNote", () => {
  it("names the period in the goal's own zone", () => {
    expect(periodLabel("month", "2026-05-01T00:00:00.000Z", "UTC")).toBe("May 2026")
    expect(periodLabel("quarter", "2026-04-01T00:00:00.000Z", "UTC")).toBe("Q2 2026")
    expect(periodLabel("year", "2025-12-31T16:00:00.000Z", "Asia/Manila")).toBe("2026")
    // 22:00 UTC on 30 April is already 1 May in Manila.
    expect(periodLabel("month", "2026-04-30T16:00:00.000Z", "Asia/Manila")).toBe("May 2026")
    expect(periodLabel("month", "nonsense", "UTC")).toBe("")
  })
  it("mentions a zone only when it differs from the viewer's", () => {
    expect(zoneNote("UTC", "UTC")).toBe("")
    expect(zoneNote("Asia/Manila", "America/New_York")).toBe("Measured in Asia/Manila")
  })
})

describe("card text", () => {
  const current = { value: 8200, pct: 82, status: "onTrack", elapsed: 0.6, format: "money", currency: "USD" }
  it("shows value and target with the currency", () => {
    expect(amountText(current, 10000)).toBe("$8,200.00 of $10,000.00")
    expect(amountText({ value: 4, format: "number" }, 10)).toBe("4 of 10")
  })
  it("says why in words, and a reached goal says only how far it went", () => {
    expect(statusDetail(current, "month")).toBe("82% of the target, 60% of the month gone.")
    expect(statusDetail({ ...current, status: "reached", pct: 112.4 }, "month")).toBe("112% of the target.")
  })
  it("every status has words, not only a colour", () => {
    expect(Object.values(STATUS).map((s) => s.label)).toEqual(["Reached", "On track", "Behind"])
  })
  it("holds the bar between 0 and 100", () => {
    expect([barWidth(-5), barWidth(40.5), barWidth(250), barWidth(undefined)]).toEqual([0, 40.5, 100, 0])
  })
  it("the sparkline is one point per past period, oldest first", () => {
    const rows = sparkRows([{ periodStart: "2026-03-01T00:00:00.000Z", value: 3, target: 10 }, { periodStart: "2026-04-01T00:00:00.000Z", value: 6, target: 10 }], "month", "UTC")
    expect(rows).toEqual([{ index: 0, value: 3, target: 10, label: "March 2026" }, { index: 1, value: 6, target: 10, label: "April 2026" }])
    expect(sparkRows(undefined, "month", "UTC")).toEqual([])
  })
})

describe("the form", () => {
  it("offers only datasets that give one number", () => {
    const groups = goalGroups(catalog)
    expect(groups.flatMap((g) => g.items.map((i) => i.key))).toEqual(["clients", "invoices"])
  })
  it("changing the dataset starts over with its own date field", () => {
    const draft = changeGoal(catalog, { ...emptyGoal(), dataset: "clients", measure: "count", filters: { tier: "key" } }, { dataset: "invoices" })
    expect(draft).toMatchObject({ dataset: "invoices", measure: "", dateField: "paidAt", filters: {} })
  })
  it("a money goal needs a currency; a count does not carry one", () => {
    let draft = changeGoal(catalog, { ...emptyGoal(), name: "Cash", target: "10000" }, { dataset: "invoices" })
    draft = changeGoal(catalog, draft, { measure: "collected" })
    expect(isMoneyGoal(catalog, draft)).toBe(true)
    expect(goalBlock(catalog, draft)).toBe("Choose one currency for a money goal.")
    expect(canPreview(catalog, draft)).toBe(false)
    draft = changeGoal(catalog, draft, { filters: { currency: "USD" } })
    expect(goalBlock(catalog, draft)).toBe("")
    expect(canPreview(catalog, draft)).toBe(true)
    const count = changeGoal(catalog, draft, { measure: "count" })
    expect(count.filters).toEqual({})
    expect(goalBlock(catalog, count)).toBe("")
  })
  it("says what is missing, one thing at a time", () => {
    const base = { ...emptyGoal() }
    expect(goalBlock(catalog, base)).toBe("Give the goal a name.")
    expect(goalBlock(catalog, { ...base, name: "x" })).toBe("Pick what to measure.")
    expect(goalBlock(catalog, { ...base, name: "x", dataset: "clients", measure: "count" })).toBe("Set a target above zero.")
    expect(goalBlock(catalog, { ...base, name: "x", dataset: "clients", measure: "count", target: "0" })).toBe("Set a target above zero.")
    expect(goalBlock(catalog, { ...base, name: "x", dataset: "clients", measure: "count", target: "5", visibility: "team" })).toBe("Pick a team to share with.")
  })
  it("builds the request body and reads a stored goal back", () => {
    const draft = { ...emptyGoal(), name: " New clients ", dataset: "clients", measure: "count", dateField: "createdAt", filters: { tier: "key", owner: "" }, target: "25", period: "quarter", timeZone: "", visibility: "team", teamId: "t1" }
    const body = goalBody(draft)
    expect(body).toEqual({ name: "New clients", config: { dataset: "clients", measure: "count", dateField: "createdAt", filters: { tier: "key" } }, target: 25, period: "quarter", timeZone: "UTC", visibility: "team", teamId: "t1" })
    expect(goalBody({ ...draft, visibility: "private" }).teamId).toBe(null)
    expect(goalToDraft({ ...body, timeZone: "Asia/Manila", teamId: "t1" })).toMatchObject({ name: "New clients", target: "25", timeZone: "Asia/Manila", filters: { tier: "key" } })
  })
  it("today's value is asked for the period so far in the goal's zone", () => {
    const query = todayQuery({ ...emptyGoal(), dataset: "invoices", measure: "collected", dateField: "paidAt", filters: { currency: "EUR" }, period: "year", timeZone: "Asia/Manila" })
    expect(query).toEqual({ dataset: "invoices", measure: "collected", dateField: "paidAt", filters: { currency: "EUR" }, range: { preset: "thisYear" }, zone: "Asia/Manila" })
  })
})
