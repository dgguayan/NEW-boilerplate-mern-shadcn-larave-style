import { useId, useState } from "react"
import { LoaderCircle, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { DEAL_STAGES, formatDate, formatMoney, fromDateInput, options, STAGE_PROBABILITY, toDateInput } from "./format.js"
import { ErrorNotice, Field, StageBadge } from "./shared.jsx"
import { useLoad } from "./useLoad.js"

const stageOptions = options(DEAL_STAGES)

/** Asks why a deal was lost; resolves through onSubmit(reason). */
export function LostDialog({ deal, onSubmit, onClose }) {
  const formId = useId()
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSubmit(reason.trim())
      onClose(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(false)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Why was “{deal.title}” lost?</DialogTitle>
          <DialogDescription>The reason stays on the deal and in the client’s timeline.</DialogDescription>
        </DialogHeader>
        <form id={formId} className="grid gap-3" onSubmit={submit}>
          <Field label="Reason">{(id) => <textarea id={id} className={cn(fieldClass, "min-h-20")} required maxLength={300} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={() => onClose(false)}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy || !reason.trim()}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Mark as lost
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Add or edit a deal. Pass `client` for a known client, or `clients` to choose one. */
export function DealDialog({ deal, client, clients, members, onClose, onSaved }) {
  const editing = Boolean(deal)
  const formId = useId()
  const [values, setValues] = useState({
    clientId: client?._id || "", title: deal?.title || "", value: deal ? String(deal.value ?? 0) : "", currency: deal?.currency || client?.currency || "USD",
    stage: deal?.stage || "lead", expectedCloseAt: toDateInput(deal?.expectedCloseAt), ownerId: deal?.ownerId ? String(deal.ownerId) : "", lostReason: deal?.lostReason || "",
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (name) => (event) => setValues((old) => ({ ...old, [name]: event.target.value }))

  function pickClient(event) {
    const picked = clients.find((c) => c._id === event.target.value)
    setValues((old) => ({ ...old, clientId: event.target.value, currency: picked?.currency || old.currency }))
  }

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const data = {
      title: values.title, value: Number(values.value || 0), currency: values.currency, stage: values.stage,
      expectedCloseAt: fromDateInput(values.expectedCloseAt), ownerId: values.ownerId || null,
      ...(values.stage === "lost" && { lostReason: values.lostReason }),
    }
    try {
      if (editing) await clientsApi.updateDeal(deal._id, data)
      else await clientsApi.addDeal(values.clientId, data)
      toast.success(editing ? "Deal saved" : `“${values.title}” added`)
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
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit deal" : "Add deal"}</DialogTitle>
          <DialogDescription>A sales opportunity. Its stage sets the chance of winning, which feeds the forecast.</DialogDescription>
        </DialogHeader>
        <form id={formId} className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
          {clients && !editing && (
            <Field label="Client" className="sm:col-span-2">
              {(id) => (
                <select id={id} className={fieldClass} required value={values.clientId} onChange={pickClient}>
                  <option value="">Choose a client</option>
                  {clients.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                </select>
              )}
            </Field>
          )}
          <Field label="Title" className="sm:col-span-2">{(id) => <input id={id} className={fieldClass} required maxLength={200} value={values.title} onChange={set("title")} />}</Field>
          <Field label="Value">{(id) => <input id={id} type="number" min="0" step="0.01" className={cn(fieldClass, "tabular-nums")} required value={values.value} onChange={set("value")} />}</Field>
          <Field label="Currency">{(id) => <input id={id} className={cn(fieldClass, "uppercase")} required minLength={3} maxLength={3} pattern="[A-Za-z]{3}" value={values.currency} onChange={set("currency")} />}</Field>
          <Field label="Stage" hint={`${STAGE_PROBABILITY[values.stage]}% chance of winning`}>
            {(id) => (
              <select id={id} className={fieldClass} value={values.stage} onChange={set("stage")}>
                {stageOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            )}
          </Field>
          <Field label="Expected close">{(id) => <input id={id} type="date" className={cn(fieldClass, "tabular-nums")} value={values.expectedCloseAt} onChange={set("expectedCloseAt")} />}</Field>
          <Field label="Owner" className="sm:col-span-2">
            {(id) => (
              <select id={id} className={fieldClass} value={values.ownerId} onChange={set("ownerId")}>
                <option value="">Me</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            )}
          </Field>
          {values.stage === "lost" && (
            <Field label="Why was it lost?" className="sm:col-span-2">
              {(id) => <textarea id={id} className={cn(fieldClass, "min-h-16")} required maxLength={300} value={values.lostReason} onChange={set("lostReason")} />}
            </Field>
          )}
          {error && <div className="sm:col-span-2"><ErrorNotice message={error} /></div>}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{editing ? "Save changes" : "Add deal"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The Deals tab of a client profile (manager and above only). */
export function ClientDeals({ client, canEdit, members, onChanged }) {
  const [state, reload] = useLoad(() => clientsApi.listClientDeals(client._id).then((r) => r.data.data.items), [client._id])
  const [dialog, setDialog] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const changed = () => { reload(); onChanged?.() }

  const askDelete = (deal) => setConfirm({
    title: `Delete “${deal.title}”?`, description: "The deal is removed from the pipeline. This can’t be undone.", action: "Delete deal", destructive: true,
    onConfirm: async () => {
      try {
        await clientsApi.deleteDeal(deal._id)
        toast.success("Deal deleted")
        changed()
      } catch (err) {
        toast.error(errorMessage(err))
      }
    },
  })

  return (
    <div className="grid gap-3 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Every opportunity with this client, open or closed.</p>
        {canEdit && <Button className="ml-auto" onClick={() => setDialog({})}><Plus data-icon="inline-start" /> Add deal</Button>}
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {!state.value && !state.error && <Skeleton className="h-24 w-full" />}
      {state.value?.length === 0 && <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">No deals yet. Add one to start tracking this opportunity.</p>}
      <ul className="grid gap-2">
        {state.value?.map((deal) => (
          <li key={deal._id}>
            <Card className="py-3">
              <CardContent className="flex flex-wrap items-center gap-3 px-4">
                <div className="min-w-0 flex-1">
                  <p className="wrap-break-word font-medium">{deal.title}</p>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="tabular-nums">{deal.probability ?? STAGE_PROBABILITY[deal.stage]}% likely</span>
                    {deal.expectedCloseAt && <span className="tabular-nums">Expected {formatDate(deal.expectedCloseAt)}</span>}
                    {deal.closedAt && <span className="tabular-nums">Closed {formatDate(deal.closedAt)}</span>}
                    {deal.stage === "lost" && deal.lostReason && <span>Reason: {deal.lostReason}</span>}
                  </p>
                </div>
                <StageBadge value={deal.stage} />
                <span className="font-medium tabular-nums">{formatMoney(deal.value, deal.currency)}</span>
                {canEdit && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${deal.title}`}><MoreHorizontal /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setDialog(deal)}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onSelect={() => askDelete(deal)}><Trash2 aria-hidden="true" /> Delete</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      {dialog && <DealDialog deal={dialog._id ? dialog : null} client={client} members={members} onClose={() => setDialog(null)} onSaved={changed} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
