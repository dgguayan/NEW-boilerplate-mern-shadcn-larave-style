import { useReportScope } from "../params.js"
import { ReportCard } from "../ReportCard.jsx"
import { ReportList } from "../ReportList.jsx"
import { money, RecordLink, TabLayout } from "./parts.jsx"

// "Right now": every project as it stands today, whenever it was created.
const NOW = { dateField: "_asOf", range: { preset: "today" } }
const STATUS_QUERY = { dataset: "projects", measure: "count", groupBy: ["status"], ...NOW }
const CATEGORY_QUERY = { dataset: "projects", measure: "count", groupBy: ["category"], ...NOW }
const OVERDUE_QUERY = { dataset: "projects", measure: "count", groupBy: ["client"], filters: { overdue: true }, ...NOW }
const COMPLETED_QUERY = { dataset: "projects", measure: "count", dateField: "completedAt", interval: "month" }
const NONE = {}

const rows = (result) => result.rows || []
const BUDGET_COLUMNS = [
  { header: "Project", cell: (row) => <RecordLink to={row.drill}>{row.project.title}</RecordLink>, csv: (row) => row.project.title },
  { header: "Client", cell: (row) => row.client?.name || "—", csv: (row) => row.client?.name || "" },
  { header: "Budget", align: "right", cell: (row, { currency }) => money(row.budget, currency), csv: (row) => row.budget },
  { header: "Spent", align: "right", cell: (row, { currency }) => money(row.spent, currency), csv: (row) => row.spent },
  {
    header: "Used",
    align: "right",
    cell: (row) => <span className={row.overBudget ? "font-medium text-destructive" : undefined}>{row.usedPct}%{row.overBudget && " (over)"}</span>,
    csv: (row) => `${row.usedPct}%`,
  },
  { header: "Invoiced", align: "right", cell: (row, { currency }) => money(row.invoiced, currency), csv: (row) => row.invoiced },
]
const truncatedNote = (result) => result.truncated && <p className="mt-2 text-xs text-muted-foreground">Showing the 50 projects that have used the most of their budget.</p>

export function ProjectsTab() {
  const { seesMoney } = useReportScope()
  return (
    <TabLayout>
      <ReportCard title="Projects by status" description="All projects, as they are now." query={STATUS_QUERY} chart="donut" allowTypes={["donut", "bar"]} />
      <ReportCard title="Projects by category" description="All projects, as they are now." query={CATEGORY_QUERY} chart="bar" allowTypes={["bar", "donut"]} />
      <ReportCard
        title="Overdue projects"
        description="Past their due date and not finished, by client."
        query={OVERDUE_QUERY}
        goodWhen="down"
        firstColumn="Client"
        chart="table"
        allowTypes={["bar", "donut"]}
      />
      <ReportCard title="Projects completed per month" query={COMPLETED_QUERY} chart="bar" allowTypes={["bar", "line", "area"]} />
      {seesMoney && (
        <ReportList
          className="lg:col-span-2"
          title="Budget vs spent"
          description="Projects with a budget, in the currency of their client."
          special="projectBudget"
          query={NONE}
          rowsOf={rows}
          columns={BUDGET_COLUMNS}
          rowKey={(row) => row.project.id}
          emptyText="No projects have a budget."
          footer={truncatedNote}
        />
      )}
    </TabLayout>
  )
}
