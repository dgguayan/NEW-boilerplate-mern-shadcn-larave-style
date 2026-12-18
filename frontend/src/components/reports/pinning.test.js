import { describe, expect, it, vi } from "vitest"
import { pinToDashboard } from "./pinning.js"

const conflict = () => Object.assign(new Error("changed"), { response: { status: 409 } })
const board = (updatedAt, widgets) => ({ id: "d1", updatedAt, widgets })
const entry = { id: "new", config: { dataset: "clients", measure: "count" }, chart: "bar", title: "New" }
const old = { id: "a", x: 0, y: 0, w: 6, h: 3, chart: "bar", title: "A", config: { dataset: "clients", measure: "count" }, report: { id: "r" } }

describe("pinToDashboard", () => {
  it("adds the widget under the others and names the version it read", async () => {
    const update = vi.fn(async (id, body) => ({ id, ...body }))
    const out = await pinToDashboard({ id: "d1", entry, get: async () => board("t1", [old]), update })
    expect(update).toHaveBeenCalledTimes(1)
    const [, body] = update.mock.calls[0]
    expect(body.expectedUpdatedAt).toBe("t1")
    expect(body.widgets.map((w) => w.id)).toEqual(["a", "new"])
    expect(body.widgets[1]).toMatchObject({ x: 0, y: 3 })
    expect(body.widgets[0].report).toBeUndefined()
    expect(out.id).toBe("d1")
  })

  it("on a 409 reads the dashboard again and pins onto what is there now", async () => {
    const reads = [board("t1", [old]), board("t2", [old, { ...old, id: "b", y: 3 }])]
    const get = vi.fn(async () => reads.shift())
    const update = vi.fn()
      .mockRejectedValueOnce(conflict())
      .mockImplementationOnce(async (id, body) => ({ id, ...body }))
    const out = await pinToDashboard({ id: "d1", entry, get, update })
    expect(get).toHaveBeenCalledTimes(2)
    expect(update.mock.calls[1][1].expectedUpdatedAt).toBe("t2")
    expect(out.widgets.map((w) => w.id)).toEqual(["a", "b", "new"])
  })

  it("gives up after one retry and passes the refusal on", async () => {
    const update = vi.fn().mockRejectedValue(conflict())
    await expect(pinToDashboard({ id: "d1", entry, get: async () => board("t", [old]), update })).rejects.toMatchObject({ response: { status: 409 } })
    expect(update).toHaveBeenCalledTimes(2)
  })

  it("other errors are not retried, and a full dashboard is refused before any save", async () => {
    const boom = new Error("offline")
    const update = vi.fn().mockRejectedValue(boom)
    await expect(pinToDashboard({ id: "d1", entry, get: async () => board("t", [old]), update })).rejects.toBe(boom)
    expect(update).toHaveBeenCalledTimes(1)
    const full = Array.from({ length: 24 }, (_, i) => ({ ...old, id: `w${i}`, y: i * 3 }))
    const update2 = vi.fn()
    await expect(pinToDashboard({ id: "d1", entry, get: async () => board("t", full), update: update2 })).rejects.toMatchObject({ code: "dashboard-full" })
    expect(update2).not.toHaveBeenCalled()
  })
})
