import { describe, expect, it } from "vitest"

import { changeTone, formatChange, formatValue, linkOf, pivot, tableOf } from "./format.js"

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
    expect(out.series.map((s) => s.label)).toEqual(["Open · new", "Done"])
    expect(out.rows).toHaveLength(2)
    expect(out.rows[0]).toMatchObject({ label: "2026-01-01", [out.series[0].key]: 1, [out.series[1].key]: 2, value: 3 })
  })
})

describe("groups are told apart by their value, not their name", () => {
  const keys = (d, value, label) => ({ date: { value: d, label: d }, owner: { value, label } })
  const split = (list) => pivot({ meta: { dims: ["owner"], interval: "month" }, rows: list.map(([d, v, l, n]) => ({ keys: keys(d, v, l), value: n })) })
  it("keeps two people with one name in two series with two labels", () => {
    const { rows, series } = split([["Jan", "u1", "Ann Lee", 3], ["Jan", "u2", "Ann Lee", 5], ["Feb", "u2", "Ann Lee", 7]])
    expect(series.map((s) => s.label)).toEqual(["Ann Lee", "Ann Lee (2)"])
    expect(new Set(series.map((s) => s.key)).size).toBe(2)
    expect(series.map((s) => rows[0][s.key])).toEqual([3, 5])
    expect(series.map((s) => rows[1][s.key])).toEqual([undefined, 7])
    expect(rows.map((r) => r.value)).toEqual([8, 7])
  })
  it("a tag called value, label or drill does not touch the row's own fields", () => {
    for (const tag of ["value", "label", "drill", "key"]) {
      const { rows, series } = split([["Jan", tag, tag, 3], ["Jan", "other", "other", 4]])
      expect(rows[0]).toMatchObject({ key: "Jan", label: "Jan", value: 7, drill: null })
      expect(rows[0][series[0].key]).toBe(3)
    }
  })
  it("a name that already ends in (2) is left to its owner", () => {
    expect(split([["Jan", "a", "Ann", 1], ["Jan", "b", "Ann (2)", 2], ["Jan", "c", "Ann", 3]]).series.map((s) => s.label)).toEqual(["Ann", "Ann (2)", "Ann (3)"])
  })
  it("rows with one name are told apart too, with or without a split", () => {
    const one = (value, label, n) => ({ keys: { owner: { value, label } }, value: n })
    expect(pivot({ meta: { dims: ["owner"] }, rows: [one("u1", "Ann", 1), one("u2", "Ann", 2)] }).rows.map((r) => r.label)).toEqual(["Ann", "Ann (2)"])
    const two = (value, label, s, n) => ({ keys: { owner: { value, label }, status: { value: s, label: s } }, value: n })
    const out = pivot({ meta: { dims: ["owner", "status"] }, rows: [two("u1", "Ann", "open", 1), two("u2", "Ann", "open", 2)] })
    expect(out.rows.map((r) => [r.label, r.value])).toEqual([["Ann", 1], ["Ann (2)", 2]])
  })
  it("a group's value can't break out of a style name", () => {
    expect(split([["Jan", "</style><b>", "x", 1]]).series[0].key).not.toMatch(/[<>;{}]/)
  })
})

describe("links of a split chart", () => {
  const keys = (d, s) => ({ date: { value: d, label: d }, status: { value: s, label: s } })
  const rows = [
    { keys: keys("Jan", "won"), value: 7, drill: "/d?stage=won&m=1", rowDrill: "/d?m=1" },
    { keys: keys("Jan", "lost"), value: 2, drill: "/d?stage=lost&m=1", rowDrill: "/d?m=1" },
  ]
  it("keeps one link per series, and the row's own leaves the split out", () => {
    const out = pivot({ meta: { dims: ["status"], interval: "month" }, rows })
    expect(out.rows[0].drill).toBe("/d?m=1")
    expect(out.series.map((s) => linkOf(out.rows[0], s))).toEqual(["/d?stage=won&m=1", "/d?stage=lost&m=1"])
  })
  it("a plain row has one link, the earlier period none", () => {
    expect(linkOf({ drill: "/x" }, { key: "value" })).toBe("/x")
    expect(linkOf({ drill: "/x" }, { key: "previous" })).toBeNull()
    expect(linkOf({ drill: "/x", drills: { new: "/n" } }, { key: "net" })).toBeNull()
  })
  it("a row that counts different records in different fields links the field that is shown", () => {
    const result = { meta: {}, rows: [{ stage: "won", label: "Won", count: 7, value: 300, drill: "/d?stage=won", drills: { value: "/d?stage=won&currency=USD" } }] }
    expect(linkOf(pivot(result, { valueKey: "count" }).rows[0], { key: "value" })).toBe("/d?stage=won")
    expect(linkOf(pivot(result).rows[0], { key: "value" })).toBe("/d?stage=won&currency=USD")
  })
})
