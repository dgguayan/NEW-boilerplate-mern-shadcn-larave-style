import { useCallback, useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { ArrowLeft, SquarePen } from "lucide-react"

import { errorMessage, getSaved, listNotes, runSaved, wasCancelled } from "@/api/reports.api"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cardChart } from "./builder.js"
import { NotesPanel } from "./NotesPanel.jsx"
import { useReportScope } from "./params.js"
import { ReportCard } from "./ReportCard.jsx"

const VISIBILITY = { private: "Private", team: "Team", tenant: "Workspace" }

/** A page-state for a report that is not there: the usual not-found message with the way back. */
export function ReportNotFound({ to = "/reports?tab=saved" }) {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center" role="status">
      <h2 className="text-lg font-semibold">Report not found</h2>
      <p className="max-w-sm text-sm text-muted-foreground">It may have been deleted, or it isn’t shared with you.</p>
      <Button asChild variant="outline" size="sm"><Link to={to}>Back to Reports</Link></Button>
    </div>
  )
}

/** One saved report, full width. It runs as this viewer with the page's range and filters, and carries its notes. */
export function OpenReport({ id }) {
  const scope = useReportScope()
  const [state, setState] = useState({})
  const [notes, setNotes] = useState([])
  const [version, setVersion] = useState(0)
  const reloadNotes = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    setState({})
    getSaved(id, { signal: controller.signal })
      .then((report) => setState({ report }))
      .catch((err) => { if (!wasCancelled(err)) setState({ error: err?.response?.status === 404 ? "missing" : errorMessage(err, "Couldn’t open this report.") }) })
    return () => controller.abort()
  }, [id])

  useEffect(() => {
    const controller = new AbortController()
    listNotes(id, { signal: controller.signal }).then(setNotes).catch(() => { /* notes are extra: the report still opens */ })
    return () => controller.abort()
  }, [id, version])

  const report = state.report
  const runner = useCallback((body, options) => runSaved(id, { range: body.range, filters: body.filters, zone: body.zone }, options), [id])
  const query = useMemo(() => report && ({
    dataset: report.config.dataset, measure: report.config.measure, groupBy: report.config.groupBy, dateField: report.config.dateField, interval: report.config.interval,
    limit: report.config.limit, sort: report.config.sort, filters: report.config.filters,
  }), [report])
  const back = () => scope.setParams({ report: "" })

  if (state.error === "missing") return <ReportNotFound />
  return (
    <div className="grid gap-4 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={back}><ArrowLeft data-icon="inline-start" /> Saved reports</Button>
        {report && (
          <Button asChild variant="outline" size="sm" className="ml-auto">
            <Link to={`/reports/builder/${report.id}`}><SquarePen data-icon="inline-start" /> {report.canEdit ? "Edit in builder" : "Open in builder"}</Link>
          </Button>
        )}
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {!report && !state.error && <Skeleton className="h-72 w-full" aria-busy="true" />}
      {report && (
        <>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold">{report.name}</h2>
              <Badge variant="outline">{VISIBILITY[report.visibility]}</Badge>
            </div>
            <p className="text-xs text-muted-foreground">{report.mine ? "Saved by you" : `Saved by ${report.ownerName || "a former account"}`}. It runs with the range and filters above.</p>
          </div>
          <ReportCard
            key={report.id}
            title={report.name}
            description={report.description}
            query={query}
            chart={cardChart(report.chart)}
            runner={runner}
            keepPrevious
            savedId={report.id}
            notes={notes}
            className="w-full"
          />
          <NotesPanel reportId={report.id} notes={notes} onChanged={reloadNotes} />
        </>
      )}
    </div>
  )
}
