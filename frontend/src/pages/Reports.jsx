import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { ChevronDown, Download, Plus, Printer } from "lucide-react"

import { errorMessage, getCatalog, wasCancelled } from "@/api/reports.api"
import { PageHeader } from "@/components/admin/shared"
import { label } from "@/components/clients/format.js"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { downloadCsv } from "@/lib/csv.js"
import { filtersForTab, printLine, usedBy } from "@/components/reports/applied.js"
import { FilterBar } from "@/components/reports/FilterBar.jsx"
import { FILTER_KEYS, offKeys, readReportParams, ReportScope, resetParams, tabNotice, tabStep, toQuery, writeReportParams } from "@/components/reports/params.js"
import { usePeople } from "@/components/reports/usePeople.js"
import { effectiveParams, explicitOf, openReportParams } from "@/components/reports/savedView.js"
import { configView, isAsOfView, viewNeeds } from "@/components/reports/views.jsx"
import { ActivityTab } from "@/components/reports/tabs/ActivityTab.jsx"
import { CalendarTab } from "@/components/reports/tabs/CalendarTab.jsx"
import { ClientsTab } from "@/components/reports/tabs/ClientsTab.jsx"
import { DocumentsTab } from "@/components/reports/tabs/DocumentsTab.jsx"
import { MessagingTab } from "@/components/reports/tabs/MessagingTab.jsx"
import { OverviewTab } from "@/components/reports/tabs/OverviewTab.jsx"
import { PipelineTab } from "@/components/reports/tabs/PipelineTab.jsx"
import { ProjectsTab } from "@/components/reports/tabs/ProjectsTab.jsx"
import { DashboardsTab } from "@/components/reports/tabs/DashboardsTab.jsx"
import { SavedTab } from "@/components/reports/tabs/SavedTab.jsx"
import { RevenueTab } from "@/components/reports/tabs/RevenueTab.jsx"
import { TeamsTab } from "@/components/reports/tabs/TeamsTab.jsx"

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
const TABS = {
  overview: OverviewTab,
  revenue: RevenueTab,
  pipeline: PipelineTab,
  clients: ClientsTab,
  projects: ProjectsTab,
  teams: TeamsTab,
  calendar: CalendarTab,
  documents: DocumentsTab,
  messaging: MessagingTab,
  activity: ActivityTab,
  saved: SavedTab,
  dashboards: DashboardsTab,
}
const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

