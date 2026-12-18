import { ReportCard } from "../ReportCard.jsx"
import { ReportList } from "../ReportList.jsx"
import { TabLayout } from "./parts.jsx"

const COMPLETED_QUERY = { dataset: "teamTasks", measure: "count", dateField: "completedAt", interval: "week", filters: { status: "completed" } }
const COMPLETED_SERIES = [{ key: "value", label: "Tasks completed" }]
const STATUS_QUERY = { dataset: "teamTasks", measure: "count", groupBy: ["team", "status"] }
const OVERDUE_QUERY = { dataset: "teamTasks", measure: "count", groupBy: ["team"], dateField: "dueAt", filters: { overdue: true } }
const NONE = {}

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
      <ReportList className="lg:col-span-2" view="teams.workload" query={NONE} />
    </TabLayout>
  )
}
