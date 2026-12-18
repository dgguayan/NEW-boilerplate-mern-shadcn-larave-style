import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useParams, useSearchParams } from "react-router-dom"
import { ArrowLeft, CalendarClock, LayoutGrid, Pencil, Plus, Printer, Settings2, Share2, Star } from "lucide-react"
import { toast } from "sonner"

import { errorMessage, getCatalog, getDashboard, setDefaultDashboard, updateDashboard, wasCancelled } from "@/api/reports.api"
import { PageHeader } from "@/components/admin/shared"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/hooks/useAuth"
import { useIsMobile } from "@/hooks/use-mobile"
import { canAutomate, canShareLinks } from "@/components/reports/automation.js"
import { widgetsForSave } from "@/components/reports/builder.js"
import { DashboardBar } from "@/components/reports/DashboardBar.jsx"
import { AddWidgetDialog, WidgetTitleDialog } from "@/components/reports/DashboardDialogs.jsx"
import { DashboardGrid } from "@/components/reports/DashboardGrid.jsx"
import { addWidget, compact, removeWidget } from "@/components/reports/dashboardLayout.js"
import { printLine } from "@/components/reports/applied.js"
import { differsFromStored, readOverride, writeOverride } from "@/components/reports/dashboardView.js"
import { DashboardWidget, widgetTitle } from "@/components/reports/DashboardWidget.jsx"
import { ReportNotFound } from "@/components/reports/OpenReport.jsx"
import { createSaver, isConflict } from "@/components/reports/saver.js"
import { SaveReportDialog } from "@/components/reports/SaveReportDialog.jsx"
import { ScheduleDialog } from "@/components/reports/ScheduleDialog.jsx"
import { ShareDialog } from "@/components/reports/ShareDialog.jsx"
import { VISIBILITY_LABELS } from "@/components/reports/messages.js"
import { usePeople } from "@/components/reports/usePeople.js"

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
const STATUS_TEXT = { saving: "Saving…", saved: "Saved", error: "Couldn’t save" }

