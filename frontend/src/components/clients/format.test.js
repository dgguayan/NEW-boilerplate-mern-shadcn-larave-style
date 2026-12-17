import { describe, expect, it } from "vitest"
import {
  canEditClient, dueState, fieldKey, filterByView, formatMoney, fromDateInput, insertMention, mentionedIds, parseTags, revenueByMonth, seesMoney,
  toDateInput, toDateTimeInput, viewPath, viewQuery,
} from "./format.js"

describe("formatMoney", () => {
  it("formats in the given currency", () => {
    expect(formatMoney(1234.5, "USD")).toBe("$1,234.50")
    expect(formatMoney(0)).toBe("$0.00")
  })
  it("shows a dash when the amount is missing", () => {
    expect(formatMoney(undefined)).toBe("—")
    expect(formatMoney(null)).toBe("—")
  })
  it("falls back for an unknown currency code", () => {
    expect(formatMoney(5, "XX")).toBe("XX 5.00")
  })
})

describe("saved views", () => {
  it("drops the page number", () => {
    expect(viewQuery("?tier=strategic&page=3&q=acme")).toBe("tier=strategic&q=acme")
  })
  it("builds the address", () => {
    expect(viewPath("tier=strategic")).toBe("/clients?tier=strategic")
    expect(viewPath("")).toBe("/clients")
  })
})

describe("permissions", () => {
  it("lets admins and the owner edit", () => {
    expect(canEditClient({ id: "1", role: "admin" }, { ownerId: "2" })).toBe(true)
    expect(canEditClient({ id: "2", role: "user" }, { ownerId: "2" })).toBe(true)
    expect(canEditClient({ id: "3", role: "manager" }, { ownerId: "2" })).toBe(false)
    expect(canEditClient({ id: "3", role: "manager" }, {})).toBe(false)
  })
  it("hides money from the user role only", () => {
    expect(seesMoney({ role: "user" })).toBe(false)
    expect(seesMoney({ role: "manager" })).toBe(true)
  })
})

describe("filterByView", () => {
  const clients = [
    { _id: "a", starred: true, status: "lead" },
    { _id: "b", pinned: true, sentiment: "at_risk" },
    { _id: "c", health: { band: "at_risk" } },
  ]
  it("filters each view", () => {
    expect(filterByView(clients, "starred").map((c) => c._id)).toEqual(["a"])
    expect(filterByView(clients, "pinned").map((c) => c._id)).toEqual(["b"])
    expect(filterByView(clients, "leads").map((c) => c._id)).toEqual(["a"])
    expect(filterByView(clients, "at-risk").map((c) => c._id)).toEqual(["b", "c"])
    expect(filterByView(clients, "")).toHaveLength(3)
  })
})

describe("parseTags", () => {
  it("trims and removes duplicates and blanks", () => {
    expect(parseTags(" a, b ,a,, ")).toEqual(["a", "b"])
    expect(parseTags("")).toEqual([])
  })
})

describe("profile helpers", () => {
  it("round-trips date inputs in local time", () => {
    expect(fromDateInput("")).toBeNull()
    expect(toDateInput(fromDateInput("2026-12-20"))).toBe("2026-12-20")
    expect(toDateTimeInput(fromDateInput("2026-12-20T09:30"))).toBe("2026-12-20T09:30")
    expect(toDateInput("nonsense")).toBe("")
  })

  it("classifies due dates", () => {
    const now = new Date(2026, 11, 18, 12)
    const at = (d) => new Date(2026, 11, d, 8).toISOString()
    expect(dueState({ dueAt: at(17) }, now)).toBe("overdue")
    expect(dueState({ dueAt: at(18) }, now)).toBe("today")
    expect(dueState({ dueAt: at(19) }, now)).toBe("upcoming")
    expect(dueState({ dueAt: at(17), doneAt: at(17) }, now)).toBe("none")
    expect(dueState({}, now)).toBe("none")
  })

  it("sums payments by month and fills empty months", () => {
    const invoices = [
      { payments: [{ amount: 100.1, paidAt: "2026-12-02T10:00:00Z" }, { amount: 50, paidAt: "2026-12-20T10:00:00Z" }] },
      { payments: [{ amount: 75, paidAt: "2026-10-05T10:00:00Z" }, { amount: 5, paidAt: "2019-01-01T00:00:00Z" }] },
    ]
    const rows = revenueByMonth(invoices, new Date("2026-12-18T00:00:00Z"), 4)
    expect(rows.map((r) => r.month)).toEqual(["2026-09", "2026-10", "2026-11", "2026-12"])
    expect(rows.map((r) => r.revenue)).toEqual([0, 75, 0, 150.1])
    expect(revenueByMonth(null, new Date("2026-12-18T00:00:00Z"), 2).every((r) => r.revenue === 0)).toBe(true)
  })

  it("inserts and tracks mentions", () => {
    expect(insertMention("", "Ada Lee")).toBe("@Ada Lee ")
    expect(insertMention("Call went well", "Ada Lee")).toBe("Call went well @Ada Lee ")
    const picked = [{ id: "1", name: "Ada Lee" }, { id: "2", name: "Bo" }]
    expect(mentionedIds("Thanks @Ada Lee !", picked)).toEqual(["1"])
    expect(mentionedIds("nobody", picked)).toEqual([])
  })

  it("makes custom field keys the server accepts", () => {
    expect(fieldKey("Contract renewal")).toBe("contract_renewal")
    expect(fieldKey("  2nd office! ")).toBe("nd_office")
    expect(fieldKey("***")).toBe("")
    expect(fieldKey("a".repeat(60))).toHaveLength(40)
  })
})
