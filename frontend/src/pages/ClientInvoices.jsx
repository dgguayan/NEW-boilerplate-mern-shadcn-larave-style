import { useCallback, useEffect, useMemo, useState } from "react"
import { createColumnHelper } from "@tanstack/react-table"
import { Link } from "react-router-dom"
import { Banknote, BarChart3, Briefcase, CalendarClock, Plus, Wallet } from "lucide-react"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { PageHeader } from "@/components/admin/shared"
import { formatDate, formatMoney, INVOICE_STATES, options } from "@/components/clients/format"
import { InvoiceFlows, InvoiceMenu } from "@/components/clients/InvoiceActions"
import { ErrorNotice, InvoiceBadge, Metric } from "@/components/clients/shared"
import { SortableHeader } from "@/components/data-table/columns"
import { DataTable } from "@/components/data-table/data-table"
import { DrillChip } from "@/components/reports/DrillChip"
import { INVOICE_DRILL_KEYS, INVOICE_ROW_KEYS, invoicesPlan, matchInvoice } from "@/components/reports/drill"
import { useDrill, useDrillNotice, useDrillPlan } from "@/components/reports/useDrill"
import { SelectFilter } from "@/components/data-table/filters"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

const columnHelper = createColumnHelper()
const stateOptions = options(INVOICE_STATES)
const columnLabels = { number: "Number", client: "Client", status: "Status", issueDate: "Issued", dueDate: "Due", total: "Total", balance: "Balance" }

