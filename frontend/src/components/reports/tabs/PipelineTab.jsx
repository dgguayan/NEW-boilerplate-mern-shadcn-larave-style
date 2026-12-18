import { ReportCard } from "../ReportCard.jsx"
import { ReportFigures } from "../ReportFigures.jsx"
import { TabLayout } from "./parts.jsx"

const NONE = {}
const FIGURES = [
  { key: "winRate", label: "Win rate", format: "percent", pick: (r) => r.totals?.winRate, drill: "/clients/pipeline?outcome=won" },
  { key: "cycle", label: "Average sales cycle", format: "duration", goodWhen: "down", pick: (r) => r.totals?.avgCycleDays },
  { key: "avgDeal", label: "Average deal size", format: "money", money: true, pick: (r) => r.totals?.avgDealValue },
  { key: "deals", label: "Deals created", format: "number", pick: (r) => r.totals?.deals, drill: "/clients/pipeline" },
]
const CLOSED_QUERY = { dataset: "deals", measure: "count", groupBy: ["stage"], interval: "month", dateField: "closedAt" }
const OWNER_QUERY = { dataset: "deals", measure: "count", groupBy: ["owner"] }
const reasons = (result) => (result.lostReasons || []).map((r) => ({ key: r.reason, label: r.reason, value: r.count, drill: "/clients/pipeline?outcome=lost" }))

export function PipelineTab() {
  return (
    <TabLayout figures={<ReportFigures title="Pipeline figures" special="pipelineFunnel" query={NONE} figures={FIGURES} />}>
      <ReportCard
        title="Pipeline funnel"
        description="Deals created in the range, by stage."
        special="pipelineFunnel"
        query={NONE}
        valueKey="count"
        unit="number"
        chart="funnel"
        allowTypes={["funnel", "bar", "donut"]}
      />
      <ReportCard
        title="Won and lost per month"
        description="Deals closed in the range."
        query={CLOSED_QUERY}
        chart="stackedBar"
        allowTypes={["stackedBar", "bar", "line"]}
      />
      <ReportCard
        title="Forecast, next 6 months"
        description="Open deals, weighted by how likely each is to close, by expected close month."
        special="forecast"
        query={NONE}
        chart="bar"
        allowTypes={["bar", "line", "area"]}
      />
      <ReportCard
        title="Lost reasons"
        description="Why deals closed in the range were lost."
        special="pipelineFunnel"
        query={NONE}
        rowsOf={reasons}
        unit="number"
        chart="bar"
        allowTypes={["bar", "donut"]}
      />
      <ReportCard title="Deals by owner" description="Deals created in the range." query={OWNER_QUERY} chart="bar" allowTypes={["bar", "donut"]} />
    </TabLayout>
  )
}
