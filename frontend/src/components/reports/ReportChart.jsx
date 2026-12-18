import { reportHref } from "./drill.js"
import { Link } from "react-router-dom"
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Funnel, FunnelChart, LabelList, Line, LineChart, Pie, PieChart, Rectangle, ReferenceLine, XAxis, YAxis } from "recharts"

import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { formatValue } from "./format.js"

// Colours come from the theme's chart tokens only; the sixth group onwards reuses them.
const colour = (index) => `var(--chart-${(index % 5) + 1})`
const short = (n) => (Math.abs(n) >= 1000 ? `${Math.round(n / 1000)}k` : n)

/** A bar a keyboard can reach: Enter opens the group's records, the label says what it is. */
function openable(open, name) {
  return function Mark(props) {
    const row = props.payload
    const label = `${row?.label}: ${name(row)}`
    return (
      <Rectangle
        {...props}
        tabIndex={row?.drill ? 0 : -1}
        aria-label={label}
        className={row?.drill ? "cursor-pointer" : undefined}
        onKeyDown={(event) => { if (event.key === "Enter" && row?.drill) open(row) }}
      />
    )
  }
}

// A note on a time series: a small flag at the top of a dashed line. The browser's own tooltip names author, date and text,
// and the same notes are listed under the chart for people who cannot hover.
function NoteMarker({ viewBox, notes }) {
  const text = notes.map((n) => `${String(n.date).slice(0, 10)}, ${n.createdByName || "Someone"}: ${n.text}`).join("\n")
  const x = viewBox?.x ?? 0
  const y = viewBox?.y ?? 0
  return (
    <g tabIndex={0} role="img" aria-label={`${notes.length === 1 ? "Note" : `${notes.length} notes`}: ${text}`} className="cursor-help outline-none focus-visible:[&>circle]:stroke-ring">
      <title>{text}</title>
      <circle cx={x} cy={y + 6} r={6} fill="var(--chart-4)" stroke="var(--background)" strokeWidth={1.5} />
      <text x={x} y={y + 9.5} textAnchor="middle" fontSize={9} fontWeight={700} fill="var(--background)" pointerEvents="none">{notes.length > 1 ? notes.length : "i"}</text>
    </g>
  )
}

// A bar chart; a series marked `line` (the net change, say) is drawn over the stacked bars as a line.
function Bars({ lines, children, ...rest }) {
  return lines.length ? <ComposedChart {...rest}>{children}</ComposedChart> : <BarChart {...rest}>{children}</BarChart>
}

/**
 * Draws report rows. `rows` come from `tableOf`/`pivot`, `series` is `[{ key, label }]`, `type` is one of
 * bar, stackedBar, line, area, donut or funnel. Clicking a mark calls `open(row)`. `marks` are chart notes
 * placed on time buckets: `[{ key, label, notes }]`, drawn on line, area and bar charts.
 */
export function ReportChart({ type, rows, series, format, currency, open, label, marks = [] }) {
  const config = Object.fromEntries(series.map((s, i) => [s.key, { label: s.label, color: colour(i) }]))
  const money = (value) => formatValue(value, format, currency)
  const tooltip = <ChartTooltipContent formatter={(value, name) => <span className="tabular-nums">{config[name]?.label || name}: {money(value)}</span>} />
  const hasLegend = series.length > 1
  const legend = hasLegend && <ChartLegend content={<ChartLegendContent />} />
  const describe = (row) => money(row?.[series[0].key])
  const byRow = (state) => {
    const row = rows[Number(state?.activeTooltipIndex)]
    if (row?.drill) open(row)
  }

  if (type === "donut" || type === "funnel") {
    const data = rows.filter((row) => row.value > 0).map((row, i) => ({ ...row, fill: colour(i) }))
    return (
      <div className="flex flex-col gap-3">
        <ChartContainer config={{ value: { label } }} className="aspect-auto h-52 w-full">
          {type === "donut" ? (
            <PieChart accessibilityLayer>
              <ChartTooltip content={<ChartTooltipContent hideLabel nameKey="label" formatter={(value, name) => <span className="tabular-nums">{name}: {money(value)}</span>} />} />
              <Pie data={data} dataKey="value" nameKey="label" innerRadius={48} outerRadius={80} strokeWidth={2} onClick={(slice) => slice?.payload?.drill && open(slice.payload)}>
                {data.map((row) => <Cell key={row.key} fill={row.fill} className={row.drill ? "cursor-pointer" : undefined} />)}
              </Pie>
            </PieChart>
          ) : (
            <FunnelChart accessibilityLayer margin={{ right: 96 }}>
              <ChartTooltip content={<ChartTooltipContent hideLabel nameKey="label" formatter={(value, name) => <span className="tabular-nums">{name}: {money(value)}</span>} />} />
              <Funnel data={data} dataKey="value" nameKey="label" isAnimationActive={false} onClick={(item) => item?.payload?.drill && open(item.payload)}>
                <LabelList position="right" dataKey="label" className="fill-foreground" stroke="none" />
              </Funnel>
            </FunnelChart>
          )}
        </ChartContainer>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {data.map((row) => (
            <li key={row.key} className="flex items-center gap-1.5">
              <span className="size-2 rounded-[2px]" style={{ background: row.fill }} aria-hidden="true" />
              {row.drill ? <Link to={reportHref(row.drill)} className="font-medium underline-offset-4 hover:underline">{row.label}</Link> : row.label}
              <span className="tabular-nums text-muted-foreground">{money(row.value)}</span>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  const axes = (
    <>
      <CartesianGrid vertical={false} />
      <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={16} />
      <YAxis width={52} tickLine={false} axisLine={false} tickFormatter={format === "money" ? short : undefined} allowDecimals={false} />
      <ChartTooltip content={tooltip} />
      {legend}
      {marks.map((m) => <ReferenceLine key={m.key} x={m.label} stroke="var(--chart-4)" strokeDasharray="3 3" label={<NoteMarker notes={m.notes} />} />)}
    </>
  )
  const common = { data: rows, margin: { right: 8, bottom: 4, left: 0 }, accessibilityLayer: true }

  return (
    <ChartContainer config={config} className="aspect-auto h-56 w-full">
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
              shape={openable(open, describe)}
              onClick={(bar) => bar?.payload?.drill && open(bar.payload)}
              isAnimationActive={false}
            />
          ))}
          {series.map((s, i) => type === "stackedBar" && s.line && <Line key={s.key} dataKey={s.key} type="monotone" stroke={colour(i)} strokeWidth={2} dot={rows.length < 25} isAnimationActive={false} />)}
        </Bars>
      )}
    </ChartContainer>
  )
}
