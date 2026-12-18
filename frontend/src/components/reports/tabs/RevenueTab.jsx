import { ReportCard } from "../ReportCard.jsx"
import { ReportFigures } from "../ReportFigures.jsx"
import { ReportList } from "../ReportList.jsx"
import { clientLink, money, TabLayout } from "./parts.jsx"

const MONTHLY = { interval: "month" }
const COLLECTED_SERIES = [{ key: "invoiced", label: "Invoiced" }, { key: "collected", label: "Collected" }]
const OUTSTANDING_SERIES = [{ key: "outstanding", label: "Outstanding" }]
const PAYMENTS_QUERY = { dataset: "payments", measure: "amount", groupBy: ["method"] }

const FIGURES = [
  { key: "invoiced", label: "Invoiced", format: "money", money: true, pick: (r) => r.totals?.invoiced, previous: (r) => r.previousTotals?.invoiced, drill: "/clients/invoices" },
  { key: "collected", label: "Collected", format: "money", money: true, pick: (r) => r.totals?.collected, previous: (r) => r.previousTotals?.collected },
  { key: "outstanding", label: "Outstanding at the end", format: "money", money: true, goodWhen: "down", pick: (r) => r.totals?.outstanding, drill: "/clients/invoices?status=unpaid" },
  { key: "daysToPay", label: "Average days to pay", format: "duration", goodWhen: "down", pick: (r) => r.totals?.avgDaysToPay },
]

const topClients = (key) => (result) => result[key] || []
const TOP_IN_RANGE = topClients("topClients")
const TOP_LIFETIME = topClients("topLifetime")
const TOP_COLUMNS = [
  { header: "Client", cell: (row) => clientLink(row.client), csv: (row) => row.client.name },
  { header: "Collected", align: "right", cell: (row, { currency }) => money(row.revenue, currency), csv: (row) => row.revenue },
]
const clientKey = (row) => row.client.id

export function RevenueTab() {
  return (
    <TabLayout figures={<ReportFigures title="Revenue figures" special="revenueSummary" query={MONTHLY} figures={FIGURES} />}>
      <ReportCard
        title="Collected vs invoiced"
        description="Money invoiced and money collected, by month."
        special="revenueSummary"
        query={MONTHLY}
        series={COLLECTED_SERIES}
        chart="line"
        allowTypes={["line", "area", "bar"]}
      />
      <ReportCard
        title="Outstanding at month end"
        description="What clients still owed at the end of each month."
        special="revenueSummary"
        query={MONTHLY}
        series={OUTSTANDING_SERIES}
        goodWhen="down"
        chart="area"
        allowTypes={["area", "line", "bar"]}
      />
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
      <ReportList
        title="Top clients by revenue"
        description="Most collected in the range."
        special="revenueSummary"
        query={MONTHLY}
        rowsOf={TOP_IN_RANGE}
        columns={TOP_COLUMNS}
        rowKey={clientKey}
      />
      <ReportList
        title="Top clients, all time"
        description="Most collected since the start."
        special="revenueSummary"
        query={MONTHLY}
        rowsOf={TOP_LIFETIME}
        columns={TOP_COLUMNS}
        rowKey={clientKey}
        emptyText="Nothing collected yet."
      />
    </TabLayout>
  )
}
