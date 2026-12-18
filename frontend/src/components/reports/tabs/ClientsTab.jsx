import { useMemo, useState } from "react"

import { HealthBadge } from "@/components/clients/shared.jsx"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { formatDate } from "@/components/clients/format.js"
import { ReportCard } from "../ReportCard.jsx"
import { ReportFigures } from "../ReportFigures.jsx"
import { ReportList } from "../ReportList.jsx"
import { clientLink, TabLayout } from "./parts.jsx"

const MONTHLY = { interval: "month" }
const NONE = {}
const LIFECYCLE_SERIES = [
  { key: "new", label: "New" },
  { key: "churned", label: "Churned" },
  { key: "reactivated", label: "Reactivated" },
  { key: "net", label: "Net change", line: true },
]
const FIGURES = [
  { key: "new", label: "New clients", format: "number", pick: (r) => r.totals?.new, previous: (r) => r.previousTotals?.new, drill: "/clients" },
  { key: "churned", label: "Churned", format: "number", goodWhen: "down", pick: (r) => r.totals?.churned, previous: (r) => r.previousTotals?.churned },
  { key: "reactivated", label: "Reactivated", format: "number", pick: (r) => r.totals?.reactivated, previous: (r) => r.previousTotals?.reactivated },
  { key: "net", label: "Net change", format: "number", pick: (r) => r.totals?.net, previous: (r) => r.previousTotals?.net },
]
const by = (dim) => ({ dataset: "clients", measure: "count", groupBy: [dim] })
const STATUS = by("status")
const TIER = by("tier")
const SOURCE = by("source")
const NO_CONTACT_CHOICES = [14, 30, 60, 90]

function historyNote(result) {
  const start = result.meta?.historyStart
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      {start ? `Churned and reactivated counts start on ${formatDate(start)}; earlier changes weren’t recorded.` : "No status changes have been recorded yet, so churned and reactivated counts are 0."}
    </p>
  )
}

const atRisk = (result) => result.atRisk || []
const noContact = (result) => result.noContact || []
const AT_RISK_COLUMNS = [
  { header: "Client", cell: (row) => clientLink(row.client), csv: (row) => row.client.name },
  { header: "Health", cell: (row) => <HealthBadge health={{ band: "at_risk", score: row.score }} />, csv: (row) => row.score },
  { header: "Owner", cell: (row) => row.ownerName || "—", csv: (row) => row.ownerName || "" },
]
const NO_CONTACT_COLUMNS = [
  { header: "Client", cell: (row) => clientLink(row.client), csv: (row) => row.client.name },
  { header: "Last contact", cell: (row) => (row.lastContactAt ? formatDate(row.lastContactAt) : "Never"), csv: (row) => (row.lastContactAt ? formatDate(row.lastContactAt) : "Never") },
  { header: "Days", align: "right", cell: (row) => row.days ?? "—", csv: (row) => row.days ?? "" },
]

export function ClientsTab() {
  const [days, setDays] = useState("30")
  const silentQuery = useMemo(() => ({ filters: { noContactDays: Number(days) } }), [days])
  return (
    <TabLayout figures={<ReportFigures title="Client figures" special="clientLifecycle" query={MONTHLY} figures={FIGURES} />}>
      <ReportCard
        className="lg:col-span-2"
        title="New, churned and reactivated"
        description="Clients gained and lost each month, with the net change as a line."
        special="clientLifecycle"
        query={MONTHLY}
        series={LIFECYCLE_SERIES}
        chart="stackedBar"
        allowTypes={["stackedBar", "bar", "line"]}
        footer={historyNote}
      />
      <ReportCard title="Clients by status" description="Clients added in the range." query={STATUS} chart="donut" allowTypes={["donut", "bar"]} />
      <ReportCard title="Clients by tier" description="Clients added in the range." query={TIER} chart="donut" allowTypes={["donut", "bar"]} />
      <ReportCard title="Clients by source" description="Clients added in the range." query={SOURCE} chart="donut" allowTypes={["donut", "bar"]} />
      <ReportCard
        title="Client health"
        description="Every client who hasn’t churned, as they are now."
        special="clientHealth"
        query={NONE}
        goodWhen="down"
        chart="bar"
        allowTypes={["bar", "donut"]}
      />
      <ReportList
        title="Clients at risk"
        description="Lowest health scores first."
        special="clientHealth"
        query={NONE}
        rowsOf={atRisk}
        columns={AT_RISK_COLUMNS}
        rowKey={(row) => row.client.id}
        emptyText="No clients are at risk."
      />
      <ReportList
        title="No recent contact"
        description="Longest silence first."
        special="clientHealth"
        query={silentQuery}
        rowsOf={noContact}
        columns={NO_CONTACT_COLUMNS}
        rowKey={(row) => row.client.id}
        emptyText="Every client has been contacted recently."
        controls={(
          <Select value={days} onValueChange={setDays}>
            <SelectTrigger size="sm" className="w-40" aria-label="No contact for">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NO_CONTACT_CHOICES.map((n) => <SelectItem key={n} value={String(n)}>{n} days or more</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      />
    </TabLayout>
  )
}
