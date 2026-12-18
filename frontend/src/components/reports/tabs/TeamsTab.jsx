import { Status } from "@/components/teams/shared.jsx"
import { ReportCard } from "../ReportCard.jsx"
import { ReportList } from "../ReportList.jsx"
import { label } from "@/components/clients/format.js"
import { RecordLink, TabLayout } from "./parts.jsx"

const COMPLETED_QUERY = { dataset: "teamTasks", measure: "count", dateField: "completedAt", interval: "week", filters: { status: "completed" } }
const COMPLETED_SERIES = [{ key: "value", label: "Tasks completed" }]
const STATUS_QUERY = { dataset: "teamTasks", measure: "count", groupBy: ["team", "status"] }
const OVERDUE_QUERY = { dataset: "teamTasks", measure: "count", groupBy: ["team"], dateField: "dueAt", filters: { overdue: true } }
const NONE = {}

const rows = (result) => result.rows || []
const WORKLOAD_COLUMNS = [
  { header: "Member", cell: (row) => <RecordLink to={row.drill}>{row.label}</RecordLink>, csv: (row) => row.label },
  { header: "Availability", cell: (row) => (row.availability ? <Status value={row.availability} /> : "—"), csv: (row) => (row.availability ? label(row.availability) : "") },
  { header: "Open", align: "right", cell: (row) => row.open, csv: (row) => row.open },
  { header: "Blocked", align: "right", cell: (row) => row.blocked, csv: (row) => row.blocked },
  { header: "Overdue", align: "right", cell: (row) => row.overdue, csv: (row) => row.overdue },
  { header: "Completed", align: "right", cell: (row) => row.completed, csv: (row) => row.completed },
]
const truncatedNote = (result) => result.truncated && <p className="mt-2 text-xs text-muted-foreground">Showing the 50 people with the most open tasks.</p>

export function TeamsTab() {
  return (
    <TabLayout>
      <ReportCard
        className="lg:col-span-2"
        title="Tasks completed per week"
        query={COMPLETED_QUERY}
        series={COMPLETED_SERIES}
        chart="area"
        allowTypes={["area", "line", "bar"]}
      />
      <ReportCard
        title="Tasks by team and status"
        description="Tasks created in the range."
        query={STATUS_QUERY}
        chart="stackedBar"
        allowTypes={["stackedBar", "bar"]}
      />
      <ReportCard
        title="Overdue tasks by team"
        description="Tasks that were due in the range and aren’t finished."
        query={OVERDUE_QUERY}
        goodWhen="down"
        chart="bar"
        allowTypes={["bar", "donut"]}
      />
      <ReportList
        className="lg:col-span-2"
        title="Workload"
        description="Open, blocked and overdue tasks as they are now; completed tasks are those finished in the range."
        special="teamWorkload"
        query={NONE}
        rowsOf={rows}
        columns={WORKLOAD_COLUMNS}
        rowKey={(row) => row.user.id || "unassigned"}
        emptyText="No workload to show."
        footer={truncatedNote}
      />
    </TabLayout>
  )
}
