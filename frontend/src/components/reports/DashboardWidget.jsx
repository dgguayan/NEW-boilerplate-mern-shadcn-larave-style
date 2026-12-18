import { useCallback, useMemo, useRef, useState } from "react"
import { GripVertical, MoveDiagonal2, Pencil, Trash2 } from "lucide-react"

import { runSaved } from "@/api/reports.api"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { exportLabels } from "./applied.js"
import { cardChart } from "./builder.js"
import { savedRunBody, widgetNotes, widgetPlan } from "./dashboardView.js"
import { ACCESS_MESSAGE, MONEY_MESSAGE } from "./messages.js"
import { AddNoteDialog, NotesDialog, useReportNotes } from "./NoteMarkers.jsx"
import { ReportScope } from "./params.js"
import { ReportCard } from "./ReportCard.jsx"
import { configView } from "./views.jsx"
import { useNearViewport } from "./useNearViewport.js"

const noop = () => {}

/** What a widget is called: its own title, else its report's name. An unavailable widget has no name to give. */
export const widgetTitle = (widget) => (widget.unavailable ? "Unavailable report" : widget.title || widget.report?.name || "Report")

/** The grip and the corner handle an editor drags (or reaches with the keyboard). */
function Handle({ handle, label, className, children }) {
  const { ref, dragging, ...props } = handle
  return (
    <button
      type="button"
      ref={ref}
      {...props}
      aria-label={label}
      title={label}
      className={cn("touch-none rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50", dragging ? "cursor-grabbing bg-muted" : "cursor-grab", className)}
    >
      {children}
    </button>
  )
}

/** A widget this viewer may not use: the usual message, never the report's name or its figures. Editors can still move and remove it. */
function UnavailableCard({ widget }) {
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col rounded-xl border bg-card p-4" aria-label="Unavailable report">
      <h2 className="text-sm font-semibold">Unavailable report</h2>
      <p role="status" className="py-6 text-center text-sm text-muted-foreground">{widget.reason === "money" ? MONEY_MESSAGE : ACCESS_MESSAGE}</p>
    </section>
  )
}

/**
 * One dashboard widget: a ReportCard that loads itself (once it is near the screen) and fails on its own. A saved report is run as the
 * viewer through `runSaved`; an inline widget runs its own config. The dashboard's range and filters are laid over it by `widgetPlan`.
 */
export function DashboardWidget({ widget, editing, handles, override, catalog, zone, seesMoney, eager = false, onRename, onRemove }) {
  const frame = useRef(null)
  const near = useNearViewport(frame, undefined, eager)
  const title = widgetTitle(widget)

  return (
    <div ref={frame} className="flex h-full min-w-0 flex-1 flex-col gap-1">
      {editing && handles?.moveHandle && (
        <div className="flex items-center gap-1 rounded-lg border bg-muted/50 px-1 py-0.5" data-print-hide>
          <Handle handle={handles.moveHandle} label={`Move ${title}`} className="p-1"><GripVertical className="size-4" aria-hidden="true" /></Handle>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{title}</span>
          {!widget.unavailable && <Button variant="ghost" size="icon-sm" aria-label={`Rename ${title}`} onClick={() => onRename(widget)}><Pencil aria-hidden="true" /></Button>}
          <Button variant="ghost" size="icon-sm" aria-label={`Remove ${title}`} onClick={() => onRemove(widget)}><Trash2 aria-hidden="true" /></Button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {widget.unavailable ? <UnavailableCard widget={widget} />
          : near ? <LoadedWidget widget={widget} override={override} catalog={catalog} zone={zone} seesMoney={seesMoney} />
            : <Skeleton className="min-h-24 w-full flex-1 rounded-xl" aria-busy="true" aria-label="Loading when it comes into view" />}
        {editing && handles?.sizeHandle && (
          <Handle handle={handles.sizeHandle} label={`Resize ${title}`} className="absolute right-1 bottom-1 z-10 bg-card/90 p-1 shadow-xs"><MoveDiagonal2 className="size-4 rotate-90" aria-hidden="true" /></Handle>
        )}
      </div>
    </div>
  )
}

function LoadedWidget({ widget, override, catalog, zone, seesMoney }) {
  const saved = widget.report
  const config = saved ? saved.config : widget.config
  const plan = useMemo(() => widgetPlan(config, override, catalog), [config, override, catalog])
  const scope = useMemo(
    () => ({ params: plan.params, base: { range: plan.query.range || { preset: "last90" }, filters: {}, zone }, zone, seesMoney, catalog, registry: null, setParams: noop }),
    [plan, zone, seesMoney],
  )
  const runner = useCallback((body, options) => runSaved(saved.id, savedRunBody(body), options), [saved?.id])
  // Notes belong to a saved report: an inline widget has nowhere to keep them.
  const timeSeries = Boolean(saved && config.interval)
  const { notes, reload } = useReportNotes(saved?.id, { enabled: timeSeries })
  const [dialog, setDialog] = useState(null)
  const title = widgetTitle(widget)
  const noteFlow = timeSeries ? { onAdd: (date) => setDialog({ kind: "add", date }), onOpen: () => setDialog({ kind: "list" }) } : undefined
  // A widget that answers with an access or money message has nothing for a filter to apply to, so it says nothing about filters.
  const [result, setResult] = useState(null)
  const notesText = result?.unavailable ? [] : widgetNotes(plan)

  return (
    <ReportScope.Provider value={scope}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ReportCard
          title={title}
          description={saved?.description || undefined}
          query={plan.query}
          view={configView(config)}
          chart={cardChart(widget.chart)}
          runner={saved ? runner : undefined}
          savedId={saved?.id}
          saveable={false}
          notes={timeSeries ? notes : undefined}
          noteFlow={noteFlow}
          className="min-h-0 flex-1 overflow-auto"
          fit
          onResult={setResult}
          compact={widget.h <= 2}
        />
        {/* On paper there is no bar to tell the range from, and each widget may have its own. */}
        {!plan.ranged && !plan.asOf && !result?.unavailable && <p className="mt-1 hidden px-1 text-xs text-muted-foreground print:block">{exportLabels(config, plan.params).rangeLabel}</p>}
        {notesText.length > 0 && <p className="mt-1 px-1 text-xs text-muted-foreground">{notesText.join(" · ")}</p>}
      </div>
      {dialog?.kind === "add" && <AddNoteDialog reportId={saved.id} date={dialog.date} onClose={() => setDialog(null)} onAdded={reload} />}
      {dialog?.kind === "list" && <NotesDialog reportId={saved.id} title={title} notes={notes} onChanged={reload} onClose={() => setDialog(null)} />}
    </ReportScope.Provider>
  )
}
