import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { KpiCard } from "./KpiCard.jsx"
import { useReport } from "./useReport.js"
import { useReportScope } from "./params.js"
import { ignoredNote, splitFilters } from "./applied.js"
import { currencyOf } from "./readCard.js"

/**
 * A row of headline figures drawn from one report. Each figure is `{ key, label, format, pick(result), previous?(result),
 * goodWhen?, money? }`; the number is read from the result (`pick`) and set against the comparison period when
 * the page has one. A money figure is left out for a viewer who cannot see money.
 */
export function ReportFigures({ title, special, query, figures, className }) {
  const { seesMoney, base, catalog } = useReportScope()
  const { ignored } = splitFilters({ dataset: special }, base.filters, catalog)
  const [state, retry] = useReport({ special, query })
  const shown = figures.filter((figure) => seesMoney || !figure.money)
  const grid = cn("grid grid-cols-2 gap-3", shown.length >= 4 ? "lg:grid-cols-4" : shown.length === 3 ? "lg:grid-cols-3" : "lg:grid-cols-2", className)

  if (state.status === "loading") {
    return <div className={grid} aria-busy="true">{shown.map((figure) => <Skeleton key={figure.key} className="h-24 w-full" />)}</div>
  }
  if (state.status === "error") {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <span>{state.message}</span>
        <Button size="sm" variant="outline" onClick={retry}>Retry</Button>
      </div>
    )
  }
  const { result } = state
  const currency = currencyOf(result.meta)
  return (
    <div role="group" aria-label={title}>
      <div className={grid}>
        {shown.map((figure) => (
          <KpiCard
            key={figure.key}
            goodWhen={figure.goodWhen}
            kpi={{
              key: figure.key,
              label: figure.label,
              format: figure.format,
              currency,
              value: figure.pick(result) ?? null,
              previous: figure.previous?.(result) ?? null,
              // Where its records are: the report knows, as it depends on the range and the filters.
              drill: result.drills?.[figure.key] || null,
            }}
          />
        ))}
      </div>
      {ignored.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{ignoredNote(ignored)}</p>}
    </div>
  )
}
