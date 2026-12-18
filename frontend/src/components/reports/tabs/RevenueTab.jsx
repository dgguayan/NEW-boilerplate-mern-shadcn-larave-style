import { ReportCard } from "../ReportCard.jsx"
import { ReportFigures } from "../ReportFigures.jsx"
import { ReportList } from "../ReportList.jsx"
import { TabLayout } from "./parts.jsx"

const MONTHLY = { interval: "month" }
const PAYMENTS_QUERY = { dataset: "payments", measure: "amount", groupBy: ["method"] }

const FIGURES = [
  { key: "invoiced", label: "Invoiced", format: "money", money: true, pick: (r) => r.totals?.invoiced, previous: (r) => r.previousTotals?.invoiced, drill: "/clients/invoices" },
  { key: "collected", label: "Collected", format: "money", money: true, pick: (r) => r.totals?.collected, previous: (r) => r.previousTotals?.collected },
  { key: "outstanding", label: "Outstanding at the end", format: "money", money: true, goodWhen: "down", pick: (r) => r.totals?.outstanding, drill: "/clients/invoices?status=unpaid" },
  { key: "daysToPay", label: "Average days to pay", format: "duration", goodWhen: "down", pick: (r) => r.totals?.avgDaysToPay },
]

export function RevenueTab() {
  return (
    <TabLayout figures={<ReportFigures title="Revenue figures" special="revenueSummary" query={MONTHLY} figures={FIGURES} />}>
      <ReportCard view="revenue.collectedVsInvoiced" query={MONTHLY} />
      <ReportCard view="revenue.outstanding" query={MONTHLY} />
      <ReportCard
        title="Invoice ageing"
        description="Unpaid balances by how long they have been overdue, as they are now."
        special="invoiceAgeing"
        goodWhen="down"
        chart="bar"
        allowTypes={["bar", "donut"]}
      />
      <ReportCard
        title="Payments by method"
        description="Money collected in the range, by how it was paid."
        query={PAYMENTS_QUERY}
        chart="donut"
        allowTypes={["donut", "bar"]}
      />
      <ReportList view="revenue.topClients" query={MONTHLY} />
      <ReportList view="revenue.topLifetime" query={MONTHLY} />
    </TabLayout>
  )
}
