import { reportHref } from "./drill.js"
import { Link } from "react-router-dom"

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { cn } from "@/lib/utils"
import { changeTone, formatChange, formatValue } from "./format.js"

const tone = { good: "text-emerald-700 dark:text-emerald-400", bad: "text-destructive", neutral: "text-muted-foreground" }

/** The numbers behind a chart. `series` is `[{ key, label }]`; a row's name links to where its records are listed, and a
 * series' figure to its own (a split, or a row whose figures count different records). */
export function ReportTable({ rows, series, format, currency, firstColumn = "Group", goodWhen = "up" }) {
  const compared = series.length === 1 && rows.some((row) => row.previous !== null && row.previous !== undefined)
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{firstColumn}</TableHead>
          {series.map((s) => <TableHead key={s.key} className="text-right">{s.label}</TableHead>)}
          {compared && <TableHead className="text-right">Previous</TableHead>}
          {compared && <TableHead className="text-right">Change</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <TableCell>
              {row.drill ? <Link to={reportHref(row.drill)} className="font-medium underline-offset-4 hover:underline">{row.label}</Link> : row.label}
            </TableCell>
            {series.map((s) => <TableCell key={s.key} className="text-right tabular-nums">{row.drills?.[s.key] && row[s.key]
              ? <Link to={reportHref(row.drills[s.key])} className="underline-offset-4 hover:underline">{formatValue(row[s.key], s.format || format, currency)}</Link>
              : formatValue(row[s.key], s.format || format, currency)}</TableCell>)}
            {compared && <TableCell className="text-right tabular-nums">{formatValue(row.previous, format, currency)}</TableCell>}
            {compared && (
              <TableCell className={cn("text-right tabular-nums", tone[changeTone(row.change, goodWhen)])}>
                {formatChange(row[series[0].key], row.previous)}
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
