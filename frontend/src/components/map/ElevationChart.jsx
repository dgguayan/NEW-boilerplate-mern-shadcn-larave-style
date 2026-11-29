import { useId, useMemo, useState } from "react"

import { formatDistance } from "./lib/geo"
import { profileStats } from "./lib/elevation"

/**
 * Elevation along a route: one series, a 2px line over a ~10% wash, a recessive baseline, the
 * lowest and highest points labelled, and a hover/focus readout. A table of the same numbers
 * sits behind "Show values".
 */
export function ElevationChart({ samples, units }) {
  const [hover, setHover] = useState(null)
  const [table, setTable] = useState(false)
  const gradientId = useId()
  const W = 320
  const H = 110
  const pad = { l: 34, r: 6, t: 8, b: 18 }
  const stats = useMemo(() => profileStats(samples), [samples])
  const total = samples.at(-1).distance
  const lo = Math.floor(stats.min / 10) * 10
  const hi = Math.max(lo + 10, Math.ceil(stats.max / 10) * 10)
  const x = (d) => pad.l + (d / total) * (W - pad.l - pad.r)
  const y = (e) => pad.t + (1 - (e - lo) / (hi - lo)) * (H - pad.t - pad.b)
  const line = samples.map((s, i) => `${i ? "L" : "M"}${x(s.distance).toFixed(1)},${y(s.elevation).toFixed(1)}`).join("")
  const area = `${line}L${x(total)},${H - pad.b}L${x(0)},${H - pad.b}Z`
  const elev = (m) => (units === "imperial" ? `${Math.round(m * 3.28084)} ft` : `${Math.round(m)} m`)
  const maxIdx = samples.findIndex((s) => s.elevation === stats.max)

  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const d = (((e.clientX - rect.left) / rect.width) * W - pad.l) / (W - pad.l - pad.r)
    const i = Math.round(Math.max(0, Math.min(1, d)) * (samples.length - 1))
    setHover(i)
  }

  return (
    <figure className="space-y-1">
      <figcaption className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
        <span>
          Climb {elev(stats.gain)} · descent {elev(stats.loss)}
        </span>
        <span>
          {elev(stats.min)} – {elev(stats.max)}
        </span>
      </figcaption>
      {table ? (
        <div className="max-h-40 overflow-y-auto rounded border text-xs">
          <table className="w-full">
            <thead>
              <tr className="text-muted-foreground">
                <th className="px-2 py-1 text-left font-medium">Distance</th>
                <th className="px-2 py-1 text-right font-medium">Elevation</th>
              </tr>
            </thead>
            <tbody>
              {samples.filter((_, i) => i % 5 === 0 || i === samples.length - 1).map((s) => (
                <tr key={s.distance} className="border-t">
                  <td className="px-2 py-0.5 tabular-nums">{formatDistance(s.distance, units)}</td>
                  <td className="px-2 py-0.5 text-right tabular-nums">{elev(s.elevation)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full touch-none"
          role="img"
          aria-label={`Elevation profile: from ${elev(samples[0].elevation)} to ${elev(samples.at(-1).elevation)}, highest ${elev(stats.max)}`}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--chart-1)" stopOpacity="0.14" />
              <stop offset="1" stopColor="var(--chart-1)" stopOpacity="0.04" />
            </linearGradient>
          </defs>
          {[lo, hi].map((v) => (
            <g key={v}>
              <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
              <text x={pad.l - 4} y={y(v) + 3} textAnchor="end" className="fill-muted-foreground text-[9px]">
                {elev(v)}
              </text>
            </g>
          ))}
          <path d={area} fill={`url(#${gradientId})`} />
          <path d={line} fill="none" stroke="var(--chart-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(samples[maxIdx].distance)} cy={y(stats.max)} r="4" fill="var(--chart-1)" stroke="var(--background)" strokeWidth="2" />
          <text x={W - pad.r} y={H - 4} textAnchor="end" className="fill-muted-foreground text-[9px]">
            {formatDistance(total, units)}
          </text>
          <text x={pad.l} y={H - 4} className="fill-muted-foreground text-[9px]">
            0
          </text>
          {hover != null && (
            <g>
              <line x1={x(samples[hover].distance)} x2={x(samples[hover].distance)} y1={pad.t} y2={H - pad.b} stroke="var(--muted-foreground)" strokeWidth="1" />
              <circle cx={x(samples[hover].distance)} cy={y(samples[hover].elevation)} r="4" fill="var(--chart-1)" stroke="var(--background)" strokeWidth="2" />
            </g>
          )}
        </svg>
      )}
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground tabular-nums" aria-live="polite">
          {hover != null ? `${formatDistance(samples[hover].distance, units)}: ${elev(samples[hover].elevation)}` : "Point at the chart for values"}
        </span>
        <button type="button" className="font-medium underline-offset-4 hover:underline" onClick={() => setTable((t) => !t)}>
          {table ? "Show chart" : "Show values"}
        </button>
      </div>
    </figure>
  )
}
