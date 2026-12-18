import { useMemo, useState } from "react"

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { cn } from "@/lib/utils"
import { ACCESS_MESSAGE, MONEY_MESSAGE } from "./messages.js"
import { ReportChart } from "./ReportChart.jsx"
import { ReportTable } from "./ReportTable.jsx"
import { asOfText, storedCard, storedCurrencies, storedLayout } from "./stored.js"

const SHORTENED = "This list is shortened: only the first rows were kept."

/**
 * One stored report (a snapshot or a shared copy), read-only. It draws from what was stored and goes nowhere: no link, no menu, no filter,
 * no export, no notes. Money is shown in one currency at a time; with several, a picker chooses which. `asOf` says it shows figures as of
 * the day the snapshot was taken, with `takenAt`.
 */
export function StoredCard({ view, chart, title, result, unavailable, asOf, takenAt, zone, range, className }) {
  const [picked, setPicked] = useState("")
  const card = useMemo(() => storedCard({ view, chart, title, result, unavailable, currency: picked, asOf }), [view, chart, title, result, unavailable, picked, asOf])
  const currencies = storedCurrencies(card)
  const series = card.kind === "chart" && card.compared && !["donut", "funnel"].includes(card.type) ? [...card.series, { key: "previous", label: "Previous period" }] : card.series

  return (
    <section className={cn("flex min-w-0 flex-col rounded-xl border bg-card p-4", className)} aria-label={card.title}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{card.title}</h2>
          {card.description && <p className="text-xs text-muted-foreground">{card.description}</p>}
          {asOf && <p className="text-xs text-muted-foreground">{asOfText(takenAt, zone)}</p>}
          {!asOf && range?.label && <p className="text-xs text-muted-foreground">{range.label}</p>}
        </div>
        {currencies.length > 1 && (
          <Select value={card.currency || ""} onValueChange={setPicked}>
            <SelectTrigger size="sm" className="w-[4.5rem] shrink-0" aria-label={`Currency for ${card.title}`}><SelectValue /></SelectTrigger>
            <SelectContent>{currencies.map((code) => <SelectItem key={code} value={code}>{code}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </div>

      {card.kind === "unavailable" && <p role="status" className="py-6 text-center text-sm text-muted-foreground">{card.reason === "money" ? MONEY_MESSAGE : ACCESS_MESSAGE}</p>}
      {card.kind === "empty" && <p className="py-6 text-center text-sm text-muted-foreground">{card.emptyText || "Nothing in this range."}</p>}
      {card.kind === "number" && <p className="py-4 text-3xl font-semibold tabular-nums">{card.headline}</p>}
      {card.kind === "chart" && <ReportChart type={card.type} rows={card.rows} series={series} format={card.unit} currency={card.currency} label={card.title} />}
      {card.kind === "table" && <ReportTable rows={card.rows} series={card.series} format={card.unit} currency={card.currency} firstColumn={card.firstColumn} goodWhen={card.goodWhen} />}
      {card.kind === "list" && (
        <div className="max-h-96 overflow-y-auto">
          <Table>
            <TableHeader>
              <TableRow>{card.columns.map((c) => <TableHead key={c.header} className={c.align === "right" ? "text-right" : undefined}>{c.header}</TableHead>)}</TableRow>
            </TableHeader>
            <TableBody>
              {card.rows.map((row, index) => (
                <TableRow key={card.rowKey(row, index)}>
                  {card.columns.map((c) => <TableCell key={c.header} className={c.align === "right" ? "text-right tabular-nums" : undefined}>{c.cell(row, card.context)}</TableCell>)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {["chart", "table", "list", "number"].includes(card.kind) && (
        <>
          {card.footer?.(card.result)}
          {card.others.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Also in {card.others.join(", ")}</p>}
          {card.shortened && <p className="mt-2 text-xs text-muted-foreground">{SHORTENED}</p>}
        </>
      )}
    </section>
  )
}

/**
 * What was stored for a report or a dashboard: `data` is `{ kind: "report", chart, view?, asOf?, result }` or `{ kind: "dashboard", widgets }`
 * (each widget with its place, `chart`, `title`, `view?`, `asOf?` and `result`, or `unavailable`). A dashboard is laid out like its source
 * on wide screens and stacked on a phone.
 */
export function StoredView({ data, name, takenAt, zone }) {
  if (data?.kind === "dashboard") {
    const widgets = storedLayout(data.widgets)
    return (
      <div className="grid gap-4 lg:grid-cols-12">
        {widgets.map((w, index) => (
          <StoredCard
            key={w.id ?? index} view={w.view} chart={w.chart} title={w.title} result={w.result} unavailable={w.unavailable ? w.reason : undefined} asOf={w.asOf} range={w.range} takenAt={takenAt} zone={zone}
            className={SPAN[w.span]}
          />
        ))}
        {widgets.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground lg:col-span-12">Nothing was kept in this dashboard.</p>}
      </div>
    )
  }
  return <StoredCard view={data?.view} chart={data?.chart} title={name} result={data?.result} asOf={data?.asOf} takenAt={takenAt} zone={zone} />
}

// Whole class names, so the styles are built: the width of a widget at `lg` and wider, one to twelve columns.
const SPAN = {
  1: "lg:col-span-1", 2: "lg:col-span-2", 3: "lg:col-span-3", 4: "lg:col-span-4", 5: "lg:col-span-5", 6: "lg:col-span-6",
  7: "lg:col-span-7", 8: "lg:col-span-8", 9: "lg:col-span-9", 10: "lg:col-span-10", 11: "lg:col-span-11", 12: "lg:col-span-12",
}
