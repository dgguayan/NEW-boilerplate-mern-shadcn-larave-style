// A debounced, one-at-a-time saver for the dashboard layout. `schedule(payload)` keeps only the newest change and saves it after a
// quiet moment; `flush()` saves now (leaving the page). A refused save (409) drops the change and says so; any other failure keeps it
// so it can be retried. Pure of React and of the network: `save` does the request.

export const isConflict = (err) => err?.response?.status === 409

export function createSaver({ save, delay = 800, onStatus = () => {}, onSaved = () => {}, onConflict = () => {} }) {
  let pending = null
  let timer = null
  let running = null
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

  async function run() {
    clear()
    // One save at a time: whoever asks while one is in flight waits for it.
    if (running) {
      await running
      return pending && status !== "error" && status !== "conflict" ? run() : undefined
    }
    if (!pending) return undefined
    running = drain().finally(() => { running = null })
    return running
  }

  return {
    schedule(payload) {
      pending = { payload }
      clear()
      set("saving")
      timer = setTimeout(run, delay)
    },
    flush: run,
    cancel() { clear(); pending = null },
    hasPending: () => Boolean(pending) || Boolean(running),
    status: () => status,
  }
}
