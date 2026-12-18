import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { clearDrillParams, DRILL_NOTICE, isFromReports, pickDrill } from "./drill.js"

/**
 * The filters a link from Reports put in the address (only when it carries the `via=reports` marker).
 * `raw` is `{ key: value }` or null; `active` is true while the marker is there, for the “Filtered from
 * Reports” chip (even when every filter turned out to be unusable); `rewrite(patch)` changes the address in
 * place (null removes a param) so a filter can move onto the table's own filter; `clear` removes the marker
 * and all of `keys`. Everything stays in the address, so a reload or Back/Forward keeps it.
 */
export function useDrill(keys) {
  const [params, setParams] = useSearchParams()
  const marked = isFromReports(params)
  const found = pickDrill(params, keys)
  const signature = found ? JSON.stringify(found) : ""
  const raw = useMemo(() => (signature ? JSON.parse(signature) : null), [signature])
  // The chip is for links that carried filters, not for a bare marker.
  const [seen, setSeen] = useState(Boolean(signature))
  useEffect(() => {
    if (!marked) setSeen(false)
    else if (signature) setSeen(true)
  }, [marked, signature])

  const rewrite = useCallback((patch) => {
    setParams((old) => {
      const next = new URLSearchParams(old)
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) next.delete(key)
        else next.set(key, value)
      }
      return next
    }, { replace: true })
  }, [setParams])
  const clear = useCallback(() => setParams((old) => clearDrillParams(old, keys), { replace: true }), [setParams, keys])
  return { raw, active: marked && (seen || Boolean(signature)), rewrite, clear }
}

/** Applies a plan's address changes once they are needed; true while one is still waiting (hold the table back). */
export function useDrillPlan(drill, plan) {
  const patch = plan?.patch
  const pending = Boolean(patch) && Object.keys(patch).length > 0
  const key = pending ? JSON.stringify(patch) : ""
  const { rewrite } = drill
  useEffect(() => { if (key) rewrite(JSON.parse(key)) }, [key, rewrite])
  return pending
}

/** One toast per drill when some of its filters couldn’t be applied. `ready` waits for the data that decides it. */
export function useDrillNotice(raw, ignored, ready = true) {
  const shown = useRef("")
  const key = raw ? JSON.stringify(raw) : ""
  const count = ignored.length
  useEffect(() => {
    if (!key) shown.current = ""
    else if (ready && count && shown.current !== key) {
      shown.current = key
      toast.info(DRILL_NOTICE)
    }
  }, [key, ready, count])
}
