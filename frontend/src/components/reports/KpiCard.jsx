import { reportHref } from "./drill.js"
import { Link } from "react-router-dom"
import { Line, LineChart } from "recharts"

import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ChartContainer } from "@/components/ui/chart"
import { cn } from "@/lib/utils"
import { changeTone, formatChange, formatValue } from "./format.js"

const tone = {
  good: "text-emerald-700 dark:text-emerald-400",
  bad: "text-destructive",
  neutral: "text-muted-foreground",
}
const sparkConfig = { value: { label: "Trend", color: "var(--chart-1)" } }

/**
 * One headline figure: the value, how it moved against the comparison period and a small trend line.
 * `kpi` is an entry of `GET /reports/overview`; one that couldn’t be read (`failed`) says so in its place. A figure for "right now" has no previous value or trend.
 */
export function KpiCard({ kpi, goodWhen = "up" }) {
  const change = formatChange(kpi.value, kpi.previous)
  const direction = kpi.previous && kpi.value !== null ? ((kpi.value - kpi.previous) / Math.abs(kpi.previous)) * 100 : null
  const spark = (kpi.spark || []).map((value, index) => ({ index, value }))
  return (
    <Card className="@container/card py-3">
      <CardHeader className="px-3">
        <CardDescription>
          {kpi.drill ? <Link to={reportHref(kpi.drill)} className="font-medium underline-offset-4 hover:underline">{kpi.label}</Link> : kpi.label}
        </CardDescription>
        <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{formatValue(kpi.value, kpi.format, kpi.currency)}</CardTitle>
        {spark.length > 1 && (
          <CardAction className="w-16" aria-hidden="true">
            <ChartContainer config={sparkConfig} className="aspect-auto h-8 w-full">
              <LineChart data={spark}>
                <Line dataKey="value" type="monotone" stroke="var(--color-value)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
              </LineChart>
            </ChartContainer>
          </CardAction>
        )}
        {kpi.failed ? <p role="status" className="text-xs text-destructive">Couldn’t load this figure.</p> : (
        <p className={cn("text-xs tabular-nums", tone[changeTone(direction, goodWhen)])}>
          {change}
          {change !== "—" && <span className="text-muted-foreground"> vs {formatValue(kpi.previous, kpi.format, kpi.currency)}</span>}
        </p>
        )}
      </CardHeader>
    </Card>
  )
}
