import { useCallback, useEffect, useState } from "react"

import { errorMessage } from "@/api/clients.api"

/** Runs `load()` when `deps` change; returns [{ value, error }, reload]. A reload keeps the old value on screen. */
export function useLoad(load, deps) {
  const [state, setState] = useState({})
  const [version, setVersion] = useState(0)
  const run = useCallback(load, deps)
  useEffect(() => {
    let live = true
    run().then((value) => live && setState({ value })).catch((err) => live && setState((old) => ({ value: old.value, error: errorMessage(err) })))
    return () => { live = false }
  }, [run, version])
  return [state, useCallback(() => setVersion((v) => v + 1), [])]
}
