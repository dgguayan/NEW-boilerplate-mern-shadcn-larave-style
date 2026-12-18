import { describe, expect, it } from "vitest"
import { addWidget, announce, arrange, cellDelta, clampRect, compact, removeWidget, resizeTo, stackOrder } from "./dashboardLayout.js"

const w = (id, x, y, ww = 4, h = 3, extra = {}) => ({ id, x, y, w: ww, h, ...extra })
const at = (list, id) => list.find((item) => item.id === id)
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const noOverlap = (list) => list.every((a, i) => list.every((b, j) => i === j || !overlap(a, b)))

describe("clampRect", () => {
  it("keeps a widget on the 12 columns and within 1 to 8 rows", () => {
    expect(clampRect(w("a", 10, 2, 6, 3))).toMatchObject({ x: 6, w: 6 })
    expect(clampRect(w("a", -3, -1, 0, 0))).toMatchObject({ x: 0, y: 0, w: 1, h: 1 })
    expect(clampRect(w("a", 0, 0, 99, 99))).toMatchObject({ w: 12, h: 8 })
    expect(clampRect(w("a", 2.6, 1.2, 3.4, 2.5))).toMatchObject({ x: 3, y: 1, w: 3, h: 3 })
  })
})

describe("compact", () => {
  it("lifts widgets to the top and never leaves an overlap", () => {
    const out = compact([w("a", 0, 5), w("b", 0, 9), w("c", 6, 7)])
    expect(at(out, "a")).toMatchObject({ x: 0, y: 0 })
    expect(at(out, "b")).toMatchObject({ x: 0, y: 3 })
    expect(at(out, "c")).toMatchObject({ x: 6, y: 0 })
    expect(noOverlap(out)).toBe(true)
  })
  it("separates widgets saved on top of each other, in y then x order", () => {
    const out = compact([w("b", 0, 0), w("a", 0, 0)])
    expect(at(out, "b").y).toBe(0)
    expect(at(out, "a").y).toBe(3)
  })
  it("keeps the input order and every other field", () => {
    const out = compact([w("a", 0, 4, 4, 3, { title: "A", chart: "bar" }), w("b", 6, 0)])
    expect(out.map((i) => i.id)).toEqual(["a", "b"])
    expect(out[0]).toMatchObject({ title: "A", chart: "bar", y: 0 })
  })
  it("is idempotent", () => {
    const once = compact([w("a", 1, 7), w("b", 1, 7, 6), w("c", 0, 0, 12, 2)])
    expect(compact(once)).toEqual(once)
  })
})

describe("arrange (a moved widget wins its place, the others settle around it)", () => {
  const stack = [w("a", 0, 0), w("b", 0, 3), w("c", 0, 6)]
  it("pushes the widget it lands on down", () => {
    const out = arrange([...stack.slice(0, 2).map((i) => ({ ...i })), w("c", 0, 0)], "c")
    expect(at(out, "c").y).toBe(0)
    expect(at(out, "a").y).toBe(3)
    expect(at(out, "b").y).toBe(6)
  })
  it("swaps when a widget is dragged below the one under it", () => {
    const out = arrange([w("a", 0, 4), w("b", 0, 3)], "a")
    expect(at(out, "b").y).toBe(0)
    expect(at(out, "a").y).toBe(3)
  })
  it("a small move that stays over its neighbour changes nothing", () => {
    const out = arrange([w("a", 0, 2), w("b", 0, 3)], "a")
    expect(at(out, "a").y).toBe(0)
    expect(at(out, "b").y).toBe(3)
  })
  it("moving into an empty column makes room above for what was below", () => {
    const out = arrange([w("a", 6, 0), w("b", 0, 3), w("c", 0, 6)], "a")
    expect(at(out, "a")).toMatchObject({ x: 6, y: 0 })
    expect(at(out, "b").y).toBe(0)
    expect(at(out, "c").y).toBe(3)
  })
  it("never overlaps, whatever the move", () => {
    const many = [w("a", 0, 0), w("b", 4, 0), w("c", 8, 0), w("d", 0, 3, 6), w("e", 6, 3, 6, 2)]
    for (const id of ["a", "b", "c", "d", "e"]) {
      for (const [x, y] of [[0, 0], [5, 1], [11, 2], [3, 40], [8, 3]]) {
        const out = arrange(many.map((i) => (i.id === id ? { ...i, x, y } : i)), id)
        expect(noOverlap(out)).toBe(true)
        expect(out.every((i) => i.x >= 0 && i.x + i.w <= 12 && i.y >= 0)).toBe(true)
      }
    }
  })
})

