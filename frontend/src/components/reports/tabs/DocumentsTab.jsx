import { ReportCard } from "../ReportCard.jsx"
import { ReportFigures } from "../ReportFigures.jsx"
import { TabLayout } from "./parts.jsx"

const NONE = {}
const UPLOADS_QUERY = { dataset: "documents", measure: "count", interval: "month" }
const STORAGE_QUERY = { dataset: "documents", measure: "bytes", groupBy: ["type"] }
const activity = (action) => ({ dataset: "docActivity", measure: "count", interval: "month", filters: { action } })
const VIEWS_QUERY = activity("viewed")
const DOWNLOADS_QUERY = activity("downloaded")
const TOP_QUERY = { dataset: "docActivity", measure: "count", groupBy: ["doc"], filters: { action: "viewed" }, limit: 10 }
const FIGURES = [
  { key: "active", label: "Active links", format: "number", pick: (r) => r.totals?.active, drill: "/documents" },
  { key: "expired", label: "Expired links", format: "number", pick: (r) => r.totals?.expired },
  { key: "revoked", label: "Revoked links", format: "number", pick: (r) => r.totals?.revoked },
  { key: "total", label: "All links", format: "number", pick: (r) => r.totals?.value },
]

export function DocumentsTab() {
  return (
    <TabLayout figures={<ReportFigures title="Share links" special="docShares" query={NONE} figures={FIGURES} />}>
      <ReportCard title="Uploads per month" description="Files added to the library." query={UPLOADS_QUERY} chart="bar" allowTypes={["bar", "line", "area"]} />
      <ReportCard title="Storage by file type" description="Files added in the range." query={STORAGE_QUERY} chart="donut" allowTypes={["donut", "bar"]} />
      <ReportCard title="Views per month" query={VIEWS_QUERY} chart="area" allowTypes={["area", "line", "bar"]} />
      <ReportCard title="Downloads per month" query={DOWNLOADS_QUERY} chart="area" allowTypes={["area", "line", "bar"]} />
      <ReportCard
        className="lg:col-span-2"
        title="Most viewed documents"
        description="The ten with the most views in the range."
        query={TOP_QUERY}
        firstColumn="Document"
        chart="table"
        allowTypes={["bar"]}
      />
    </TabLayout>
  )
}
