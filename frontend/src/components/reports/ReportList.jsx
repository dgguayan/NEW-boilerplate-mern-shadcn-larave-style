import { useEffect, useId, useMemo, useState } from "react"
import { BookmarkPlus, Download, MoreHorizontal, Pin } from "lucide-react"

import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { downloadCsv } from "@/lib/csv.js"
import { cn } from "@/lib/utils"
import { runReport } from "@/api/reports.api"
import { exportLabels, ignoredNote, splitFilters } from "./applied.js"
import { cardConfig, cardSaveBlock } from "./builder.js"
import { CardFlows } from "./CardFlows.jsx"
import { toCsv } from "./csv.js"
import { ACCESS_MESSAGE, MONEY_MESSAGE } from "./messages.js"
import { useReportScope } from "./params.js"
import { readCard } from "./readCard.js"
import { useReport } from "./useReport.js"
import { drawing } from "./views.jsx"

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "report"

/**
 * A table of records from one report: top clients, clients at risk, workload. `rowsOf(result)` picks the list,
 * and each column is `{ header, align?, cell(row, context), csv(row, context) }` where context is `{ currency, meta }`.
 * A card with a `view` (views.jsx) takes the title, rows, columns and notes from it; any prop given here wins.
 * It loads, fails, exports and registers its CSV like a `ReportCard`, and can be saved or pinned the same way.
 */
export function ReportList({ view: viewKey, title: titleProp, description: descriptionProp, special: specialProp, query, rowsOf: rowsProp, columns: columnsProp, rowKey: keyProp, controls, emptyText: emptyProp, footer: footerProp, className, runner = runReport, saveable = true, savedId }) {
  const draw = drawing(viewKey, { title: titleProp, description: descriptionProp, special: specialProp, rowsOf: rowsProp, columns: columnsProp, rowKey: keyProp, emptyText: emptyProp, footer: footerProp })
  const { title, description, special, rowsOf, columns, rowKey, footer } = draw
  const emptyText = draw.emptyText || "Nothing in this range."
  const scope = useReportScope()
  const id = useId()
  const [state, retry, body] = useReport({ special, query, runner })
  const [flow, setFlow] = useState(null)
  const result = state.result
  const meta = result?.meta || {}
  const card = useMemo(() => readCard(result && !result.unavailable ? result : null, { view: viewKey, currency: scope.params.currency, rowsOf }), [result, viewKey, scope.params.currency, rowsOf])
  const { rows, currency, others } = card
  const context = useMemo(() => ({ currency, meta }), [currency, meta])
  const params = scope.params
  // The page's filters this report has no use for: they are named on the card and left out of its download.
  const ignored = useMemo(() => splitFilters({ dataset: body.dataset, measure: body.measure, view: viewKey }, scope.base.filters, scope.catalog).ignored, [body, viewKey, scope.base.filters, scope.catalog])
  const csv = () => toCsv(rows, columns.map((c) => ({ header: c.header, value: (row) => c.csv(row, context) })), {
    title, ...exportLabels({ dataset: body.dataset, view: viewKey }, params, ignored), currency: card.unit === "money" ? currency : null,
  })

  useEffect(() => {
    if (!rows.length || !scope.registry) return undefined
    scope.registry.current.set(id, { title, csv })
    return () => scope.registry.current.delete(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, context, params, ignored, id, scope.registry])

  // What the card would save as a report: its own query as it is on screen (a table), or nothing when the API cannot take it.
  // A list a saved report can draw again is one with a view; without one it has no way to remember its columns.
  const block = savedId || !saveable ? "" : viewKey ? cardSaveBlock({ body, rowsOf, special, view: viewKey }) : "no view"
  const saved = savedId || block || !saveable ? null : cardConfig({ body, chart: "table", view: viewKey })
  return (
    <section className={cn("flex min-w-0 flex-col rounded-xl border bg-card p-4", className)} aria-label={title} aria-busy={state.status === "loading"}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{title}</h2>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {controls}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`Options for ${title}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!rows.length} onSelect={() => downloadCsv(`${slug(title)}.csv`, csv())}>
                <Download /> Download CSV
              </DropdownMenuItem>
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
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {state.status === "loading" && <Skeleton className="h-52 w-full" />}
      {state.status === "error" && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{state.message}</span>
          <Button size="sm" variant="outline" onClick={retry}>Retry</Button>
        </div>
      )}
      {state.status === "ready" && result.unavailable && (
        <p role="status" className="py-6 text-center text-sm text-muted-foreground">{result.reason === "money" ? MONEY_MESSAGE : ACCESS_MESSAGE}</p>
      )}
      {state.status === "ready" && !result.unavailable && rows.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">{emptyText}</p>}
      {state.status === "ready" && !result.unavailable && rows.length > 0 && (
        <>
          <div className="max-h-96 overflow-y-auto">
          <Table>
            <TableHeader>
              <TableRow>
                {columns.map((c) => <TableHead key={c.header} className={c.align === "right" ? "text-right" : undefined}>{c.header}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, index) => (
                <TableRow key={rowKey(row, index)}>
                  {columns.map((c) => <TableCell key={c.header} className={c.align === "right" ? "text-right tabular-nums" : undefined}>{c.cell(row, context)}</TableCell>)}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
          {footer?.(result)}
          {others.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Also in {others.join(", ")}</p>}
        </>
      )}
      {ignored.length > 0 && !result?.unavailable && <p className="mt-2 text-xs text-muted-foreground">{ignoredNote(ignored)}</p>}
      {flow && <CardFlows flow={flow} onClose={() => setFlow(null)} title={title} description={description} saved={saved} savedId={savedId} viewChart="table" money={Boolean(meta.currency || meta.currencies?.length)} />}
    </section>
  )
}
