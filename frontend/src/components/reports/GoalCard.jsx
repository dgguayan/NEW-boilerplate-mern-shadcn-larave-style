import { useEffect, useState } from "react"
import { CircleCheck, CircleDashed, MoreHorizontal, Pencil, TrendingDown, TrendingUp, Trash2 } from "lucide-react"
import { Line, LineChart } from "recharts"

import { getGoal, wasCancelled } from "@/api/reports.api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ChartContainer } from "@/components/ui/chart"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { amountText, barWidth, PERIODS, periodLabel, sparkRows, STATUS, statusDetail, zoneNote } from "./goalView.js"

const ICON = { reached: CircleCheck, onTrack: TrendingUp, behind: TrendingDown }
const TONE = { good: "border-transparent bg-emerald-500/10 text-emerald-700 dark:text-emerald-400", bad: "border-transparent bg-destructive/10 text-destructive" }
const BAR = { good: "bg-emerald-600 dark:bg-emerald-500", bad: "bg-destructive" }
const sparkConfig = { value: { label: "Value", color: "var(--chart-1)" } }

/** The past periods of one goal, loaded on their own so the row does not wait for them. Nothing is drawn if they don't load. */
function PastPeriods({ goal }) {
  const [rows, setRows] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    getGoal(goal.id, { signal: controller.signal })
      .then((out) => setRows(sparkRows(out.history, goal.period, goal.timeZone)))
      .catch((err) => { if (!wasCancelled(err)) setRows([]) })
    return () => controller.abort()
  }, [goal.id, goal.period, goal.timeZone, goal.target, goal.updatedAt])
  if (rows === null) return <Skeleton className="h-8 w-full" aria-label="Loading past periods" />
  if (rows.length < 2) return null
  const label = `Past ${rows.length} ${goal.period === "quarter" ? "quarters" : `${goal.period}s`}: ${rows.map((r) => `${r.label} ${r.value}`).join(", ")}`
  return (
    <div role="img" aria-label={label}>
      <ChartContainer config={sparkConfig} className="aspect-auto h-8 w-full">
        <LineChart data={rows}>
          <Line dataKey="value" type="monotone" stroke="var(--color-value)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
        </LineChart>
      </ChartContainer>
    </div>
  )
}

/**
 * One goal: its period, the value against the target, a status badge (with words, not only a colour), a progress bar and the past periods.
 * `item` is an entry of `GET /reports/goals`: `{ goal, current, error }`. `current` is null when the figure could not be measured.
 */
export function GoalCard({ item, zone, onEdit, onDelete }) {
  const { goal, current, error } = item
  const status = current ? STATUS[current.status] : null
  const Icon = current ? ICON[current.status] : CircleDashed
  const note = zoneNote(goal.timeZone, zone)
  const period = PERIODS.find((p) => p.value === goal.period)?.label.toLowerCase() || goal.period

  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4" aria-label={`Goal: ${goal.name}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words text-sm font-semibold">{goal.name}</h3>
          <p className="text-xs text-muted-foreground">
            {current ? periodLabel(goal.period, current.periodStart, goal.timeZone) : `This ${period}`}{note ? ` · ${note}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {status && (
            <Badge variant="outline" className={cn("gap-1", TONE[status.tone])}>
              <Icon className="size-3" aria-hidden="true" />{status.label}
            </Badge>
          )}
          {goal.canEdit && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`Actions for ${goal.name}`}><MoreHorizontal aria-hidden="true" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => onEdit(goal)}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => onDelete(goal)}><Trash2 aria-hidden="true" /> Delete</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {current ? (
        <>
          <p className="text-lg font-semibold tabular-nums">{amountText(current, goal.target)}</p>
          <div
            role="progressbar" aria-label={`${goal.name} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(barWidth(current.pct))}
            aria-valuetext={`${Math.round(current.pct)}% of the target`} className="h-2 overflow-hidden rounded-full bg-muted"
          >
            <div className={cn("h-full rounded-full", BAR[status.tone])} style={{ width: `${barWidth(current.pct)}%` }} />
          </div>
          <p className="text-xs text-muted-foreground">{statusDetail(current, period)}</p>
          <PastPeriods goal={goal} />
        </>
      ) : (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error || "Couldn’t measure this goal."}</p>
      )}
    </section>
  )
}
