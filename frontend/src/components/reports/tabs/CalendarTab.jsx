import { reportHref } from "../drill.js"
import { Link } from "react-router-dom"

import { ReportCard } from "../ReportCard.jsx"
import { ReportFigures } from "../ReportFigures.jsx"
import { TabLayout } from "./parts.jsx"

const NONE = {}
const FIGURES = [
  { key: "events", label: "Events", format: "number", pick: (r) => r.totals?.events, previous: (r) => r.previousTotals?.events },
  { key: "cancelled", label: "Cancelled", format: "number", goodWhen: "down", pick: (r) => r.totals?.cancelled, previous: (r) => r.previousTotals?.cancelled },
  { key: "fill", label: "Average fill rate", format: "percent", pick: (r) => (r.totals?.averageFill == null ? null : r.totals.averageFill * 100), previous: (r) => (r.previousTotals?.averageFill == null ? null : r.previousTotals.averageFill * 100) },
  { key: "full", label: "Full events", format: "number", pick: (r) => r.totals?.fullEvents, previous: (r) => r.previousTotals?.fullEvents },
]
const insightsLink = (result) => result.meta?.insights && (
  <p className="mt-2 text-sm">
    <Link to={reportHref(result.meta.insights)} className="font-medium underline-offset-4 hover:underline">Open calendar insights</Link>
  </p>
)

export function CalendarTab() {
  return (
    <TabLayout figures={<ReportFigures title="Calendar figures" special="calendar" query={NONE} figures={FIGURES} />}>
      <ReportCard
        title="Events per week"
        special="calendar"
        query={NONE}
        chart="bar"
        allowTypes={["bar", "line", "area"]}
        footer={insightsLink}
      />
      <ReportCard view="calendar.weekday" query={NONE} />
      <ReportCard view="calendar.category" query={NONE} />
      <ReportCard view="calendar.resources" query={NONE} />
    </TabLayout>
  )
}
