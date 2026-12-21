// A debounced, one-at-a-time saver for the dashboard layout. `schedule(payload)` keeps only the newest change and saves it after a
// quiet moment; `flush()` saves now (leaving the page). A refused save (409) drops the change and says so; any other failure keeps it
// so it can be retried. Pure of React and of the network: `save` does the request.

export const isConflict = (err) => err?.response?.status === 409

export function createSaver({ save, delay = 800, onStatus = () => {}, onSaved = () => {}, onConflict = () => {} }) {
  let pending = null
  let timer = null
  let status = "idle"
  const set = (next) => { status = next; onStatus(next) }
  const clear = () => { if (timer) { clearTimeout(timer); timer = null } }

  // Saves whatever is waiting, newest first, until nothing is. A change made during a save goes next.
  async function drain() {
    while (pending) {
      const { payload } = pending
      pending = null
      set("saving")
      try {
        onSaved(await save(payload))
      } catch (err) {
        if (isConflict(err)) {
          pending = null
          set("conflict")
          onConflict(err)
        } else {
          // Keep it for a retry, unless something newer arrived meanwhile.
          pending = pending || { payload }
          set("error")
        }
        return
      }
    }
    set("saved")
  }

  // Everything that writes the dashboard goes through one queue, so none of it can arrive with a version the one before has moved on.
  let lock = Promise.resolve()
  let active = 0
  function queued(job) {
    const idle = active === 0
    active += 1
    const guarded = async () => { try { return await job() } finally { active -= 1 } }
    // With nothing ahead of it the job starts now, so it saves what is waiting at this moment, not what arrives a tick later.
    const next = idle ? guarded() : lock.then(guarded)
    lock = next.then(() => {}, () => {})
    return next
  }

  function run() {
    clear()
    return queued(() => (pending ? drain() : undefined))
  }

  return {
    schedule(payload) {
      pending = { payload }
      clear()
      set("saving")
      timer = setTimeout(run, delay)
    },
    flush: run,
    // `task()` saves something other than the layout (the name, sharing, the dashboard's own range). It runs after the save in flight
    // and after any layout change that is waiting; a layout change made while it runs goes after it.
    exclusive(task) {
      clear()
      return queued(async () => {
        if (pending) await drain()
        return task()
      })
    },
    cancel() { clear(); pending = null },
    hasPending: () => Boolean(pending) || active > 0,
    status: () => status,
  }
}
