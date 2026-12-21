import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { APPLIED_VALUE, clearDrillParams, isFromReports, MARKER, MARKER_VALUE, noticeText, readDrill } from "./drill.js"

/**
 * The filters a link from Reports put in the address (only when it carries the `via=reports` marker).
 * `keys` are every param a drill can use; `ownKeys` are the ones no table column uses (default: all of them).
 * A fresh link reads all `keys`; once a page has applied it (`useDrillPlan`) the marker becomes
 * `via=reports-applied` and only `ownKeys` are read, so a filter the user then picks in the table is the table's.
 * `raw` is `{ key: value }` or null, `fresh` is true until applied, `active` drives the “Filtered from Reports” chip
 * (a drill filter is still in the address, or the link arrived with some that couldn’t be used), `rewrite(patch)`
 * changes the address in place (null removes a param) and `clear` removes the marker and all of `keys`.
 */
export function useDrill(keys, ownKeys = keys) {
  const [params, setParams] = useSearchParams()
  const marked = isFromReports(params)
  const { fresh, raw: found, present } = readDrill(params, keys, ownKeys)
  const signature = found ? JSON.stringify(found) : ""
  const raw = useMemo(() => (signature ? JSON.parse(signature) : null), [signature])
  const [kept, setKept] = useState(false)
  useEffect(() => { if (!marked) setKept(false) }, [marked])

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
  // A link with none of the drill's filters has nothing to apply.
  useEffect(() => { if (fresh && !present && !raw) rewrite({ [MARKER]: APPLIED_VALUE }) }, [fresh, present, raw, rewrite])
  const clear = useCallback(() => setParams((old) => clearDrillParams(old, keys), { replace: true }), [setParams, keys])
  const keep = useCallback(() => setKept(true), [])
  return { raw, fresh, active: marked && (present || kept), rewrite, clear, keep }
}

/**
 * Applies a fresh drill's plan: the address changes (see the plans in drill.js) and the marker becomes the applied
 * form, in one replace. Returns true while that is still to happen (hold the table back).
 */
export function useDrillPlan(drill, plan) {
  const pending = drill.fresh && Boolean(plan)
  const key = pending ? JSON.stringify(plan.patch) : ""
  const ignored = pending && plan.ignored.length > 0
  const { rewrite, keep } = drill
  useEffect(() => {
    if (!key) return
    if (ignored) keep()
    rewrite({ ...JSON.parse(key), [MARKER]: APPLIED_VALUE })
  }, [key, ignored, rewrite, keep])
  return pending
}

// One id, so two effects (or a page opened twice in a row) never stack the same message.
const say = (text) => toast.info(text, { id: "report-drill" })

/**
 * One toast per drill when the page shows more than the figure counted: filters it couldn’t use (`ignored`) or that the link
 * itself says it can’t. `ready` waits for the data that decides it, `noun` is what the page lists ("deals").
 */
export function useDrillNotice(raw, ignored, ready = true, noun) {
  const shown = useRef("")
  const key = raw ? JSON.stringify(raw) : ""
  const text = raw ? noticeText(raw, ignored, noun) : ""
  useEffect(() => {
    if (!key) shown.current = ""
    else if (ready && text && shown.current !== key) {
      shown.current = key
      say(text)
    }
  }, [key, ready, text])
}

/** The same toast on a page that takes no filters from a report at all; what the link carried leaves the address. */
export function useDrillMiss(noun) {
  const [params, setParams] = useSearchParams()
  const miss = params.get(MARKER) === MARKER_VALUE ? params.get("miss") : null
  useEffect(() => {
    if (!miss) return
    say(noticeText({ miss }, [], noun))
    setParams((old) => clearDrillParams(old, []), { replace: true })
  }, [miss, noun, setParams])
}