/** One dashboard: a grid of widgets, each its own report. The owner (or an administrator) can rearrange them; everyone else just reads. */
export default function ReportDashboard() {
  const { id } = useParams()
  const isMobile = useIsMobile()
  const { user } = useAuth()
  const people = usePeople()
  const [searchParams, setSearchParams] = useSearchParams()
  const [load, setLoad] = useState({ status: "loading" })
  const [dash, setDash] = useState(null)
  const [widgets, setWidgets] = useState([])
  const [catalog, setCatalog] = useState(null)
  const [editing, setEditing] = useState(false)
  const [status, setStatus] = useState("idle")
  const [notice, setNotice] = useState("")
  const [dialog, setDialog] = useState(null)
  const [version, setVersion] = useState(0)
  // The version the page last read, and which dashboard it belongs to: an answer for one dashboard never lands on another.
  const versionRef = useRef({ id: null, value: null })
  const idRef = useRef(id)
  idRef.current = id
  const [eager, setEager] = useState(false)
  const widgetsRef = useRef([])
  widgetsRef.current = widgets

  const adopt = useCallback((item) => {
    versionRef.current = { id: item.id, value: item.updatedAt }
    setDash(item)
    // Widgets saved on top of each other are shown pulled apart; nothing is saved until the owner changes something.
    setWidgets(compact(item.widgets))
  }, [])

  // Another tab or a pin saved first: take the latest layout and say so, rather than overwrite it.
  const reload = useCallback(async (conflict) => {
    const item = await getDashboard(id)
    if (idRef.current !== id) return item
    adopt(item)
    if (conflict) setNotice("This dashboard was changed in another tab or window, so the latest version has been loaded. Your last change wasn’t saved.")
    return item
  }, [id, adopt])

  const saver = useMemo(() => createSaver({
    delay: 800,
    save: (payload) => updateDashboard(id, { widgets: widgetsForSave(payload), expectedUpdatedAt: versionRef.current.id === id ? versionRef.current.value : undefined }),
    onStatus: setStatus,
    onSaved: (result) => {
      if (idRef.current !== id) return
      versionRef.current = { id, value: result.updatedAt }
      setDash((old) => old && old.id === id && { ...old, updatedAt: result.updatedAt })
    },
    onConflict: () => { if (idRef.current === id) reload(true).catch(() => setNotice("This dashboard was changed elsewhere. Reload the page to see the latest version.")) },
  }), [id, reload])

  useEffect(() => {
    const controller = new AbortController()
    setLoad({ status: "loading" })
    setEditing(false)
    setNotice("")
    Promise.all([getDashboard(id, { signal: controller.signal }), getCatalog({ signal: controller.signal })])
      .then(([item, cat]) => { adopt(item); setCatalog(cat); setLoad({ status: "ready" }) })
      .catch((err) => {
        if (wasCancelled(err)) return
        setLoad(err?.response?.status === 404 ? { status: "missing" } : { status: "error", message: errorMessage(err, "Couldn’t open this dashboard.") })
      })
    return () => controller.abort()
  }, [id, version, adopt])

  // Leaving saves what is waiting; if that fails the person is told, not left to find the change gone.
  useEffect(() => () => {
    saver.flush().then(() => {
      if (saver.status() === "error") toast.error("Your last layout changes to this dashboard couldn’t be saved.")
      if (saver.status() === "conflict") toast.error("This dashboard was changed in another tab or window, so your last layout changes weren’t saved.")
    })
  }, [saver])
  useEffect(() => {
    if (status !== "saving" && status !== "error") return undefined
    const warn = (event) => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [status])

  // Printing needs every widget, not only the ones scrolled into view.
  useEffect(() => {
    const all = () => setEager(true)
    window.addEventListener("beforeprint", all)
    return () => window.removeEventListener("beforeprint", all)
  }, [])
  async function printAll() {
    setEager(true)
    const started = Date.now()
    await new Promise((resolve) => setTimeout(resolve, 200))
    while (Date.now() - started < 20000 && document.querySelector(".reports-page [aria-busy=true]")) await new Promise((resolve) => setTimeout(resolve, 150))
    window.print()
  }

  const canEdit = Boolean(dash?.canEdit)
  const canArrange = canEdit && !isMobile
  useEffect(() => { if (!canArrange) setEditing(false) }, [canArrange])

  const override = useMemo(() => readOverride(searchParams, dash), [searchParams, dash])
  const changeBar = useCallback((patch) => setSearchParams((current) => writeOverride(current, patch, dash), { replace: true }), [setSearchParams, dash])
  const resetBar = () => setSearchParams(new URLSearchParams(), { replace: true })

  const change = useCallback((next) => { setWidgets(next); saver.schedule(next) }, [saver])

  // For the things that save at once (name, sharing, the bar's settings): wait for the layout, name the version, and reload on a clash.
  // It goes through the saver's queue, so it never races the layout save for the version.
  function patchNow(body) {
    return saver.exclusive(async () => {
      try {
        const item = await updateDashboard(id, { ...body, expectedUpdatedAt: versionRef.current.id === id ? versionRef.current.value : undefined })
        if (idRef.current === id) {
          versionRef.current = { id, value: item.updatedAt }
          setDash((old) => ({ ...old, ...item, widgets: old.widgets }))
        }
        return item
      } catch (err) {
        if (isConflict(err)) await reload(true).catch(() => {})
        throw err
      }
    })
  }

  async function saveBarSettings() {
    try {
      await patchNow({ range: override.range, filters: override.filters })
      resetBar()
      toast.success("Saved as this dashboard’s range and filters")
    } catch (err) {
      toast.error(errorMessage(err, "Couldn’t save these settings."))
    }
  }

  async function toggleDefault() {
    try {
      const out = await setDefaultDashboard(id, !dash.isDefault)
      setDash((old) => ({ ...old, isDefault: out.defaultDashboardId === id }))
      toast.success(out.defaultDashboardId === id ? "This is now your default dashboard" : "Default dashboard cleared")
    } catch (err) {
      toast.error(errorMessage(err, "Couldn’t change your default dashboard."))
    }
  }

  const remove = (widget) => {
    const before = widgetsRef.current
    change(removeWidget(before, widget.id))
    toast(`Removed “${widgetTitle(widget)}”`, { action: { label: "Undo", onClick: () => change(before) } })
  }
  const rename = (widget, title) => change(widgetsRef.current.map((w) => (w.id === widget.id ? { ...w, title } : w)))
  const add = (report) => {
    try {
      const entry = { id: `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, savedReportId: report.id, chart: report.chart, title: report.name, report }
      change(addWidget(widgetsRef.current, entry))
      toast.success(`Added “${report.name}” at the bottom`)
    } catch (err) {
      toast.error(err?.code === "dashboard-full" ? err.message : "Couldn’t add this report.")
    }
  }

  if (load.status === "loading") return <div className="flex w-full flex-col gap-3 p-4" aria-busy="true"><Skeleton className="h-10 w-1/2" /><Skeleton className="h-8 w-full" /><Skeleton className="h-72 w-full" /></div>
  if (load.status === "missing") return <div className="p-4"><ReportNotFound to="/reports?tab=dashboards" /></div>
  if (load.status === "error") {
    return (
      <div className="grid gap-2 p-4">
        <ErrorNotice message={load.message} />
        <div><Button size="sm" variant="outline" onClick={() => setVersion((v) => v + 1)}>Retry</Button></div>
      </div>
    )
  }

  return (
    <div className="reports-page flex w-full min-w-0 flex-col p-4">
      <PageHeader title={dash.name} description={`${dash.mine ? "Made by you" : `Made by ${dash.ownerName || "a former account"}`}. Every widget runs as you, so you only see what you may.`}>
        <div className="flex flex-wrap items-center gap-2" data-print-hide>
          <Badge variant="outline">{VISIBILITY_LABELS[dash.visibility]}</Badge>
          {dash.isDefault && <Badge>Default</Badge>}
          <Button asChild variant="outline" size="sm"><Link to="/reports?tab=dashboards"><ArrowLeft data-icon="inline-start" /> Dashboards</Link></Button>
          <Button variant="outline" size="sm" aria-pressed={dash.isDefault} onClick={toggleDefault}>
            <Star data-icon="inline-start" className={dash.isDefault ? "fill-amber-400 text-amber-500" : undefined} aria-hidden="true" />
            {dash.isDefault ? "Default dashboard" : "Set as default"}
          </Button>
          <Button variant="outline" size="sm" onClick={printAll}><Printer data-icon="inline-start" aria-hidden="true" /> Print</Button>
          {canAutomate(user?.role) && <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "schedule" })}><CalendarClock data-icon="inline-start" aria-hidden="true" /> Schedule</Button>}
          {canShareLinks(user?.role) && <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "share" })}><Share2 data-icon="inline-start" aria-hidden="true" /> Share link</Button>}
          {canEdit && <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "details" })}><Settings2 data-icon="inline-start" /> Rename and sharing</Button>}
          {canArrange && editing && <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "add" })}><Plus data-icon="inline-start" /> Add widget</Button>}
          {canArrange && (
            <Button size="sm" variant={editing ? "default" : "outline"} aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
              {editing ? <LayoutGrid data-icon="inline-start" /> : <Pencil data-icon="inline-start" />}
              {editing ? "Done" : "Edit layout"}
            </Button>
          )}
        </div>
      </PageHeader>

      <div className="mb-2 flex min-h-5 flex-wrap items-center gap-2 text-xs text-muted-foreground" aria-live="polite" data-print-hide>
        {status !== "idle" && status !== "conflict" && <span role="status">{STATUS_TEXT[status]}</span>}
        {status === "error" && <Button size="sm" variant="outline" onClick={() => saver.flush()}>Retry</Button>}
        {editing && <span>Drag a title bar to move a widget and its corner to resize it. With the keyboard, press Space on either handle, use the arrow keys, then Space again.</span>}
      </div>
      {notice && (
        <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/50 px-4 py-3 text-sm">
          <span>{notice}</span>
          <Button size="sm" variant="outline" onClick={() => setNotice("")}>Dismiss</Button>
        </div>
      )}

      <DashboardBar
        override={override} people={people} seesMoney={Boolean(catalog?.seesMoney)} zone={ZONE}
        canSave={canEdit && differsFromStored(override, dash)} onSave={saveBarSettings}
        onChange={changeBar} onReset={resetBar}
      />

      <p className="mb-3 hidden text-sm print:block">
        {printLine(
          { ...override.filters, range: override.range?.preset || "custom", from: override.range?.from, to: override.range?.to, compare: override.compare, names: people.names },
          { seesMoney: Boolean(catalog?.seesMoney), ...(!override.range && { range: "each widget’s own" }) },
        )}
      </p>

      {widgets.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-14 text-center">
          <h2 className="text-lg font-semibold">This dashboard is empty</h2>
          <p className="max-w-md text-sm text-muted-foreground">
            {canEdit ? "Add a saved report here, or open the menu on any chart in Reports and choose “Pin to dashboard”." : "Nothing has been added to it yet."}
          </p>
          {canArrange && <Button size="sm" onClick={() => { setEditing(true); setDialog({ kind: "add" }) }}><Plus data-icon="inline-start" /> Add widget</Button>}
        </div>
      ) : (
        <DashboardGrid
          widgets={widgets} editing={editing} stacked={isMobile} titleOf={widgetTitle} onChange={change}
          render={(widget, handles) => (
            <DashboardWidget
              widget={widget} editing={editing} handles={handles} override={override} catalog={catalog} zone={ZONE} seesMoney={Boolean(catalog?.seesMoney)} eager={eager}
              onRename={(w) => setDialog({ kind: "rename", widget: w })} onRemove={remove}
            />
          )}
        />
      )}

      {dialog?.kind === "add" && <AddWidgetDialog taken={new Set(widgets.map((w) => w.savedReportId))} onClose={() => setDialog(null)} onAdd={add} />}
      {dialog?.kind === "rename" && <WidgetTitleDialog widget={dialog.widget} current={widgetTitle(dialog.widget)} onClose={() => setDialog(null)} onSubmit={rename} />}
      {dialog?.kind === "schedule" && <ScheduleDialog target={{ type: "dashboard", id: dash.id, name: dash.name }} zone={ZONE} onClose={() => setDialog(null)} />}
      {dialog?.kind === "share" && <ShareDialog target={{ type: "dashboard", id: dash.id, name: dash.name }} catalog={catalog} onClose={() => setDialog(null)} />}
      {dialog?.kind === "details" && (
        <SaveReportDialog
          heading="Rename and sharing" description="Only the name and who can see this dashboard change here." submitLabel="Save" withDescription={false}
          failure="Couldn’t save this dashboard." initial={{ name: dash.name, visibility: dash.visibility, teamId: dash.teamId }}
          onClose={() => setDialog(null)}
          onSubmit={async ({ name, visibility, teamId }) => { await patchNow({ name, visibility, teamId }); toast.success("Dashboard saved") }}
        />
      )}
    </div>
  )
}
