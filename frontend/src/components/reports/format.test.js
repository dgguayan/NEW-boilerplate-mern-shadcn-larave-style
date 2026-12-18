import { describe, expect, it } from "vitest"

import { changeTone, formatChange, formatValue, pivot, tableOf } from "./format.js"

describe("formatChange", () => {
  it("shows a dash when there is nothing to compare with", () => {
    expect(formatChange(0, 0)).toBe("—")
    expect(formatChange(5, 0)).toBe("—")
    expect(formatChange(5, null)).toBe("—")
    expect(formatChange(5, undefined)).toBe("—")
  })
  it("signs the change and trims trailing zeros", () => {
    expect(formatChange(110, 100)).toBe("+10%")
    expect(formatChange(1125, 1000)).toBe("+12.5%")
    expect(formatChange(97, 100)).toBe("−3%")
    expect(formatChange(100, 100)).toBe("0%")
  })
})

describe("changeTone", () => {
  it("is good when up, unless lower is better", () => {
    expect(changeTone(5)).toBe("good")
    expect(changeTone(-5)).toBe("bad")
    expect(changeTone(5, "down")).toBe("bad")
    expect(changeTone(-5, "down")).toBe("good")
  })
  it("is neutral without a change", () => {
    expect(changeTone(0)).toBe("neutral")
    expect(changeTone(null)).toBe("neutral")
  })
})

describe("formatValue", () => {
  it("formats each kind", () => {
    expect(formatValue(1234, "number")).toBe("1,234")
    expect(formatValue(12500, "number")).toBe("12.5K")
    expect(formatValue(1234.5, "money", "USD")).toBe("$1,234.50")
    expect(formatValue(12.5, "percent")).toBe("12.5%")
    expect(formatValue(1, "duration")).toBe("1 day")
    expect(formatValue(3.5, "duration")).toBe("3.5 days")
    expect(formatValue(2048, "bytes")).toBe("2 KB")
  })
  it("never prints NaN", () => {
    expect(formatValue(null, "number")).toBe("—")
    expect(formatValue(undefined, "money", "USD")).toBe("—")
    expect(formatValue(Number.NaN, "percent")).toBe("—")
    expect(formatValue(0, "money", null)).toBe("$0.00")
  })
})

describe("tableOf", () => {
  it("keeps one row per group, the selected currency only, and an empty result stays empty", () => {
    const result = {
      meta: { measure: "amount", format: "money", dims: ["status"], currencies: ["USD", "EUR"] },
      rows: [
        { keys: { status: { value: "paid", label: "Paid" } }, value: 10, currency: "USD", drill: "/a" },
        { keys: { status: { value: "paid", label: "Paid" } }, value: 7, currency: "EUR", drill: "/a" },
      ],
    }
    expect(tableOf(result, { currency: "EUR" }).rows).toMatchObject([{ key: "paid", label: "Paid", value: 7, drill: "/a", change: null, previous: null }])
    expect(tableOf({ rows: [], meta: {} }).rows).toEqual([])
    expect(tableOf(null).rows).toEqual([])
  })
})

describe("time series labels", () => {
  const date = (value, label) => ({ date: { value, label } })
  it("labels an engine time series from the row's own date key", () => {
    const result = { meta: { dims: [], interval: "week" }, rows: [{ keys: date("2026-03-02", "Mar 2"), value: 3 }, { keys: date("2026-03-09", "Mar 9"), value: 4 }] }
    expect(tableOf(result).rows.map((r) => [r.key, r.label])).toEqual([["2026-03-02", "Mar 2"], ["2026-03-09", "Mar 9"]])
    expect(pivot(result).series).toEqual([])
  })
  it("labels a revenueSummary row, which lists no dims", () => {
    const result = { meta: { currency: "USD", currencies: ["USD"], interval: "month" }, rows: [{ keys: date("2026-03-01", "Mar 2026"), invoiced: 10, collected: 5, value: 10 }] }
    expect(tableOf(result).rows[0]).toMatchObject({ key: "2026-03-01", label: "Mar 2026", invoiced: 10, collected: 5 })
  })
  it("splits a grouped time series into one column per group, even when a name contains the separator", () => {
    const keys = (d, s, name) => ({ date: { value: d, label: d }, status: { value: s, label: name } })
    const result = {
      meta: { dims: ["status"], interval: "month" },
      rows: [
        { keys: keys("2026-01-01", "a", "Open · new"), value: 1 },
        { keys: keys("2026-01-01", "b", "Done"), value: 2 },
        { keys: keys("2026-02-01", "a", "Open · new"), value: 3 },
      ],
    }
    const out = pivot(result)
    expect(out.series).toEqual(["Open · new", "Done"])
    expect(out.rows).toHaveLength(2)
    expect(out.rows[0]).toMatchObject({ label: "2026-01-01", "Open · new": 1, Done: 2, value: 3 })
  })
})
