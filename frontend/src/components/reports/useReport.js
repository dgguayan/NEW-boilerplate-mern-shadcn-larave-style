import { useEffect, useMemo, useState } from "react"

import { errorMessage, runReport, wasCancelled } from "@/api/reports.api"
import { cardBody, useReportScope } from "./params.js"

/**
 * Loads one report for a tab piece that draws its own result (figures, lists). It follows the page's range,
 * comparison and filters, cancels what is in flight when they change, and returns `[state, retry]` where state is
 * `{ status: "loading" }`, `{ status: "error", message }` or `{ status: "ready", result }`. The third value is the request
 * body (what a saved copy of this report would be built from). `runner` loads it (a saved report runs through `runSaved`).
 */
export function useReport({ special, query, runner = runReport }) {
  const scope = useReportScope()
  const [state, setState] = useState({ status: "loading" })
  const [version, setVersion] = useState(0)
  const body = useMemo(() => cardBody({ special, query, base: scope.base }), [special, query, scope.base])
  const key = JSON.stringify(body)

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: "loading" })
    runner(JSON.parse(key), { signal: controller.signal })
      .then((result) => setState({ status: "ready", result }))
      .catch((err) => {
        if (!wasCancelled(err)) setState({ status: "error", message: errorMessage(err, "Couldn’t load this report.") })
      })
    return () => controller.abort()
  }, [key, version])

  return [state, () => setVersion((v) => v + 1), body]
}
