import { useState } from "react"
import { Plus } from "lucide-react"

import * as clientsApi from "@/api/clients.api"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { formatDate, formatMoney } from "./format.js"
import { InvoiceFlows, InvoiceMenu } from "./InvoiceActions.jsx"
import { ErrorNotice, InvoiceBadge } from "./shared.jsx"
import { useLoad } from "./useLoad.js"

/** The Invoices tab of a client profile (manager and above only). */
export function ClientInvoices({ client, canEdit, onChanged }) {
  const [state, reload] = useLoad(() => clientsApi.listClientInvoices(client._id).then((r) => r.data.data.items), [client._id])
  const [flow, setFlow] = useState(null)
  const changed = () => { reload(); onChanged?.() }
  const rows = state.value

  return (
    <div className="grid gap-3 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Invoices and the payments recorded against them.</p>
        {canEdit && <Button className="ml-auto" onClick={() => setFlow({ kind: "new" })}><Plus data-icon="inline-start" /> New invoice</Button>}
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {!rows && !state.error && <Skeleton className="h-24 w-full" />}
      {rows?.length === 0 && <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">No invoices yet. Create a draft when there’s work to bill.</p>}
      {rows?.length > 0 && (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Number</TableHead><TableHead>Status</TableHead><TableHead>Issued</TableHead><TableHead>Due</TableHead>
                <TableHead className="text-right">Total</TableHead><TableHead className="text-right">Balance</TableHead>
                <TableHead className="w-12"><span className="sr-only">Invoice actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((invoice) => (
                <TableRow key={invoice._id}>
                  <TableCell className="font-medium">{invoice.number}</TableCell>
                  <TableCell><InvoiceBadge value={invoice.totals.state} /></TableCell>
                  <TableCell className="tabular-nums">{formatDate(invoice.issueDate)}</TableCell>
                  <TableCell className="tabular-nums">{formatDate(invoice.dueDate)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(invoice.totals.total, invoice.currency)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(invoice.status === "void" ? 0 : invoice.totals.balance, invoice.currency)}</TableCell>
                  <TableCell><InvoiceMenu invoice={invoice} canEdit={canEdit} onAction={(kind, row) => setFlow({ kind, invoice: row })} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <InvoiceFlows flow={flow} setFlow={setFlow} client={client} onChanged={changed} />
    </div>
  )
}
