import { useMemo, useState } from "react"

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ReportCard } from "../ReportCard.jsx"
import { ReportFigures } from "../ReportFigures.jsx"
import { ReportList } from "../ReportList.jsx"
import { TabLayout } from "./parts.jsx"

const MONTHLY = { interval: "month" }
const NONE = {}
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

export function ClientsTab() {
  const [days, setDays] = useState("30")
  const silentQuery = useMemo(() => ({ filters: { noContactDays: Number(days) } }), [days])
  return (
    <TabLayout figures={<ReportFigures title="Client figures" special="clientLifecycle" query={MONTHLY} figures={FIGURES} />}>
      <ReportCard className="lg:col-span-2" view="clients.lifecycle" query={MONTHLY} />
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
      <ReportList view="clients.atRisk" query={NONE} />
      <ReportList
        view="clients.noContact"
        query={silentQuery}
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
