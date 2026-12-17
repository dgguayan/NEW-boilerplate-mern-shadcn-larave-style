import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { Printer } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { formatDate, formatMoney, invoiceTotals, label } from "./format.js"

/** The invoice as a document: used in the preview dialog and, unchanged, on paper. */
export function InvoiceView({ invoice }) {
  const totals = invoice.totals || invoiceTotals(invoice)
  const money = (value) => formatMoney(value, invoice.currency)
  return (
    <article className="grid gap-5 text-sm" aria-label={`Invoice ${invoice.number}`}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Invoice {invoice.number}</h2>
          <p className="text-muted-foreground">{label(totals.state)}</p>
        </div>
        <div className="text-right">
          <p className="text-muted-foreground">Billed to</p>
          <p className="font-medium">{invoice.clientName || "Client"}</p>
        </div>
      </header>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div><dt className="text-muted-foreground">Issued</dt><dd className="tabular-nums">{formatDate(invoice.issueDate)}</dd></div>
        <div><dt className="text-muted-foreground">Due</dt><dd className="tabular-nums">{formatDate(invoice.dueDate)}</dd></div>
        <div><dt className="text-muted-foreground">Currency</dt><dd>{invoice.currency}</dd></div>
      </dl>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            <th scope="col" className="py-1.5 pr-2 font-medium">Description</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Qty</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Unit price</th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">Tax</th>
            <th scope="col" className="py-1.5 pl-2 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody>
          {(invoice.items || []).map((item, index) => (
            <tr key={index} className="border-b align-top">
              <td className="py-1.5 pr-2 wrap-break-word">{item.description}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{item.quantity}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{money(item.unitPrice)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{item.taxRate || 0}%</td>
              <td className="py-1.5 pl-2 text-right tabular-nums">{money(invoiceTotals({ items: [item] }).subtotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="ml-auto grid w-full max-w-xs grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
        <dt className="text-muted-foreground">Subtotal</dt><dd className="text-right">{money(totals.subtotal)}</dd>
        <dt className="text-muted-foreground">Tax</dt><dd className="text-right">{money(totals.tax)}</dd>
        {totals.discount > 0 && <><dt className="text-muted-foreground">Discount</dt><dd className="text-right">−{money(totals.discount)}</dd></>}
        <dt className="border-t pt-1 font-semibold">Total</dt><dd className="border-t pt-1 text-right font-semibold">{money(totals.total)}</dd>
        {totals.paid > 0 && <><dt className="text-muted-foreground">Paid</dt><dd className="text-right">−{money(totals.paid)}</dd></>}
        <dt className="font-semibold">Balance due</dt><dd className="text-right font-semibold">{money(totals.balance)}</dd>
      </dl>
      {invoice.payments?.length > 0 && (
        <section>
          <h3 className="mb-1 font-medium">Payments</h3>
          <ul className="grid gap-0.5">
            {invoice.payments.map((p) => (
              <li key={p._id} className="flex flex-wrap justify-between gap-2">
                <span className="tabular-nums">{formatDate(p.paidAt)} · {label(p.method)}{p.reference ? ` · ${p.reference}` : ""}</span>
                <span className="tabular-nums">{money(p.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {invoice.notes && <p className="whitespace-pre-line wrap-break-word text-muted-foreground">{invoice.notes}</p>}
    </article>
  )
}

/** Preview with a Print button. Printing swaps the page for just the invoice (see .invoice-print-sheet in index.css). */
export function InvoicePrintDialog({ invoice, onClose }) {
  const [sheet, setSheet] = useState(null)
  useEffect(() => {
    const node = document.createElement("div")
    node.className = "invoice-print-sheet"
    node.setAttribute("aria-hidden", "true")
    document.body.appendChild(node)
    setSheet(node)
    return () => { node.remove(); document.body.classList.remove("invoice-printing") }
  }, [])

  function print() {
    const done = () => document.body.classList.remove("invoice-printing")
    document.body.classList.add("invoice-printing")
    window.addEventListener("afterprint", done, { once: true })
    window.print()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Invoice {invoice.number}</DialogTitle>
          <DialogDescription>Print it, or choose “Save as PDF” in the print window.</DialogDescription>
        </DialogHeader>
        <InvoiceView invoice={invoice} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={print}><Printer data-icon="inline-start" /> Print</Button>
        </DialogFooter>
      </DialogContent>
      {sheet && createPortal(<InvoiceView invoice={invoice} />, sheet)}
    </Dialog>
  )
}