export default function Reports() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [catalog, setCatalog] = useState(null)
  const [error, setError] = useState("")
  const [version, setVersion] = useState(0)
  const [exports, setExports] = useState([])
  // The settings of the saved report that is open, so the filter bar can show them.
  const [openConfig, setOpenConfigState] = useState(null)
  const openConfigRef = useRef(null)
  const setOpenConfig = useCallback((config) => { openConfigRef.current = config; setOpenConfigState(config) }, [])
  const people = usePeople()
  const registry = useRef(new Map())

  useEffect(() => {
    const controller = new AbortController()
    getCatalog({ signal: controller.signal })
      .then((data) => { setCatalog(data); setError("") })
      .catch((err) => { if (!wasCancelled(err)) setError(errorMessage(err, "Couldn’t load reports.")) })
    return () => controller.abort()
  }, [version])

  const params = readReportParams(searchParams)
  // Saved reports are for everyone: the catalog lists the tabs that depend on a role, this one does not.
  const tabs = catalog ? [...catalog.tabs.filter((key) => key !== "saved" && key !== "dashboards"), "saved", "dashboards"] : []
  // A tab this viewer cannot see (a link from someone with more access) falls back to the overview, and says so.
  const notice = catalog ? tabNotice(searchParams, tabs) : ""
  const tab = tabs.includes(params.tab) ? params.tab : "overview"
  // On an open saved report, choosing "All ..." for a filter the report saved switches that saved filter off (`off=...`) instead of just clearing it.
  const change = useCallback((patch) => setSearchParams((current) => {
    const saved = openConfigRef.current?.filters || {}
    const cleared = Object.keys(patch).filter((key) => FILTER_KEYS.includes(key) && !patch[key] && key in saved)
    const off = cleared.length ? { off: [...new Set([...offKeys(current.get("off")), ...cleared])].join(",") } : {}
    return writeReportParams(current, { ...patch, ...off })
  }, { replace: true }), [setSearchParams])
  // A tab is a place to come back to: it goes into the history, unlike a filter or a word being typed.
  const shownTab = useRef(tab)
  useEffect(() => { shownTab.current = tab }, [tab])
  const changeTab = useCallback((next) => {
    if (tabStep(shownTab, next)) setSearchParams((current) => writeReportParams(current, { tab: next }))
  }, [setSearchParams])
  const reset = useCallback(() => setSearchParams((current) => resetParams(current), { replace: true }), [setSearchParams])

  // A report opens from the list on its own settings; leaving it drops whatever was chosen for it.
  const openReport = useCallback((id) => setSearchParams(openReportParams(id)), [setSearchParams])
  const closeReport = useCallback(() => setSearchParams(new URLSearchParams({ tab: "saved" })), [setSearchParams])
  // Only the filters something on the tab (or the open report) is narrowed by are offered and applied.
  const used = useMemo(() => {
    if (tab === "saved") return openConfig ? usedBy(openConfig, catalog) : FILTER_KEYS
    return filtersForTab(tab, catalog)
  }, [tab, openConfig, catalog])
  const scope = useMemo(
    () => ({ params: { ...params, tab, used: tab === "saved" ? undefined : used, names: people.names }, catalog, base: toQuery(params, ZONE, tab === "saved" ? FILTER_KEYS : used), zone: ZONE, seesMoney: Boolean(catalog?.seesMoney), registry, setParams: change, openReport, closeReport, reset, setOpenConfig }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchParams, catalog, tab, change, openReport, closeReport, reset, people.names, used],
  )
  const viewing = tab === "saved" && Boolean(params.report)
  const openView = viewing && openConfig ? configView(openConfig) : undefined
  const explicit = explicitOf(searchParams, viewNeeds(openView))
  // An "as of now" report has no range or comparison to pick: the bar says so instead.
  const asOf = isAsOfView(openView)
  // On an open saved report the bar shows what the report runs with, not the page's defaults.
  const barParams = viewing && openConfig ? { ...effectiveParams(openConfig, params, explicit), asOf } : params

  const exportAll = () => {
    for (const entry of registry.current.values()) downloadCsv(`${slug(entry.title)}.csv`, entry.csv())
  }

  return (
    <div className="reports-page flex w-full min-w-0 flex-col p-4">
      <PageHeader title="Reports" description="Revenue, pipeline, clients, projects and more, with every figure linked to its records.">
        <div className="flex flex-wrap items-center gap-2" data-print-hide>
          <Button asChild size="sm">
            <Link to="/reports/builder"><Plus data-icon="inline-start" /> New report</Link>
          </Button>
          <DropdownMenu onOpenChange={(open) => open && setExports([...registry.current.values()])}>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" disabled={!catalog}>
                <Download data-icon="inline-start" />
                Export
                <ChevronDown data-icon="inline-end" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {exports.length === 0 && <DropdownMenuItem disabled>No tables on this tab yet</DropdownMenuItem>}
              {exports.map((entry) => (
                <DropdownMenuItem key={entry.title} onSelect={() => downloadCsv(`${slug(entry.title)}.csv`, entry.csv())}>{entry.title} (CSV)</DropdownMenuItem>
              ))}
              {exports.length > 1 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={exportAll}>All tables (CSV)</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <Printer data-icon="inline-start" />
            Print
          </Button>
        </div>
      </PageHeader>

      {error && (
        <div className="grid gap-2">
          <ErrorNotice message={error} />
          <div><Button size="sm" variant="outline" onClick={() => setVersion((v) => v + 1)}>Retry</Button></div>
        </div>
      )}
      {!catalog && !error && (
        <div className="grid gap-3" aria-busy="true">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}
      {catalog && (
        <ReportScope.Provider value={scope}>
          {notice && <p role="status" className="mb-3 text-sm text-muted-foreground">{notice}</p>}
          {((tab !== "saved" && tab !== "dashboards") || viewing) && (
            <FilterBar
              params={barParams} people={people} used={used} zone={ZONE} seesMoney={catalog.seesMoney} onChange={change} onReset={reset}
              {...(viewing && { canReset: asOf ? explicit.filters.length + explicit.off.length > 0 : explicit.any, resetLabel: "Reset to the report’s settings" })}
            />
          )}
          {tab !== "saved" && tab !== "dashboards" && <p className="mb-3 hidden text-sm print:block">{printLine(scope.params, { seesMoney: catalog.seesMoney })}</p>}
          <Tabs value={tab} onValueChange={changeTab}>
            <div className="no-scrollbar overflow-x-auto border-b" data-print-hide>
              <TabsList variant="line" aria-label="Report sections">
                {tabs.map((key) => <TabsTrigger key={key} value={key} className="px-3">{label(key)}</TabsTrigger>)}
              </TabsList>
            </div>
            {tabs.map((key) => {
              const Content = TABS[key]
              return (
                <TabsContent key={key} value={key}>
                  {Content ? <Content /> : <p className="py-6 text-center text-sm text-muted-foreground">This report is on its way.</p>}
                </TabsContent>
              )
            })}
          </Tabs>
        </ReportScope.Provider>
      )}
    </div>
  )
}