export default function ClientInvoicesPage() {
  const [state, setState] = useState({})
  const [clients, setClients] = useState([])
  const [version, setVersion] = useState(0)
  const [flow, setFlow] = useState(null)
  const reload = useCallback(() => setVersion((v) => v + 1), [])
  const drill = useDrill(INVOICE_DRILL_KEYS, INVOICE_ROW_KEYS)

  useEffect(() => { clientsApi.listClients().then((res) => setClients(res.data.data.items)).catch(() => {}) }, [])
  useEffect(() => {
    const controller = new AbortController()
    clientsApi.listInvoices(undefined, controller.signal)
      .then((res) => !controller.signal.aborted && setState({ value: res.data.data }))
      .catch((err) => {
        if (controller.signal.aborted || err?.code === "ERR_CANCELED") return
        setState((old) => ({ value: old.value, error: errorMessage(err) }))
      })
    return () => controller.abort()
  }, [version])

  const columns = useMemo(() => {
    const sortable = (id, size, accessor, cell, filterFn = "equalsString", align) => columnHelper.accessor(accessor, {
      id, size, sortFn: "basic", filterFn,
      header: ({ column }) => <SortableHeader column={column} label={columnLabels[id]} align={align} />,
      cell,
    })
    const date = (id) => sortable(id, 120, (row) => row[id], ({ getValue }) => <span className="tabular-nums">{formatDate(getValue())}</span>, "includesString")
    const amount = (id, get) => sortable(id, 130, get, ({ row, getValue }) => <span className="block text-right tabular-nums">{formatMoney(getValue(), row.original.currency)}</span>, "includesString", "right")
    return columnHelper.columns([
      sortable("number", 170, (row) => row.number, ({ getValue }) => <span className="font-medium whitespace-nowrap tabular-nums">{getValue()}</span>, "includesString"),
      sortable("client", 220, (row) => row.clientName || "", ({ row }) => (
        <span className="inline-flex max-w-full items-center gap-2">
          <Link to={`/clients/${row.original.clientId}`} className="min-w-0 truncate rounded-sm hover:underline focus-visible:outline-ring">{row.original.clientName || "Client"}</Link>
          {row.original.clientTrashed && <Badge variant="destructive">Trashed</Badge>}
        </span>
      )),
      sortable("status", 130, (row) => row.totals.state, ({ getValue }) => <InvoiceBadge value={getValue()} />),
      date("issueDate"),
      date("dueDate"),
      amount("total", (row) => row.totals.total),
      amount("balance", (row) => (row.status === "void" ? 0 : row.totals.balance)),
      columnHelper.display({
        id: "actions", size: 48, enableHiding: false, enableResizing: false,
        header: () => <span className="sr-only">Invoice actions</span>,
        cell: ({ row }) => <InvoiceMenu invoice={row.original} canEdit onAction={(kind, invoice) => setFlow({ kind, invoice })} />,
      }),
    ])
  }, [])

  const allItems = state.value?.items
  const totals = state.value?.totals
  // A link from Reports: the clients and currencies that exist decide which of its filters can be applied.
  const parsed = useMemo(() => {
    if (!drill.raw || !allItems) return null
    return invoicesPlan(drill.raw, {
      clientIdToName: new Map(allItems.filter((i) => i.clientName).map((i) => [String(i.clientId), i.clientName])),
      clientNames: new Set(allItems.map((i) => i.clientName).filter(Boolean)),
      currencies: new Set(allItems.map((i) => i.currency || "USD")),
    })
  }, [drill.raw, allItems])
  // The table has the status and client columns (their filters are moved onto them); the rest filter the rows here.
  const planPending = useDrillPlan(drill, parsed)
  useDrillNotice(drill.raw, parsed?.ignored || [], Boolean(parsed))
  const items = useMemo(() => {
    if (!allItems) return allItems
    if (drill.raw && (!parsed || planPending)) return undefined
    if (!parsed) return allItems
    const now = new Date()
    return allItems.filter((invoice) => matchInvoice(parsed.filters, invoice, now))
  }, [allItems, parsed, planPending, drill.raw])
  const clientOptions = useMemo(() => [...new Set((allItems || []).map((i) => i.clientName).filter(Boolean))].sort().map((v) => ({ value: v, label: v })), [allItems])

  return (
    <div className="flex w-full min-w-0 flex-col p-4">
      <PageHeader title="Invoices" description="Every invoice across your clients, with what’s still owed.">
        <Button asChild variant="outline"><Link to="/reports?tab=revenue"><BarChart3 data-icon="inline-start" /> Reports</Link></Button>
        <Button asChild variant="outline"><Link to="/clients/pipeline"><Briefcase data-icon="inline-start" /> Pipeline</Link></Button>
        <Button onClick={() => setFlow({ kind: "new" })}><Plus data-icon="inline-start" /> New invoice</Button>
      </PageHeader>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Metric title="Outstanding" value={totals ? formatMoney(totals.outstanding) : "—"} icon={Wallet} />
        <Metric title="Overdue" value={totals ? formatMoney(totals.overdue) : "—"} icon={CalendarClock} />
        <Metric title="Paid this year" value={totals ? formatMoney(totals.paidThisYear) : "—"} icon={Banknote} />
      </div>
      <DrillChip active={drill.active} onClear={drill.clear} />
      {state.error && <div className="mb-3"><ErrorNotice message={state.error} /></div>}
      {!items && !state.error && (
        <div aria-busy="true" aria-label="Loading invoices" className="grid gap-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
      )}
      {items && (
        <DataTable
          data={items}
          columns={columns}
          columnLabels={columnLabels}
          defaultManagedColumn="number"
          exportFileName="invoices.csv"
          searchPlaceholder="Search invoices..."
          emptyMessage={allItems.length ? "No invoices match the current filters." : "No invoices yet. Create a draft to bill a client."}
          initialState={{ sorting: [{ id: "issueDate", desc: true }] }}
          storageKey="clients-invoices"
          syncUrl
          filters={(table) => (
            <>
              <SelectFilter table={table} columnId="status" options={stateOptions} allLabel="All statuses" />
              <SelectFilter table={table} columnId="client" options={clientOptions} allLabel="All clients" />
            </>
          )}
        />
      )}
      <InvoiceFlows flow={flow} setFlow={setFlow} clients={clients} onChanged={reload} />
    </div>
  )
}
