import { useId, useState } from "react"
import { Banknote, Ban, LoaderCircle, MoreHorizontal, Pencil, Printer, Send, Trash2 } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { formatMoney, fromDateInput, options, PAYMENT_METHODS, toDateInput } from "./format.js"
import { InvoiceEditor } from "./InvoiceEditor.jsx"
import { InvoicePrintDialog } from "./InvoiceView.jsx"
import { ErrorNotice, Field } from "./shared.jsx"

const methodOptions = options(PAYMENT_METHODS)

/** The row menu: what can be done depends on the invoice’s status. `onAction(kind, invoice)` opens the matching dialog. */
export function InvoiceMenu({ invoice, canEdit, onAction }) {
  const state = invoice.totals.state
  const draft = invoice.status === "draft"
  const open = invoice.status === "sent"
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${invoice.number}`}><MoreHorizontal aria-hidden="true" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canEdit && draft && <DropdownMenuItem onSelect={() => onAction("edit", invoice)}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>}
        {canEdit && draft && <DropdownMenuItem onSelect={() => onAction("send", invoice)}><Send aria-hidden="true" /> Send</DropdownMenuItem>}
        {canEdit && open && <DropdownMenuItem onSelect={() => onAction("payment", invoice)}><Banknote aria-hidden="true" /> Record payment</DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => onAction("print", invoice)}><Printer aria-hidden="true" /> Print</DropdownMenuItem>
        {canEdit && (open || draft) && state !== "void" && <DropdownMenuSeparator />}
        {canEdit && open && <DropdownMenuItem variant="destructive" onSelect={() => onAction("void", invoice)}><Ban aria-hidden="true" /> Void</DropdownMenuItem>}
        {canEdit && draft && <DropdownMenuItem variant="destructive" onSelect={() => onAction("delete", invoice)}><Trash2 aria-hidden="true" /> Delete draft</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PaymentDialog({ invoice, onClose, onSaved }) {
  const formId = useId()
  const balance = invoice.totals.balance
  const [values, setValues] = useState({ amount: String(balance), paidAt: toDateInput(new Date().toISOString()), method: "bank_transfer", reference: "" })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (name) => (event) => setValues((old) => ({ ...old, [name]: event.target.value }))

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await clientsApi.addPayment(invoice._id, {
        amount: Number(values.amount), paidAt: fromDateInput(values.paidAt), method: values.method, ...(values.reference.trim() && { reference: values.reference.trim() }),
      })
      toast.success(`Payment recorded on ${invoice.number}`)
      onSaved()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Record a payment</DialogTitle>
          <DialogDescription>{invoice.number} · balance {formatMoney(balance, invoice.currency)}. The invoice is marked paid when the balance reaches zero.</DialogDescription>
        </DialogHeader>
        <form id={formId} className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
          <Field label="Amount">{(id) => <input id={id} type="number" min="0.01" max={balance} step="0.01" className={cn(fieldClass, "tabular-nums")} required autoFocus value={values.amount} onChange={set("amount")} />}</Field>
          <Field label="Date paid">{(id) => <input id={id} type="date" className={cn(fieldClass, "tabular-nums")} required value={values.paidAt} onChange={set("paidAt")} />}</Field>
          <Field label="Method">
            {(id) => (
              <select id={id} className={fieldClass} value={values.method} onChange={set("method")}>
                {methodOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            )}
          </Field>
          <Field label="Reference">{(id) => <input id={id} className={fieldClass} maxLength={120} value={values.reference} onChange={set("reference")} />}</Field>
          {error && <div className="sm:col-span-2"><ErrorNotice message={error} /></div>}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Record payment
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * The dialogs behind InvoiceMenu. The parent keeps `flow` ({ kind, invoice }, or { kind: "new" }) so it survives table re-renders.
 * Pass `client` (a known client) or `clients` (to choose one) for the editor.
 */
export function InvoiceFlows({ flow, setFlow, client, clients, onChanged }) {
  const close = () => setFlow(null)
  const run = (action, success) => async () => {
    try {
      await action()
      toast.success(success)
      onChanged()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  const invoice = flow?.invoice
  const confirms = invoice && {
    send: {
      title: `Send ${invoice.number}?`, description: `It’s marked as sent and ${formatMoney(invoice.totals.total, invoice.currency)} counts as outstanding. It can’t be edited afterwards.`,
      action: "Send invoice", onConfirm: run(() => clientsApi.sendInvoice(invoice._id), `${invoice.number} sent`),
    },
    void: {
      title: `Void ${invoice.number}?`, description: "A voided invoice no longer counts as outstanding and can’t be reopened. Invoices with payments can’t be voided.",
      action: "Void invoice", destructive: true, onConfirm: run(() => clientsApi.voidInvoice(invoice._id), `${invoice.number} voided`),
    },
    delete: {
      title: `Delete draft ${invoice.number}?`, description: "The draft is removed. Its number isn’t reused. This can’t be undone.",
      action: "Delete draft", destructive: true, onConfirm: run(() => clientsApi.deleteInvoice(invoice._id), "Draft deleted"),
    },
  }
  const editClient = client || (invoice && { _id: invoice.clientId, name: invoice.clientName, currency: invoice.currency })
  return (
    <>
      {flow?.kind === "new" && <InvoiceEditor client={client} clients={clients} onClose={close} onSaved={onChanged} />}
      {flow?.kind === "edit" && <InvoiceEditor invoice={invoice} client={editClient} onClose={close} onSaved={onChanged} />}
      {flow?.kind === "payment" && <PaymentDialog invoice={invoice} onClose={close} onSaved={onChanged} />}
      {flow?.kind === "print" && <InvoicePrintDialog invoice={invoice} onClose={close} />}
      <ConfirmDialog confirm={confirms?.[flow?.kind] || null} onClose={close} />
    </>
  )
}
