import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createSaver } from "./saver.js"

const conflict = () => Object.assign(new Error("changed"), { response: { status: 409 } })
const later = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve() }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function make(over = {}) {
  const calls = []
  const statuses = []
  const saver = createSaver({
    delay: 500,
    save: over.save || (async (payload) => { calls.push(payload); return { version: calls.length } }),
    onStatus: (status) => statuses.push(status),
    onSaved: over.onSaved,
    onConflict: over.onConflict,
  })
  return { saver, calls, statuses }
}

describe("createSaver", () => {
  it("waits for a quiet moment, then saves only the last change", async () => {
    const { saver, calls, statuses } = make()
    saver.schedule("a")
    vi.advanceTimersByTime(300)
    saver.schedule("b")
    vi.advanceTimersByTime(300)
    expect(calls).toEqual([])
    expect(saver.hasPending()).toBe(true)
    expect(statuses.at(-1)).toBe("saving")
    await vi.advanceTimersByTimeAsync(300)
    expect(calls).toEqual(["b"])
    expect(saver.hasPending()).toBe(false)
    expect(statuses.at(-1)).toBe("saved")
  })

  it("flush saves at once, and does nothing when nothing is waiting", async () => {
    const { saver, calls } = make()
    await saver.flush()
    expect(calls).toEqual([])
    saver.schedule("a")
    await saver.flush()
    expect(calls).toEqual(["a"])
    await vi.advanceTimersByTimeAsync(2000)
    expect(calls).toEqual(["a"])
  })

  it("never runs two saves at once: a change made during a save goes after it", async () => {
    let release
    const calls = []
    const { saver } = make({ save: (payload) => { calls.push(payload); return new Promise((resolve) => { release = () => resolve({}) }) } })
    saver.schedule("a")
    const first = saver.flush()
    saver.schedule("b")
    const second = saver.flush()
    await later()
    expect(calls).toEqual(["a"])
    release()
    await later()
    expect(calls).toEqual(["a", "b"])
    release()
    await Promise.all([first, second])
    expect(saver.hasPending()).toBe(false)
  })

  it("hands each answer to onSaved, so the next save can name the version it was made from", async () => {
    const seen = []
    const { saver } = make({ onSaved: (result) => seen.push(result.version) })
    saver.schedule("a")
    await saver.flush()
    saver.schedule("b")
    await saver.flush()
    expect(seen).toEqual([1, 2])
  })

  it("a 409 drops what was waiting and reports the conflict once", async () => {
    const onConflict = vi.fn()
    const { saver, statuses } = make({ save: async () => { throw conflict() }, onConflict })
    saver.schedule("a")
    await saver.flush()
    expect(onConflict).toHaveBeenCalledTimes(1)
    expect(saver.hasPending()).toBe(false)
    expect(statuses.at(-1)).toBe("conflict")
    await vi.advanceTimersByTimeAsync(5000)
    expect(onConflict).toHaveBeenCalledTimes(1)
  })

  it("another failure keeps the change and offers a retry", async () => {
    let fail = true
    const calls = []
    const { saver, statuses } = make({ save: async (payload) => { calls.push(payload); if (fail) throw new Error("offline"); return {} } })
    saver.schedule("a")
    await saver.flush()
    expect(statuses.at(-1)).toBe("error")
    expect(saver.hasPending()).toBe(true)
    fail = false
    await saver.flush()
    expect(calls).toEqual(["a", "a"])
    expect(statuses.at(-1)).toBe("saved")
  })

  it("a newer change replaces a failed one", async () => {
    let fail = true
    const calls = []
    const { saver } = make({ save: async (payload) => { calls.push(payload); if (fail) throw new Error("offline"); return {} } })
    saver.schedule("a")
    await saver.flush()
    fail = false
    saver.schedule("b")
    await saver.flush()
    expect(calls).toEqual(["a", "b"])
  })

  it("cancel forgets a waiting change", async () => {
    const { saver, calls } = make()
    saver.schedule("a")
    saver.cancel()
    await vi.advanceTimersByTimeAsync(2000)
    expect(calls).toEqual([])
    expect(saver.hasPending()).toBe(false)
  })

  describe("exclusive: a save of something else goes through the same queue", () => {
    it("waits for a save in flight and for the layout that is waiting, then runs", async () => {
      let release
      const order = []
      const { saver } = make({ save: (payload) => { order.push(`save ${payload}`); return new Promise((resolve) => { release = () => resolve({}) }) } })
      saver.schedule("a")
      const flushed = saver.flush()
      saver.schedule("b")
      const task = saver.exclusive(async () => { order.push("task"); return "done" })
      await later()
      expect(order).toEqual(["save a"])
      release()
      await later()
      release()
      expect(await task).toBe("done")
      await flushed
      expect(order).toEqual(["save a", "save b", "task"])
    })

    it("a layout change made during the task is saved after it", async () => {
      let finish
      const order = []
      const { saver } = make({ save: async (payload) => { order.push(`save ${payload}`); return {} } })
      const task = saver.exclusive(() => new Promise((resolve) => { order.push("task start"); finish = () => { order.push("task end"); resolve(1) } }))
      await later()
      saver.schedule("c")
      const flushed = saver.flush()
      await later()
      expect(order).toEqual(["task start"])
      finish()
      await Promise.all([task, flushed])
      expect(order).toEqual(["task start", "task end", "save c"])
    })

    it("a task that throws rejects for its caller and the queue carries on", async () => {
      const { saver, calls } = make()
      await expect(saver.exclusive(async () => { throw new Error("no") })).rejects.toThrow("no")
      saver.schedule("a")
      await saver.flush()
      expect(calls).toEqual(["a"])
    })
  })
})
