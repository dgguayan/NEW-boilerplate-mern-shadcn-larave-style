import { useId, useMemo, useState } from "react"
import { LoaderCircle, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { defaultDueDate, formatMoney, fromDateInput, invoiceTotals, toDateInput } from "./format.js"
import { ErrorNotice, Field } from "./shared.jsx"

const blankLine = () => ({ key: crypto.randomUUID(), description: "", quantity: "1", unitPrice: "", taxRate: "0" })
const lineFrom = (item) => ({ key: crypto.randomUUID(), description: item.description, quantity: String(item.quantity), unitPrice: String(item.unitPrice), taxRate: String(item.taxRate ?? 0) })
const numeric = (value) => Number(value || 0)

/**
 * Create a draft invoice, or edit one. Pass `client` for a known client, or `clients` to choose one.
 * The totals shown are computed with the same rounding as the server, which computes them again on save.
 */
export function InvoiceEditor({ invoice, client, clients, onClose, onSaved }) {
  const editing = Boolean(invoice)
  const formId = useId()
  const today = toDateInput(new Date().toISOString())
  const [clientId, setClientId] = useState(client?._id || "")
  const [issueDate, setIssueDate] = useState(toDateInput(invoice?.issueDate) || today)
  const [dueDate, setDueDate] = useState(invoice ? toDateInput(invoice.dueDate) : defaultDueDate(today, client?.paymentTermsDays ?? 30))
  const [dueTouched, setDueTouched] = useState(editing)
  const [currency, setCurrency] = useState(invoice?.currency || client?.currency || "USD")
  const [lines, setLines] = useState(invoice?.items?.length ? invoice.items.map(lineFrom) : [blankLine()])
  const [discount, setDiscount] = useState(invoice?.discount ? String(invoice.discount) : "")
  const [notes, setNotes] = useState(invoice?.notes || "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const picked = client || clients?.find((c) => c._id === clientId)
  const items = useMemo(() => lines.map((l) => ({ quantity: numeric(l.quantity), unitPrice: numeric(l.unitPrice), taxRate: numeric(l.taxRate) })), [lines])
  const totals = invoiceTotals({ items, discount: numeric(discount) })
  const tooMuch = totals.discount > totals.subtotal + totals.tax

  const setLine = (key, name) => (event) => setLines((old) => old.map((l) => (l.key === key ? { ...l, [name]: event.target.value } : l)))
  const removeLine = (key) => setLines((old) => (old.length > 1 ? old.filter((l) => l.key !== key) : old))
  function changeIssue(value) {
    setIssueDate(value)
    if (!dueTouched) setDueDate(defaultDueDate(value, picked?.paymentTermsDays ?? 30))
  }
  function changeClient(event) {
    const next = clients.find((c) => c._id === event.target.value)
    setClientId(event.target.value)
    if (next) {
      setCurrency(next.currency || "USD")
      if (!dueTouched) setDueDate(defaultDueDate(issueDate, next.paymentTermsDays ?? 30))
    }
  }

  async function submit(event) {
    event.preventDefault()
    if (lines.some((l) => !(numeric(l.quantity) > 0))) return setError("Every line needs a quantity above zero.")
    if (tooMuch) return setError("The discount can’t be larger than the invoice total.")
    setBusy(true)
    setError(null)
    const data = {
      items: lines.map((l) => ({ description: l.description.trim(), quantity: numeric(l.quantity), unitPrice: numeric(l.unitPrice), taxRate: numeric(l.taxRate) })),
      discount: numeric(discount), issueDate: fromDateInput(issueDate), dueDate: fromDateInput(dueDate), currency, notes: notes.trim(),
    }
    try {
      if (editing) await clientsApi.updateInvoice(invoice._id, data)
      else await clientsApi.addInvoice(clientId, data)
      toast.success(editing ? `${invoice.number} saved` : "Draft invoice created")
      onSaved()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const cell = "min-w-0"
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${invoice.number}` : "New invoice"}</DialogTitle>
          <DialogDescription>
            {editing ? "Only drafts can be edited." : "It starts as a draft with the next invoice number. Send it when it’s ready."}
          </DialogDescription>
        </DialogHeader>
        <form id={formId} className="grid gap-3" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-4">
            {clients && !editing && (
              <Field label="Client" className="sm:col-span-2">
                {(id) => (
                  <select id={id} className={fieldClass} required value={clientId} onChange={changeClient}>
                    <option value="">Choose a client</option>
                    {clients.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                  </select>
                )}
              </Field>
            )}
            <Field label="Issue date">{(id) => <input id={id} type="date" className={cn(fieldClass, "tabular-nums")} required value={issueDate} onChange={(e) => changeIssue(e.target.value)} />}</Field>
            <Field label="Due date" hint={picked ? `Payment terms: ${picked.paymentTermsDays ?? 30} days` : undefined}>
              {(id) => <input id={id} type="date" className={cn(fieldClass, "tabular-nums")} required min={issueDate} value={dueDate} onChange={(e) => { setDueTouched(true); setDueDate(e.target.value) }} />}
            </Field>
            <Field label="Currency">{(id) => <input id={id} className={cn(fieldClass, "uppercase")} required minLength={3} maxLength={3} pattern="[A-Za-z]{3}" value={currency} onChange={(e) => setCurrency(e.target.value)} />}</Field>
          </div>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Line items</legend>
            <div className="hidden grid-cols-[minmax(0,1fr)_5rem_7rem_5rem_6rem_2rem] gap-2 px-1 text-xs text-muted-foreground sm:grid" aria-hidden="true">
              <span>Description</span><span>Qty</span><span>Unit price</span><span>Tax %</span><span className="text-right">Amount</span><span />
            </div>
            {lines.map((line, index) => {
              const amount = invoiceTotals({ items: [items[index]] }).subtotal
              const n = index + 1
              return (
                <div key={line.key} className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_5rem_7rem_5rem_6rem_2rem] sm:items-center">
                  <input aria-label={`Description, line ${n}`} placeholder="Description" className={cn(fieldClass, cell, "col-span-2 sm:col-span-1")} required maxLength={300} value={line.description} onChange={setLine(line.key, "description")} />
                  <input aria-label={`Quantity, line ${n}`} type="number" min="0.01" step="any" className={cn(fieldClass, cell, "tabular-nums")} required aria-invalid={numeric(line.quantity) <= 0} value={line.quantity} onChange={setLine(line.key, "quantity")} />
                  <input aria-label={`Unit price, line ${n}`} type="number" min="0" step="0.01" className={cn(fieldClass, cell, "tabular-nums")} required value={line.unitPrice} onChange={setLine(line.key, "unitPrice")} />
                  <input aria-label={`Tax rate in percent, line ${n}`} type="number" min="0" max="100" step="any" className={cn(fieldClass, cell, "tabular-nums")} value={line.taxRate} onChange={setLine(line.key, "taxRate")} />
                  <span className="text-right text-sm tabular-nums" aria-label={`Amount, line ${n}`}>{formatMoney(amount, currency)}</span>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove line ${n}`} disabled={lines.length === 1} onClick={() => removeLine(line.key)}><Trash2 /></Button>
                </div>
              )
            })}
            <div><Button type="button" variant="outline" size="sm" onClick={() => setLines((old) => [...old, blankLine()])}><Plus data-icon="inline-start" /> Add line</Button></div>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Notes">{(id) => <textarea id={id} className={cn(fieldClass, "min-h-24")} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
            <div className="grid content-start gap-1.5 text-sm" aria-live="polite">
              <Field label="Discount">{(id) => <input id={id} type="number" min="0" step="0.01" className={cn(fieldClass, "tabular-nums")} value={discount} onChange={(e) => setDiscount(e.target.value)} />}</Field>
              <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
                <dt className="text-muted-foreground">Subtotal</dt><dd className="text-right">{formatMoney(totals.subtotal, currency)}</dd>
                <dt className="text-muted-foreground">Tax</dt><dd className="text-right">{formatMoney(totals.tax, currency)}</dd>
                <dt className="text-muted-foreground">Discount</dt><dd className="text-right">−{formatMoney(totals.discount, currency)}</dd>
                <dt className="border-t pt-1 font-semibold">Total</dt><dd className="border-t pt-1 text-right font-semibold">{formatMoney(totals.total, currency)}</dd>
              </dl>
              {tooMuch && <p className="text-xs text-destructive">The discount can’t be larger than the invoice total.</p>}
            </div>
          </div>
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{editing ? "Save changes" : "Create draft"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
