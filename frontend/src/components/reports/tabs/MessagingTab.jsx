import { ReportCard } from "../ReportCard.jsx"
import { ReportFigures } from "../ReportFigures.jsx"
import { TabLayout } from "./parts.jsx"

const PER_DAY = { dataset: "messages", measure: "count", interval: "day" }
const BY_TYPE = { dataset: "messages", measure: "count", groupBy: ["conversationType"] }
const ACTIVE = { dataset: "messages", measure: "activeConversations" }
const BY_STATUS = { dataset: "messageReports", measure: "count", groupBy: ["status"] }
const FIGURES = [{ key: "active", label: "Active conversations", format: "number", pick: (r) => r.totals?.value, previous: (r) => r.previousTotals?.value }]

export function MessagingTab() {
  return (
    <TabLayout figures={<ReportFigures title="Conversations" query={ACTIVE} figures={FIGURES} />}>
      <p className="text-xs text-muted-foreground lg:col-span-2">Counts only. Message content is never included.</p>
      <ReportCard className="lg:col-span-2" title="Messages per day" query={PER_DAY} chart="area" allowTypes={["area", "line", "bar"]} />
      <ReportCard title="Messages by conversation type" query={BY_TYPE} chart="donut" allowTypes={["donut", "bar"]} />
      <ReportCard title="Moderation reports by status" description="Reports filed in the range." query={BY_STATUS} chart="bar" allowTypes={["bar", "donut"]} />
    </TabLayout>
  )
}
