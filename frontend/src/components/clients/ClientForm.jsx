import { useId, useState } from "react"
import { Link } from "react-router-dom"
import { LoaderCircle, TriangleAlert } from "lucide-react"
import { toast } from "sonner"

import { createClient, errorMessage, updateClient } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { ErrorNotice, Field } from "./shared.jsx"
import { SENTIMENTS, SOURCES, STATUSES, TIERS, label, options, parseTags } from "./format.js"

const statusOptions = options(STATUSES)
const tierOptions = options(TIERS)
const sourceOptions = options(SOURCES)
const sentimentOptions = options(SENTIMENTS)

const start = (client) => ({
  name: client?.name || "",
  legalName: client?.legalName || "",
  status: client?.status || "lead",
  tier: client?.tier || "standard",
  industry: client?.industry || "",
  source: client?.source || "other",
  website: client?.website || "",
  email: client?.email || "",
  phone: client?.phone || "",
  line1: client?.address?.line1 || "",
  city: client?.address?.city || "",
  region: client?.address?.region || "",
  postalCode: client?.address?.postalCode || "",
  country: client?.address?.country || "",
  tags: (client?.tags || []).join(", "),
  description: client?.description || "",
  ownerId: client?.ownerId ? String(client.ownerId) : "",
  currency: client?.currency || "USD",
  paymentTermsDays: String(client?.paymentTermsDays ?? 30),
  taxId: client?.taxId || "",
  sentiment: client?.sentiment || "neutral",
  color: client?.color || "#6366f1",
  logoUrl: client?.logoUrl || "",
  custom: { ...(client?.custom || {}) },
})

function payload(values, defs, editing) {
  const { line1, city, region, postalCode, country, tags, ownerId, paymentTermsDays, custom, ...rest } = values
  const data = {
    ...rest,
    tags: parseTags(tags),
    paymentTermsDays: Number(paymentTermsDays) || 0,
    address: { line1, city, region, postalCode, country },
    currency: values.currency.trim().toUpperCase(),
  }
  if (ownerId) data.ownerId = ownerId
  const customValues = {}
  for (const def of defs) {
    const value = custom[def.key]
    if (value === undefined || value === "") {
      if (editing) customValues[def.key] = ""
    } else customValues[def.key] = def.type === "number" ? Number(value) : value
  }
  if (Object.keys(customValues).length) data.custom = customValues
  return data
}

