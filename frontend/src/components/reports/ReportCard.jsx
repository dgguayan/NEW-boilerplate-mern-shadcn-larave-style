import { reportHref } from "./drill.js"
import { useEffect, useId, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { BookmarkPlus, Download, MessageSquarePlus, MoreHorizontal, NotebookText, Pin, Table2 } from "lucide-react"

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
import { cardConfig, cardSaveBlock, placeNotes } from "./builder.js"
import { toCsv } from "./csv.js"
import { formatChange, formatValue, otherCurrencies, pivot } from "./format.js"
import { cardBody, filtersLabel, rangeLabel, useReportScope } from "./params.js"
import { CardFlows } from "./CardFlows.jsx"
import { ACCESS_MESSAGE, MONEY_MESSAGE } from "./messages.js"
import { ReportChart } from "./ReportChart.jsx"
import { ReportList } from "./ReportList.jsx"
import { ReportTable } from "./ReportTable.jsx"
import { drawing, isListView } from "./views.jsx"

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
 * One report as a card. A card with a `view` (see views.jsx) is drawn the way that view says; any prop given here wins over
 * the view's. A list view is drawn as a table of records (`ReportList`), the rest as a chart.
 */
export function ReportCard(props) {
  return isListView(props.view) ? <ReportList {...props} /> : <ChartCard {...props} />
}

/**
 * Loads itself with `runReport`, aborts when the range or filters change, and draws the result as a chart or table.
 * `query` is the card's own part of the query (dataset, measure, groupBy, interval); `special` names a special report
 * (its measure defaults to "value"). Clicking a mark opens the records behind it.
 */
function ChartCard({ view: viewKey, title: titleProp, description: descriptionProp, query, special: specialProp, chart: chartProp, allowTypes: allowProp, goodWhen: goodProp, series: seriesProp0, firstColumn: firstProp, valueKey: valueProp, unit: unitProp0, rowsOf: rowsProp, footer: footerProp, extraActions, className, runner = runReport, keepPrevious = false, dimmed = false, notes, noteFlow, saveable = true, savedId, fit = false, compact = false, onResult }) {
  const draw = drawing(viewKey, { title: titleProp, description: descriptionProp, special: specialProp, chart: chartProp, allowTypes: allowProp, goodWhen: goodProp, series: seriesProp0, firstColumn: firstProp, valueKey: valueProp, unit: unitProp0, rowsOf: rowsProp, footer: footerProp, groupBy: query?.groupBy })
  const { title, description, special, allowTypes, series: seriesProp, firstColumn, unit: unitProp, rowsOf, footer } = draw
  const chart = draw.chart ?? "bar"
  const goodWhen = draw.goodWhen ?? "up"
  const valueKey = draw.valueKey ?? "value"
  const scope = useReportScope()
  const navigate = useNavigate()
  const id = useId()
  const [type, setType] = useState(chart === "table" ? "bar" : chart)
  const [showData, setShowData] = useState(chart === "table")
  const [picked, setPicked] = useState("")
  const [version, setVersion] = useState(0)
  const [state, setState] = useState({ status: "loading" })
  const [flow, setFlow] = useState(null)
  // A card that is told its chart changes with it (the builder's preview); a viewer's own pick in the menu holds until then.
  useEffect(() => {
    setType(chart === "table" ? "bar" : chart)
    setShowData(chart === "table")
  }, [chart])

  const body = useMemo(
    () => cardBody({ special, query, base: scope.base, currency: picked }),
    [special, query, scope.base, picked],
  )
  const bodyKey = JSON.stringify(body)

  useEffect(() => {
    const controller = new AbortController()
    // A preview keeps what it last drew while the next answer loads.
    setState((old) => (keepPrevious && old.result ? { ...old, status: "loading" } : { status: "loading" }))
    runner(JSON.parse(bodyKey), { signal: controller.signal })
      .then((result) => setState({ status: "ready", result }))
      .catch((err) => {
        if (wasCancelled(err)) return
        const message = errorMessage(err, "Couldn’t load this report.")
        // A preview that failed keeps its last good picture, under the error.
        setState((old) => (keepPrevious && old.result ? { ...old, status: "error", message } : { status: "error", message }))
      })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodyKey, version])

  const result = state.result
  useEffect(() => { onResult?.(result) }, [result]) // eslint-disable-line react-hooks/exhaustive-deps
  const meta = result?.meta || {}
  const currency = picked || scope.params.currency || meta.currency || meta.currencies?.[0] || null
  const view = useMemo(() => {
    if (!result || result.unavailable) return null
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

  // Notes belong to figures: a card that answers with an access or money message offers none.
  const noteMenu = result?.unavailable ? null : noteFlow
  const open = (row) => row?.drill && navigate(reportHref(row.drill))
  const types = allowTypes?.length > 1 ? allowTypes : null
  const chartSeries = view && view.compared && !["donut", "funnel"].includes(type) ? [...view.main, { key: "previous", label: "Previous period" }] : view?.main
  // Counts (lost reasons, deals by owner) have no currency to pick, even when the report has money elsewhere.
  const isMoney = view?.unit === "money"
  // The viewer sees the result of the last answer that arrived; a preview keeps it on screen while the next one loads.
  const shown = result && (state.status === "ready" || keepPrevious)
  const timeSeries = view && !view.empty && !showData && chart !== "number" && ["line", "area", "bar", "stackedBar"].includes(type) && Boolean(meta.interval)
  const placed = useMemo(() => (timeSeries && notes?.length ? placeNotes(notes, view.rows, meta.interval) : null), [timeSeries, notes, view, meta.interval])
  // What the card would save as a report: its own query as it is on screen, or nothing when the API cannot take it.
  const block = savedId || !saveable ? "" : cardSaveBlock({ body, rowsOf, valueKey, special, series: seriesProp, view: viewKey })
  const saved = savedId || block || !saveable ? null : cardConfig({ body, chart: chart === "number" ? "number" : showData ? "table" : type, view: viewKey })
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
              {(saved || (savedId && saveable)) && <DropdownMenuSeparator />}
              {saved && (
                <DropdownMenuItem onSelect={() => setFlow("save")}>
                  <BookmarkPlus /> Save as report
                </DropdownMenuItem>
              )}
              {(saved || (savedId && saveable)) && (
                <DropdownMenuItem onSelect={() => setFlow("pin")}>
                  <Pin /> Pin to dashboard
                </DropdownMenuItem>
              )}
              {noteMenu && (timeSeries || notes?.length > 0) && <DropdownMenuSeparator />}
              {noteMenu && timeSeries && (
                <DropdownMenuItem onSelect={() => noteFlow.onAdd(view.rows[view.rows.length - 1]?.key)}>
                  <MessageSquarePlus /> Add note…
                </DropdownMenuItem>
              )}
              {noteMenu?.onOpen && notes?.length > 0 && (
                <DropdownMenuItem onSelect={noteFlow.onOpen}>
                  <NotebookText /> Notes ({notes.length})
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {state.status === "loading" && !(keepPrevious && result) && <Skeleton className={cn("w-full", fit ? "min-h-24 flex-1" : "h-52")} />}
      {state.status === "error" && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{state.message}</span>
          <Button size="sm" variant="outline" onClick={() => setVersion((v) => v + 1)}>Retry</Button>
        </div>
      )}
      {shown && result.unavailable && (
        <p role="status" className={cn("py-6 text-center text-sm text-muted-foreground", fit && "flex-1")}>{result.reason === "money" ? MONEY_MESSAGE : ACCESS_MESSAGE}</p>
      )}
      {shown && view && view.empty && (
        <div className={cn("flex flex-col items-center gap-2 py-6", fit && "flex-1 justify-center")}>
          <p className="text-center text-sm text-muted-foreground">Nothing in this range.</p>
          <Button size="sm" variant="outline" onClick={() => document.getElementById("reports-range")?.focus()}>Change range</Button>
        </div>
      )}
      {shown && view && !view.empty && (
        <div className={cn(fit && "flex min-h-0 flex-1 flex-col", (state.status !== "ready" || dimmed) && "opacity-60 transition-opacity")}>
          {chart === "number" ? (
            <p className="py-4 text-3xl font-semibold tabular-nums">{formatValue(result.totals?.[valueKey], view.unit, currency)}</p>
          ) : showData ? (
            <div className={cn(fit && "min-h-0 flex-1 overflow-auto")}><ReportTable rows={view.rows} series={view.main} format={view.unit} currency={currency} firstColumn={first} goodWhen={goodWhen} /></div>
          ) : (
            <ReportChart type={type} rows={view.rows} series={chartSeries} format={view.unit} currency={currency} open={open} label={title} marks={placed?.placed} onPickDate={noteFlow && timeSeries ? (row) => noteFlow.onAdd(row.key) : undefined} onOpenNotes={noteFlow?.onOpen} fit={fit} compact={compact} />
          )}
          {footer?.(result)}
          {others.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Also in {others.join(", ")}</p>}
          {placed && placed.outside > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">{placed.outside === 1 ? "1 note is" : `${placed.outside} notes are`} outside this range.</p>
          )}
        </div>
      )}
      {flow && <CardFlows flow={flow} onClose={() => setFlow(null)} title={title} description={description} saved={saved} savedId={savedId} viewChart={chart === "number" ? "number" : showData ? "table" : type} money={isMoney} />}
    </section>
  )
}
