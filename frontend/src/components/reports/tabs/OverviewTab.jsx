import { useEffect, useState } from "react"

import { errorMessage, getOverview, wasCancelled } from "@/api/reports.api"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { kpiCurrencyNote } from "../applied.js"
import { toCsv } from "../csv.js"
import { formatChange, formatValue } from "../format.js"
import { KpiCard } from "../KpiCard.jsx"
import { GoalsRow } from "../GoalsRow.jsx"
import { filtersLabel, rangeLabel, toOverviewParams, useReportScope } from "../params.js"
import { ReportCard } from "../ReportCard.jsx"

// Where a smaller number is the good news.
const LOWER_IS_BETTER = new Set(["outstanding", "overdue", "atRiskClients", "overdueProjects"])

const REVENUE_QUERY = { interval: "month" }
const PIPELINE_QUERY = { measure: "value" }
// "Right now": the status of every project, not only those created in the range.
const PROJECTS_QUERY = { dataset: "projects", measure: "count", groupBy: ["status"], dateField: "_asOf", range: { preset: "today" } }
const TASKS_QUERY = { dataset: "teamTasks", measure: "count", dateField: "completedAt", interval: "week", filters: { status: "completed" } }
const TASKS_SERIES = [{ key: "value", label: "Tasks completed" }]

function kpiCsv(kpis, params) {
  const columns = [
    { header: "Measure", key: "label" },
    { header: "Value", value: (k) => k.failed ? "Couldn’t load" : formatValue(k.value, k.format, k.currency) },
    // Each figure is in its own currency, so it is named per row.
    ...(kpis.some((k) => k.format === "money") ? [{ header: "Currency", value: (k) => k.currency || (params.currency ? "All" : "") }] : []),
    { header: "Previous", value: (k) => (k.previous === null ? "" : formatValue(k.previous, k.format, k.currency)) },
    { header: "Change", value: (k) => formatChange(k.value, k.previous) },
  ]
  return toCsv(kpis, columns, { title: "Key figures", rangeLabel: rangeLabel(params), filtersLabel: filtersLabel(params) })
}

export function OverviewTab() {
  const scope = useReportScope()
  const { params, zone, seesMoney, registry } = scope
  const [state, setState] = useState({ status: "loading" })
  const [version, setVersion] = useState(0)
  const key = JSON.stringify(toOverviewParams(params, zone))

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: "loading" })
    getOverview(JSON.parse(key), { signal: controller.signal })
      .then((data) => setState({ status: "ready", kpis: data.kpis }))
      .catch((err) => {
        if (!wasCancelled(err)) setState({ status: "error", message: errorMessage(err, "Couldn’t load the key figures.") })
      })
    return () => controller.abort()
  }, [key, version])

  useEffect(() => {
    if (state.status !== "ready" || !state.kpis.length || !registry) return undefined
    registry.current.set("overview-kpis", { title: "Key figures", csv: () => kpiCsv(state.kpis, params) })
    return () => registry.current.delete("overview-kpis")
  }, [state, params, registry])

  const currencyNote = state.status === "ready" ? kpiCurrencyNote(state.kpis, params.currency) : ""

  return (
    <div className="grid gap-4 pt-4">
      {state.status === "loading" && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" aria-busy="true">
          {Array.from({ length: seesMoney ? 10 : 6 }, (_, i) => <Skeleton key={i} className="h-24 w-full" />)}
        </div>
      )}
      {state.status === "error" && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{state.message}</span>
          <Button size="sm" variant="outline" onClick={() => setVersion((v) => v + 1)}>Retry</Button>
        </div>
      )}
      {state.status === "ready" && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {state.kpis.map((kpi) => <KpiCard key={kpi.key} kpi={kpi} goodWhen={LOWER_IS_BETTER.has(kpi.key) ? "down" : "up"} />)}
        </div>
      )}
      {currencyNote && <p className="text-xs text-muted-foreground">{currencyNote}</p>}
      <GoalsRow />
      <div className="grid gap-4 lg:grid-cols-2">
        {seesMoney && (
          <ReportCard title="Revenue vs invoiced" view="revenue.collectedVsInvoiced" query={REVENUE_QUERY} />
        )}
        {seesMoney && (
          <ReportCard
            title="Pipeline by stage"
            description="Deal value at each stage, for deals created in the range."
            special="pipelineFunnel"
            query={PIPELINE_QUERY}
            chart="bar"
            allowTypes={["bar", "funnel", "donut"]}
          />
        )}
        <ReportCard view="projects.byStatus" query={PROJECTS_QUERY} />
        <ReportCard title="Tasks completed per week" query={TASKS_QUERY} series={TASKS_SERIES} chart="area" allowTypes={["area", "line", "bar"]} />
      </div>
    </div>
  )
}
