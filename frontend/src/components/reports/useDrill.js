import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"

import { DRILL_NOTICE, pickDrill } from "./drill.js"

const without = (params, keys) => {
  const next = new URLSearchParams(params)
  keys.forEach((key) => next.delete(key))
  return next
}

/**
 * The filters a report link put in the address, as `{ key: value }` or null, with `clear` to drop them.
 *
 * By default they are taken out of the address once read (`keep: false`). Pages with a DataTable need
 * that: the table treats a param named like one of its columns as that column's filter, and a report's
 * `owner=<id>` would blank the table. Pages without a table keep them in the address (`keep: true`), so a
 * reload or a shared link still shows the filtered view.
 */
export function useDrill(keys, { keep = false } = {}) {
  const [params, setParams] = useSearchParams()
  const found = pickDrill(params, keys)
  const signature = found ? JSON.stringify(found) : ""
  const [held, setHeld] = useState(() => (keep ? null : found))

  useEffect(() => {
    if (keep || !signature) return
    setHeld(JSON.parse(signature))
    setParams((old) => without(old, keys), { replace: true })
    // `keys` is a constant of the page.
  }, [keep, signature, setParams])

  const fromAddress = useMemo(() => (signature ? JSON.parse(signature) : null), [signature])
  const raw = keep ? fromAddress : held
  const clear = useCallback(() => {
    if (keep) setParams((old) => without(old, keys), { replace: true })
    else setHeld(null)
  }, [keep, setParams])
  return { raw, clear }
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
