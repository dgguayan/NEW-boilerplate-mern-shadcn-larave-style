import { useReportScope } from "../params.js"
import { ReportCard } from "../ReportCard.jsx"
import { ReportList } from "../ReportList.jsx"
import { TabLayout } from "./parts.jsx"

// "Right now": every project as it stands today, whenever it was created.
const NOW = { dateField: "_asOf", range: { preset: "today" } }
const STATUS_QUERY = { dataset: "projects", measure: "count", groupBy: ["status"], ...NOW }
const CATEGORY_QUERY = { dataset: "projects", measure: "count", groupBy: ["category"], ...NOW }
const OVERDUE_QUERY = { dataset: "projects", measure: "count", groupBy: ["client"], filters: { overdue: true }, ...NOW }
const COMPLETED_QUERY = { dataset: "projects", measure: "count", dateField: "completedAt", interval: "month" }
const NONE = {}

export function ProjectsTab() {
  const { seesMoney } = useReportScope()
  return (
    <TabLayout>
      <ReportCard view="projects.byStatus" query={STATUS_QUERY} />
      <ReportCard view="projects.byCategory" query={CATEGORY_QUERY} />
      <ReportCard view="projects.overdue" query={OVERDUE_QUERY} />
      <ReportCard title="Projects completed per month" query={COMPLETED_QUERY} chart="bar" allowTypes={["bar", "line", "area"]} />
      {seesMoney && (
        <ReportList className="lg:col-span-2" view="projects.budget" query={NONE} />
      )}
    </TabLayout>
  )
}
