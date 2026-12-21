import { ReportCard } from "../ReportCard.jsx"
import { TabLayout } from "./parts.jsx"

const PER_DAY = { dataset: "audit", measure: "count", interval: "day" }
const BY_CATEGORY = { dataset: "audit", measure: "count", groupBy: ["category"] }
const FAILURES = { dataset: "audit", measure: "count", groupBy: ["category"], filters: { status: "failure" } }
const TOP_USERS = { dataset: "audit", measure: "count", groupBy: ["user"], limit: 10 }

export function ActivityTab() {
  return (
    <TabLayout>
      <ReportCard className="lg:col-span-2" title="Actions per day" description="Everything recorded in the audit trail." query={PER_DAY} chart="area" allowTypes={["area", "line", "bar"]} />
      <ReportCard title="Actions by category" query={BY_CATEGORY} chart="bar" allowTypes={["bar", "donut"]} />
      <ReportCard title="Failures by category" description="Actions that didn’t succeed." query={FAILURES} goodWhen="down" chart="bar" allowTypes={["bar", "donut"]} />
      <ReportCard
        className="lg:col-span-2"
        title="Most active users"
        description="The ten with the most actions in the range."
        query={TOP_USERS}
        firstColumn="User"
        chart="table"
        allowTypes={["bar"]}
      />
    </TabLayout>
  )
}
