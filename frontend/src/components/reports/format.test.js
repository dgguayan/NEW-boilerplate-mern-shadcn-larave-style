import { describe, expect, it } from "vitest"

import { changeTone, formatChange, formatValue, tableOf } from "./format.js"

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
