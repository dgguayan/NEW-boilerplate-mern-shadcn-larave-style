import { describe, expect, it } from "vitest"
import { canEditClient, filterByView, formatMoney, parseTags, seesMoney, viewPath, viewQuery } from "./format.js"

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
