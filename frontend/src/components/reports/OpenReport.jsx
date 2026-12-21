import { useCallback, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { Link } from "react-router-dom"
import { ArrowLeft, CalendarClock, Share2, SquarePen, X } from "lucide-react"

import { errorMessage, getSaved, runSaved, wasCancelled } from "@/api/reports.api"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/hooks/useAuth"
import { canAutomate, canShareLinks } from "./automation.js"
import { cardChart } from "./builder.js"
import { deniedMessage, VISIBILITY_LABELS } from "./messages.js"
import { AddNoteDialog, useReportNotes } from "./NoteMarkers.jsx"
import { NotesPanel } from "./NotesPanel.jsx"
import { ReportScope, useReportScope } from "./params.js"
import { ReportCard } from "./ReportCard.jsx"
import { ScheduleDialog } from "./ScheduleDialog.jsx"
import { ShareDialog } from "./ShareDialog.jsx"
import { cardQueryOf, defaultChips, effectiveParams, explicitOf, filterChips, runArgsOf, runBodyOf, viewSummary } from "./savedView.js"
import { entryOf } from "./builder.js"
import { offKeys } from "./params.js"
import { configView, isAsOfView, viewDefaults, viewNeeds } from "./views.jsx"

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
  const { user } = useAuth()
  const [searchParams] = useSearchParams()
  const [state, setState] = useState({})
  const [dialog, setDialog] = useState(null)
  const { notes, reload: reloadNotes } = useReportNotes(id)
  const [addDate, setAddDate] = useState(null)

  useEffect(() => {
    const controller = new AbortController()
    setState({})
    getSaved(id, { signal: controller.signal })
      .then((item) => {
        // Without access the report comes with its name and the reason, and nothing to run.
        if (item.unavailable) return setState({ denied: item })
        setState({ report: item })
        scope.setOpenConfig?.(item.config)
      })
      .catch((err) => { if (!wasCancelled(err)) setState({ error: err?.response?.status === 404 ? "missing" : errorMessage(err, "Couldn’t open this report.") }) })
    return () => { controller.abort(); scope.setOpenConfig?.(null) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const report = state.report
  // The report runs with its own range, comparison and filters, and the reader's choices (the ones in the address) laid over them.
  // A view this build doesn't know is drawn plain. An "as of now" view has no range: the server fixes it to today.
  const view = report ? configView(report.config) : undefined
  const asOf = isAsOfView(view)
  // A filter the view is about (overdue, for overdue projects) stays on: its chip can't be cleared, whatever the address says.
  const needs = useMemo(() => viewNeeds(view), [view])
  const explicit = useMemo(() => explicitOf(searchParams, needs), [searchParams, needs])
  const shown = useMemo(() => (report ? { ...effectiveParams(report.config, scope.params, explicit), asOf } : null), [report, scope.params, explicit, asOf])
  const run = useMemo(() => (report ? runBodyOf(report.config, scope.params, explicit) : null), [report, scope.params, explicit])
  // The saved filters in effect that the bar has no field for, each one clearable.
  const entry = useMemo(() => (report ? entryOf(scope.catalog, report.config.dataset) : null), [report, scope.catalog])
  // The names a saved reference filter (an assignee, say) is shown with: the page's own lists.
  const names = useMemo(() => ({ User: scope.params.names?.owner, Client: scope.params.names?.client, Team: scope.params.names?.team }), [scope.params.names])
  // A filter back on the server's default says so (30 days, not nothing), on screen and in the export.
  const chips = useMemo(() => (shown ? [...filterChips(shown.extra, entry, names), ...defaultChips(viewDefaults(view), shown.extra, entry, names)] : []), [shown, entry, names, view])
  const clearChip = (key) => scope.setParams({ off: [...offKeys(scope.params.off), key].join(",") })
  const cardScope = useMemo(
    () => run && ({ ...scope, params: { ...shown, extraText: chips.map((c) => `${c.label}: ${c.value}`) }, base: { range: run.range, ...(run.compare && { compare: run.compare }), filters: Object.fromEntries(explicit.filters.map((key) => [key, scope.params[key]])), zone: scope.zone } }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope, run, shown, explicit, chips],
  )
  // Takes the zone and the figures from what is in effect, so a card and its export always agree.
  const runner = useCallback((body, options) => runSaved(id, runArgsOf(run, body), options), [id, run])
  // The filters in effect, not the saved ones: a cleared chip changes the request, so the report is asked again.
  const query = useMemo(() => report && run && cardQueryOf(report.config, run), [report, run])
  const back = () => scope.closeReport()

  if (state.error === "missing") return <ReportNotFound />
  return (
    <div className="grid gap-4 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={back}><ArrowLeft data-icon="inline-start" /> Saved reports</Button>
        {report && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {canAutomate(user?.role) && <Button variant="outline" size="sm" onClick={() => setDialog("schedule")}><CalendarClock data-icon="inline-start" /> Schedule</Button>}
            {canShareLinks(user?.role) && <Button variant="outline" size="sm" onClick={() => setDialog("share")}><Share2 data-icon="inline-start" /> Share link</Button>}
            <Button asChild variant="outline" size="sm">
              <Link to={`/reports/builder/${report.id}`}><SquarePen data-icon="inline-start" /> {report.canEdit ? "Edit in builder" : "Open in builder"}</Link>
            </Button>
          </div>
        )}
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {state.denied && (
        <div className="grid gap-2">
          <h2 className="text-lg font-semibold">{state.denied.name}</h2>
          <p role="status" className="rounded-xl border bg-card py-10 text-center text-sm text-muted-foreground">{deniedMessage(state.denied.reason)}</p>
        </div>
      )}
      {!report && !state.denied && !state.error && <Skeleton className="h-72 w-full" aria-busy="true" />}
      {report && (
        <>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold">{report.name}</h2>
              <Badge variant="outline">{VISIBILITY_LABELS[report.visibility]}</Badge>
            </div>
            <p className="text-xs text-muted-foreground">{report.mine ? "Saved by you" : `Saved by ${report.ownerName || "a former account"}`}. {viewSummary(shown, explicit)}</p>
            {chips.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Filters this report is saved with">
                {chips.map((chip) => (
                  <li key={chip.key} className="flex items-center gap-1 rounded-full border bg-muted/50 py-0.5 pr-1 pl-2.5 text-xs">
                    {chip.label}: {chip.value}
                    {chip.fixed ? null : needs.includes(chip.key)
                      ? <span className="pr-1.5 text-muted-foreground" title="This report is about it, so it stays on.">(required)</span>
                      : <Button variant="ghost" size="icon-sm" className="size-5" aria-label={`Clear the ${chip.label} filter`} onClick={() => clearChip(chip.key)}><X aria-hidden="true" /></Button>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <ReportScope.Provider value={cardScope}>
          <ReportCard
            key={report.id}
            title={report.name}
            description={report.description}
            query={query}
            view={view}
            chart={cardChart(report.chart)}
            runner={runner}
            keepPrevious
            savedId={report.id}
            notes={notes}
            noteFlow={{ onAdd: (date) => setAddDate(date || ""), onOpen: () => document.getElementById("report-notes")?.scrollIntoView({ block: "center" }) }}
            className="w-full"
          />
          </ReportScope.Provider>
          <NotesPanel reportId={report.id} notes={notes} onChanged={reloadNotes} />
          {dialog === "schedule" && <ScheduleDialog target={{ type: "report", id: report.id, name: report.name }} zone={scope.zone} onClose={() => setDialog(null)} />}
          {dialog === "share" && <ShareDialog target={{ type: "report", id: report.id, name: report.name }} catalog={scope.catalog} onClose={() => setDialog(null)} />}
          {addDate !== null && <AddNoteDialog reportId={report.id} date={addDate} onClose={() => setAddDate(null)} onAdded={reloadNotes} />}
        </>
      )}
    </div>
  )
}
