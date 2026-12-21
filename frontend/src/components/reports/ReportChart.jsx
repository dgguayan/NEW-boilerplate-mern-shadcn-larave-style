import { reportHref } from "./drill.js"
import { Link } from "react-router-dom"
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Funnel, FunnelChart, LabelList, Line, LineChart, Pie, PieChart, Rectangle, ReferenceLine, XAxis, YAxis } from "recharts"

import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { cn } from "@/lib/utils"
import { formatValue, linkOf } from "./format.js"
import { DateTick, NoteMarker } from "./NoteMarkers.jsx"

// Colours come from the theme's chart tokens only; the sixth group onwards reuses them.
const colour = (index) => `var(--chart-${(index % 5) + 1})`
const short = (n) => (Math.abs(n) >= 1000 ? `${Math.round(n / 1000)}k` : n)

/** A bar a keyboard can reach: Enter opens the records of its group and series, the label says what it is. */
function openable(open, series, name) {
  return function Mark(props) {
    const row = props.payload
    const link = linkOf(row, series)
    const label = `${row?.label}: ${name(row)}`
    return (
      <Rectangle
        {...props}
        tabIndex={link ? 0 : -1}
        aria-label={label}
        className={link ? "cursor-pointer" : undefined}
        onKeyDown={(event) => { if (event.key === "Enter" && link) open(link) }}
      />
    )
  }
}

// A bar chart; a series marked `line` (the net change, say) is drawn over the stacked bars as a line.
function Bars({ lines, children, ...rest }) {
  return lines.length ? <ComposedChart {...rest}>{children}</ComposedChart> : <BarChart {...rest}>{children}</BarChart>
}

/**
 * Draws report rows. `rows` come from `tableOf`/`pivot`, `series` is `[{ key, label }]`, `type` is one of
 * bar, stackedBar, line, area, donut or funnel. Clicking a mark calls `open(link)`. `marks` are chart notes
 * placed on time buckets: `[{ key, label, notes }]`, drawn on line, area and bar charts. With `onPickDate(row)` each date label on the
 * axis is a button that starts a note on that day; `onOpenNotes` is what a click on a note's flag does.
 */
