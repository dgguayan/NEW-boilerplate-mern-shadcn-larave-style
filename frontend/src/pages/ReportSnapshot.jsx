import { useCallback, useEffect, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { ArrowLeft } from "lucide-react"

import { errorMessage, getSnapshot, wasCancelled } from "@/api/reports.api"
import { PageHeader } from "@/components/admin/shared"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ACCESS_MESSAGE, MONEY_MESSAGE } from "@/components/reports/messages.js"
import { StoredView } from "@/components/reports/StoredView.jsx"
import { rangeText, stamp } from "@/components/reports/stored.js"

/** A report delivered to this person on a schedule: its figures as they were when it was sent. It only draws what was stored. */
export default function ReportSnapshot() {
  const { id } = useParams()
  const [state, setState] = useState({ status: "loading" })
  const [version, setVersion] = useState(0)
  const retry = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: "loading" })
    getSnapshot(id, { signal: controller.signal })
      .then((snapshot) => setState({ status: "ready", snapshot }))
      .catch((err) => {
        if (wasCancelled(err)) return
        setState(err?.response?.status === 404 ? { status: "missing" } : { status: "error", message: errorMessage(err, "Couldn’t open this report.") })
      })
    return () => controller.abort()
  }, [id, version])

  const back = (
    <Button asChild variant="outline" size="sm"><Link to="/reports?tab=saved"><ArrowLeft data-icon="inline-start" /> Reports</Link></Button>
  )
  if (state.status === "loading") return <div className="flex w-full flex-col gap-3 p-4" aria-busy="true"><Skeleton className="h-10 w-1/2" /><Skeleton className="h-72 w-full" /></div>
  if (state.status === "missing") {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-16 text-center" role="status">
        <h1 className="text-lg font-semibold">Report not found</h1>
        <p className="max-w-sm text-sm text-muted-foreground">It may have been removed after 90 days, or it wasn’t sent to you.</p>
        {back}
      </div>
    )
  }
  if (state.status === "error") {
    return (
      <div className="grid gap-2 p-4">
        <ErrorNotice message={state.message} />
        <div className="flex gap-2"><Button size="sm" variant="outline" onClick={retry}>Retry</Button>{back}</div>
      </div>
    )
  }

  const { snapshot } = state
  const data = snapshot.data
  const asOf = Boolean(data?.asOf)
  const range = rangeText({ range: snapshot.range, asOf, takenAt: snapshot.createdAt })
  return (
    <div className="reports-page flex w-full min-w-0 flex-col p-4">
      <PageHeader title={snapshot.title} description={`Scheduled report · snapshot from ${stamp(snapshot.createdAt)}${range ? ` · ${range}` : ""}`}>
        <div className="flex flex-wrap items-center gap-2" data-print-hide>{back}</div>
      </PageHeader>
      <p className="mb-4 text-xs text-muted-foreground">These are the figures as they were when this report was sent to you. They don’t change.</p>
      {snapshot.unavailable ? (
        <p role="status" className="rounded-xl border bg-card py-10 text-center text-sm text-muted-foreground">{snapshot.reason === "money" ? MONEY_MESSAGE : ACCESS_MESSAGE}</p>
      ) : (
        <StoredView data={data} name={snapshot.title} takenAt={snapshot.createdAt} />
      )}
    </div>
  )
}
