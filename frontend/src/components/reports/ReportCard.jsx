import { reportHref } from "./drill.js"
import { useEffect, useId, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { Download, MoreHorizontal, Table2 } from "lucide-react"

import { errorMessage, runReport, wasCancelled } from "@/api/reports.api"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { downloadCsv } from "@/lib/csv.js"
import { cn } from "@/lib/utils"
import { toCsv } from "./csv.js"
import { formatChange, formatValue, otherCurrencies, pivot } from "./format.js"
import { cardBody, filtersLabel, rangeLabel, useReportScope } from "./params.js"
import { ReportChart } from "./ReportChart.jsx"
import { ReportTable } from "./ReportTable.jsx"

const TYPE_LABELS = { bar: "Bar", stackedBar: "Stacked bar", line: "Line", area: "Area", donut: "Donut", funnel: "Funnel" }
const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "report"

/** The CSV for a card’s rows: title, range and filters on top, then one column per series (and the comparison). */
export function cardCsv({ title, rows, series, params, compared, firstColumn }) {
  const columns = [
    { header: firstColumn, key: "label" },
    ...series.map((s) => ({ header: s.label, value: (row) => row[s.key] })),
    ...(compared ? [{ header: "Previous", key: "previous" }, { header: "Change", value: (row) => formatChange(row[series[0].key], row.previous) }] : []),
  ]
  return toCsv(rows, columns, { title, rangeLabel: rangeLabel(params), filtersLabel: filtersLabel(params) })
}

/**
 * One report as a card: loads itself with `runReport`, aborts when the range or filters change, and draws the
 * result as a chart or table. `query` is the card's own part of the query (dataset, measure, groupBy, interval);
 * `special` names a special report (its measure defaults to "value"). Clicking a mark opens the records behind it.
 */
export function ReportCard({ title, description, query, special, chart = "bar", allowTypes, goodWhen = "up", series: seriesProp, firstColumn, valueKey = "value", unit: unitProp, rowsOf, footer, extraActions, className }) {
  const scope = useReportScope()
  const navigate = useNavigate()
  const id = useId()
  const [type, setType] = useState(chart === "table" ? "bar" : chart)
  const [showData, setShowData] = useState(chart === "table")
  const [picked, setPicked] = useState("")
  const [version, setVersion] = useState(0)
  const [state, setState] = useState({ status: "loading" })

  const body = useMemo(
    () => cardBody({ special, query, base: scope.base, currency: picked }),
    [special, query, scope.base, picked],
  )
  const bodyKey = JSON.stringify(body)

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: "loading" })
    runReport(JSON.parse(bodyKey), { signal: controller.signal })
      .then((result) => setState({ status: "ready", result }))
      .catch((err) => {
        if (!wasCancelled(err)) setState({ status: "error", message: errorMessage(err, "Couldn’t load this report.") })
      })
    return () => controller.abort()
  }, [bodyKey, version])

  const result = state.result
  const meta = result?.meta || {}
  const currency = picked || scope.params.currency || meta.currency || meta.currencies?.[0] || null
  const view = useMemo(() => {
    if (!result) return null
    const options = { currency, valueKey }
    // `rowsOf` lifts a list that is not the result's rows (lost reasons, weekdays) into rows.
    const base = pivot(rowsOf ? { ...result, rows: rowsOf(result) } : result, options)
    const main = base.series.length ? base.series.map((name) => ({ key: name, label: name })) : seriesProp || [{ key: "value", label: title }]
    const rows = base.rows
    const compared = main.length === 1 && rows.some((row) => row.previous !== null && row.previous !== undefined)
    const unit = unitProp || meta.format || (meta.currency || meta.currencies?.length ? "money" : "number")
    return { rows, main, compared, unit, empty: rows.length === 0 || rows.every((row) => main.every((s) => !row[s.key])) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, currency, seriesProp, title, valueKey, unitProp, rowsOf])

  const first = firstColumn || (meta.dims?.[0] === "date" || meta.interval ? "Period" : "Group")
  const params = scope.params
  useEffect(() => {
    if (!view || view.empty || !scope.registry) return undefined
    const entry = { title, csv: () => cardCsv({ title, rows: view.rows, series: view.main, params, compared: view.compared, firstColumn: first }) }
    scope.registry.current.set(id, entry)
    return () => scope.registry.current.delete(id)
  }, [view, title, params, first, id, scope.registry])

  const open = (row) => row?.drill && navigate(reportHref(row.drill))
  const types = allowTypes?.length > 1 ? allowTypes : null
  const chartSeries = view && view.compared && !["donut", "funnel"].includes(type) ? [...view.main, { key: "previous", label: "Previous period" }] : view?.main
  // Counts (lost reasons, deals by owner) have no currency to pick, even when the report has money elsewhere.
  const isMoney = view?.unit === "money"
  const others = isMoney ? otherCurrencies(meta, currency) : []
  const currencies = isMoney ? meta.currencies || [] : []

  return (
    <section className={cn("flex min-w-0 flex-col rounded-xl border bg-card p-4", className)} aria-label={title} aria-busy={state.status === "loading"}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{title}</h2>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {currencies.length > 1 && (
            <Select value={currency || ""} onValueChange={setPicked}>
              <SelectTrigger size="sm" className="w-[4.5rem]" aria-label={`Currency for ${title}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {currencies.map((code) => <SelectItem key={code} value={code}>{code}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`Options for ${title}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {types && (
                <>
                  <DropdownMenuLabel>Chart type</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={type} onValueChange={setType}>
                    {types.map((t) => <DropdownMenuRadioItem key={t} value={t}>{TYPE_LABELS[t] || t}</DropdownMenuRadioItem>)}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuCheckboxItem checked={showData} onCheckedChange={setShowData}>
                <Table2 /> View data
              </DropdownMenuCheckboxItem>
              <DropdownMenuItem
                disabled={!view || view.empty}
                onSelect={() => downloadCsv(`${slug(title)}.csv`, cardCsv({ title, rows: view.rows, series: view.main, params, compared: view.compared, firstColumn: first }))}
              >
                <Download /> Download CSV
              </DropdownMenuItem>
              {extraActions}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {state.status === "loading" && <Skeleton className="h-52 w-full" />}
      {state.status === "error" && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{state.message}</span>
          <Button size="sm" variant="outline" onClick={() => setVersion((v) => v + 1)}>Retry</Button>
        </div>
      )}
      {state.status === "ready" && view.empty && (
        <div className="flex flex-col items-center gap-2 py-6">
          <p className="text-center text-sm text-muted-foreground">Nothing in this range.</p>
          <Button size="sm" variant="outline" onClick={() => document.getElementById("reports-range")?.focus()}>Change range</Button>
        </div>
      )}
      {state.status === "ready" && !view.empty && (
        <>
          {chart === "number" ? (
            <p className="py-4 text-3xl font-semibold tabular-nums">{formatValue(result.totals?.[valueKey], view.unit, currency)}</p>
          ) : showData ? (
            <ReportTable rows={view.rows} series={view.main} format={view.unit} currency={currency} firstColumn={first} goodWhen={goodWhen} />
          ) : (
            <ReportChart type={type} rows={view.rows} series={chartSeries} format={view.unit} currency={currency} open={open} label={title} />
          )}
          {footer?.(result)}
          {others.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Also in {others.join(", ")}</p>}
        </>
      )}
    </section>
  )
}