export function ReportChart({ type, rows, series, format, currency, open, label, marks = [], onPickDate, onOpenNotes, fit = false, compact = false }) {
  // On a dashboard (`fit`) the chart takes the height its widget has; elsewhere it keeps its fixed size. A short widget
  // (`compact`) drops the legend, the value axis and the grid and keeps the date labels, so the marks stay readable.
  const donutSize = fit ? "min-h-20 flex-1" : "h-52"
  const plotSize = fit ? "min-h-20 flex-1" : "h-56"
  const config = Object.fromEntries(series.map((s, i) => [s.key, { label: s.label, color: colour(i) }]))
  const money = (value) => formatValue(value, format, currency)
  const tooltip = <ChartTooltipContent formatter={(value, name) => <span className="tabular-nums">{config[name]?.label || name}: {money(value)}</span>} />
  const hasLegend = series.length > 1 && !compact
  const legend = hasLegend && <ChartLegend content={<ChartLegendContent />} />
  const describe = (s) => (row) => (series.length > 1 ? `${s.label} ${money(row?.[s.key])}` : money(row?.[s.key]))
  const byRow = (state) => {
    const row = rows[Number(state?.activeTooltipIndex)]
    if (row?.drill) open(row.drill)
  }

  if (type === "donut" || type === "funnel") {
    const data = rows.filter((row) => row.value > 0).map((row, i) => ({ ...row, fill: colour(i) }))
    return (
      <div className={cn("flex flex-col gap-3", fit && "min-h-0 flex-1")}>
        <ChartContainer config={{ value: { label } }} className={cn("aspect-auto w-full", donutSize)}>
          {type === "donut" ? (
            <PieChart accessibilityLayer>
              <ChartTooltip content={<ChartTooltipContent hideLabel nameKey="label" formatter={(value, name) => <span className="tabular-nums">{name}: {money(value)}</span>} />} />
              <Pie data={data} dataKey="value" nameKey="label" innerRadius={fit ? "55%" : 48} outerRadius={fit ? "85%" : 80} strokeWidth={2} onClick={(slice) => slice?.payload?.drill && open(slice.payload.drill)}>
                {data.map((row) => <Cell key={row.key} fill={row.fill} className={row.drill ? "cursor-pointer" : undefined} />)}
              </Pie>
            </PieChart>
          ) : (
            <FunnelChart accessibilityLayer margin={{ right: 96 }}>
              <ChartTooltip content={<ChartTooltipContent hideLabel nameKey="label" formatter={(value, name) => <span className="tabular-nums">{name}: {money(value)}</span>} />} />
              <Funnel data={data} dataKey="value" nameKey="label" isAnimationActive={false} onClick={(item) => item?.payload?.drill && open(item.payload.drill)}>
                <LabelList position="right" dataKey="label" className="fill-foreground" stroke="none" />
              </Funnel>
            </FunnelChart>
          )}
        </ChartContainer>
        {!compact && <ul className={cn("flex flex-wrap gap-x-4 gap-y-1 text-xs", fit && "max-h-16 shrink-0 overflow-y-auto")}>
          {data.map((row) => (
            <li key={row.key} className="flex items-center gap-1.5">
              <span className="size-2 rounded-[2px]" style={{ background: row.fill }} aria-hidden="true" />
              {row.drill ? <Link to={reportHref(row.drill)} className="font-medium underline-offset-4 hover:underline">{row.label}</Link> : row.label}
              <span className="tabular-nums text-muted-foreground">{money(row.value)}</span>
            </li>
          ))}
        </ul>}
      </div>
    )
  }

  const axes = (
    <>
      {!compact && <CartesianGrid vertical={false} />}
      <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={16} tick={onPickDate ? <DateTick rows={rows} onPick={onPickDate} /> : undefined} />
      <YAxis hide={compact} width={52} tickLine={false} axisLine={false} tickFormatter={format === "money" ? short : undefined} allowDecimals={false} />
      <ChartTooltip content={tooltip} />
      {legend}
      {marks.map((m) => <ReferenceLine key={m.key} x={m.label} stroke="var(--chart-4)" strokeDasharray="3 3" label={<NoteMarker notes={m.notes} onOpen={onOpenNotes} />} />)}
    </>
  )
  const common = { data: rows, margin: { right: 8, bottom: 4, left: 0 }, accessibilityLayer: true }

  return (
    <ChartContainer config={config} className={cn("aspect-auto w-full", plotSize)}>
      {type === "line" ? (
        <LineChart {...common} onClick={byRow}>
          {axes}
          {series.map((s, i) => <Line key={s.key} dataKey={s.key} type="monotone" stroke={colour(i)} strokeWidth={2} strokeDasharray={s.key === "previous" ? "4 3" : undefined} dot={rows.length < 25} isAnimationActive={false} />)}
        </LineChart>
      ) : type === "area" ? (
        <AreaChart {...common} onClick={byRow}>
          {axes}
          {series.map((s, i) => <Area key={s.key} dataKey={s.key} type="monotone" stroke={colour(i)} fill={colour(i)} fillOpacity={s.key === "previous" ? 0.05 : 0.2} strokeDasharray={s.key === "previous" ? "4 3" : undefined} isAnimationActive={false} />)}
        </AreaChart>
      ) : (
        <Bars {...common} lines={type === "stackedBar" ? series.filter((s) => s.line) : []}>
          {axes}
          {series.map((s, i) => !(type === "stackedBar" && s.line) && (
            <Bar
              key={s.key}
              dataKey={s.key}
              fill={colour(i)}
              fillOpacity={s.key === "previous" ? 0.4 : 1}
              stackId={type === "stackedBar" ? "stack" : undefined}
              radius={type === "stackedBar" ? 0 : [3, 3, 0, 0]}
              shape={openable(open, s, describe(s))}
              onClick={(bar) => { const link = linkOf(bar?.payload, s); if (link) open(link) }}
              isAnimationActive={false}
            />
          ))}
          {series.map((s, i) => type === "stackedBar" && s.line && <Line key={s.key} dataKey={s.key} type="monotone" stroke={colour(i)} strokeWidth={2} dot={rows.length < 25} isAnimationActive={false} />)}
        </Bars>
      )}
    </ChartContainer>
  )
}