/** Create or edit dialog. On create, a likely duplicate is shown first and can be overridden. */
export function ClientForm({ client, fields = [], members = [], onClose, onSaved }) {
  const editing = Boolean(client)
  const [values, setValues] = useState(() => start(client))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [duplicates, setDuplicates] = useState(null)
  const formId = useId()
  const set = (name) => (event) => {
    setDuplicates(null)
    setValues((old) => ({ ...old, [name]: event.target.value }))
  }
  const setCustom = (key, value) => setValues((old) => ({ ...old, custom: { ...old.custom, [key]: value } }))

  async function submit(event, force = false) {
    event?.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const data = payload(values, fields, editing)
      const res = editing ? await updateClient(client._id, data) : await createClient({ ...data, ...(force && { force: true }) })
      toast.success(editing ? `“${res.data.data.client.name}” saved` : `“${res.data.data.client.name}” created`)
      onSaved(res.data.data.client)
      onClose()
    } catch (err) {
      const found = err.response?.data?.details?.duplicates
      if (err.response?.status === 409 && found?.length) setDuplicates(found)
      else setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const select = (name, list, extra) => (id) => (
    <select id={id} className={fieldClass} value={values[name]} onChange={set(name)} {...extra}>
      {list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
  const input = (name, extra) => (id) => <input id={id} className={fieldClass} value={values[name]} onChange={set(name)} {...extra} />

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit client" : "New client"}</DialogTitle>
          <DialogDescription>
            {editing ? "Update the client’s profile, ownership, and billing terms." : "Add a company you work with. You can add contacts, deals, and invoices afterwards."}
          </DialogDescription>
        </DialogHeader>
        <form id={formId} className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
          <Field label="Name" className="sm:col-span-2">{input("name", { required: true, maxLength: 120 })}</Field>
          <Field label="Legal name">{input("legalName", { maxLength: 160 })}</Field>
          <Field label="Industry">{input("industry", { maxLength: 80 })}</Field>
          <Field label="Status">{select("status", statusOptions)}</Field>
          <Field label="Tier">{select("tier", tierOptions)}</Field>
          <Field label="Source">{select("source", sourceOptions)}</Field>
          <Field label="Sentiment">{select("sentiment", sentimentOptions)}</Field>
          <Field label="Owner" hint={editing ? undefined : "Defaults to you."}>
            {(id) => (
              <select id={id} className={fieldClass} value={values.ownerId} onChange={set("ownerId")}>
                <option value="">{editing ? "No change" : "Me"}</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            )}
          </Field>
          <Field label="Tags" hint="Separate with commas.">{input("tags")}</Field>
          <Field label="Website">{input("website", { type: "url", placeholder: "https://", maxLength: 300 })}</Field>
          <Field label="Email">{input("email", { type: "email", maxLength: 160 })}</Field>
          <Field label="Phone">{input("phone", { type: "tel", maxLength: 40 })}</Field>
          <Field label="Street address">{input("line1", { maxLength: 120 })}</Field>
          <Field label="City">{input("city", { maxLength: 80 })}</Field>
          <Field label="State or region">{input("region", { maxLength: 80 })}</Field>
          <Field label="Postal code">{input("postalCode", { maxLength: 20 })}</Field>
          <Field label="Country">{input("country", { maxLength: 80 })}</Field>
          <Field label="Currency" hint="Three-letter code, like USD.">{input("currency", { required: true, maxLength: 3, minLength: 3 })}</Field>
          <Field label="Payment terms (days)">{input("paymentTermsDays", { type: "number", min: 0, max: 120 })}</Field>
          <Field label="Tax ID">{input("taxId", { maxLength: 40 })}</Field>
          <Field label="Logo URL">{input("logoUrl", { type: "url", maxLength: 300 })}</Field>
          <Field label="Color">{(id) => <input id={id} type="color" className={cn(fieldClass, "p-1")} value={values.color} onChange={set("color")} />}</Field>
          <Field label="Description" className="sm:col-span-2">
            {(id) => <textarea id={id} rows={3} maxLength={2000} className={cn(fieldClass, "h-auto py-2")} value={values.description} onChange={set("description")} />}
          </Field>
          {fields.map((def) => (
            <Field key={def.key} label={def.label}>
              {(id) => def.type === "select" ? (
                <select id={id} className={fieldClass} value={values.custom[def.key] ?? ""} onChange={(e) => setCustom(def.key, e.target.value)}>
                  <option value="">—</option>
                  {def.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : (
                <input id={id} className={fieldClass} value={values.custom[def.key] ?? ""} onChange={(e) => setCustom(def.key, e.target.value)}
                  type={{ number: "number", date: "date", url: "url" }[def.type] || "text"} step={def.type === "number" ? "any" : undefined} />
              )}
            </Field>
          ))}
          {duplicates && (
            <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm sm:col-span-2">
              <p className="flex items-center gap-2 font-medium"><TriangleAlert className="size-4" aria-hidden="true" /> This looks like a client you already have</p>
              <ul className="mt-2 list-disc space-y-0.5 pl-5">
                {duplicates.map((d) => (
                  <li key={d._id}>
                    <Link to={`/clients/${d._id}`} className="font-medium underline-offset-2 hover:underline" onClick={onClose}>{d.name}</Link>
                    {d.website && <span className="text-muted-foreground"> · {d.website}</span>}
                    <span className="text-muted-foreground"> · {label(d.status)}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-muted-foreground">Open the existing client, or create this one anyway.</p>
            </div>
          )}
          {error && <div className="sm:col-span-2"><ErrorNotice message={error} /></div>}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          {duplicates ? (
            <Button type="button" disabled={busy} onClick={() => submit(null, true)}>
              {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Create anyway
            </Button>
          ) : (
            <Button type="submit" form={formId} disabled={busy}>
              {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{editing ? "Save changes" : "Create client"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