describe("resizeTo", () => {
  const list = [w("a", 0, 0), w("b", 4, 0), w("c", 0, 3)]
  it("sets the width and height from the widget's own corner, within 1 to 12 and 1 to 8, never past the right edge", () => {
    expect(at(resizeTo(list, "b", 5, 4), "b")).toMatchObject({ x: 4, w: 5, h: 4 })
    expect(at(resizeTo(list, "b", 20, 20), "b")).toMatchObject({ x: 4, w: 8, h: 8 })
    expect(at(resizeTo(list, "b", -20, -20), "b")).toMatchObject({ w: 1, h: 1 })
  })
  it("growing pushes the widget below down, shrinking lets it come back up", () => {
    const taller = resizeTo(list, "a", 4, 5)
    expect(at(taller, "c").y).toBe(5)
    expect(at(resizeTo(taller, "a", 4, 3), "c").y).toBe(3)
  })
  it("never overlaps", () => {
    expect(noOverlap(resizeTo(list, "a", 12, 8))).toBe(true)
  })
  it("an unknown id changes nothing", () => {
    expect(resizeTo(list, "zz", 1, 1)).toEqual(compact(list))
  })
})

describe("addWidget and removeWidget", () => {
  it("a new widget goes under the others, 6 by 3, and keeps their other fields", () => {
    const out = addWidget([w("a", 0, 0, 4, 3, { report: { id: "r" } })], { id: "n", title: "New" })
    expect(out[1]).toMatchObject({ id: "n", x: 0, y: 3, w: 6, h: 3, title: "New" })
    expect(out[0].report).toEqual({ id: "r" })
  })
  it("stops at 24 widgets with the dashboard-full code", () => {
    const full = Array.from({ length: 24 }, (_, i) => w(`w${i}`, 0, i * 3))
    expect(() => addWidget(full, { id: "n" })).toThrow(expect.objectContaining({ code: "dashboard-full" }))
  })
  it("removing one closes the gap", () => {
    const out = removeWidget([w("a", 0, 0), w("b", 0, 3), w("c", 0, 6)], "b")
    expect(out.map((i) => [i.id, i.y])).toEqual([["a", 0], ["c", 3]])
  })
})

describe("cellDelta", () => {
  it("turns pixels into whole cells", () => {
    expect(cellDelta(100, 50, 80, 100)).toEqual({ dx: 1, dy: 1 })
    expect(cellDelta(-39, -49, 80, 100)).toEqual({ dx: 0, dy: 0 })
    expect(cellDelta(-41, -51, 80, 100)).toEqual({ dx: -1, dy: -1 })
  })
  it("survives a zero-sized grid", () => {
    expect(cellDelta(10, 10, 0, 0)).toEqual({ dx: 0, dy: 0 })
  })
})

describe("stackOrder", () => {
  it("is y then x, which is how a phone stacks them", () => {
    expect(stackOrder([w("c", 0, 6), w("b", 6, 0), w("a", 0, 0)]).map((i) => i.id)).toEqual(["a", "b", "c"])
  })
})

describe("announce", () => {
  it("says where a widget is in plain words", () => {
    expect(announce("Revenue", w("a", 2, 3, 4, 2))).toBe("Revenue: column 3, row 4, 4 columns wide, 2 rows high.")
  })
})
