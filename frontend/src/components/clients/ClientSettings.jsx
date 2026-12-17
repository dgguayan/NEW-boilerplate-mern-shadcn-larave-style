import { useState } from "react"
import { LoaderCircle, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { cn } from "@/lib/utils"
import { FIELD_TYPES, fieldKey, options } from "./format.js"
import { ErrorNotice, Field } from "./shared.jsx"

const typeOptions = options(FIELD_TYPES)
const inputType = { number: "number", date: "date", url: "url" }

function FieldValues({ client, fields, canEdit, onSaved }) {
  const [custom, setCustom] = useState(() => ({ ...(client.custom || {}) }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const data = {}
    for (const def of fields) {
      const value = custom[def.key]
      data[def.key] = value === undefined || value === "" ? "" : def.type === "number" ? Number(value) : value
    }
    try {
      await clientsApi.updateClient(client._id, { custom: data })
      toast.success("Custom fields saved")
      onSaved()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Custom fields</CardTitle>
        <CardDescription>Details your workspace tracks for every client.</CardDescription>
      </CardHeader>
      <CardContent>
        {fields.length === 0 && <p className="text-sm text-muted-foreground">No custom fields yet.{" "}An administrator can add them below.</p>}
        {fields.length > 0 && (
          <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
            {fields.map((def) => (
              <Field key={def.key} label={def.label}>
                {(id) => def.type === "select" ? (
                  <select id={id} className={fieldClass} disabled={!canEdit} value={custom[def.key] ?? ""} onChange={(e) => setCustom((old) => ({ ...old, [def.key]: e.target.value }))}>
                    <option value="">—</option>
                    {def.options.map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                ) : (
                  <input id={id} className={fieldClass} disabled={!canEdit} type={inputType[def.type] || "text"} step={def.type === "number" ? "any" : undefined}
                    value={custom[def.key] ?? ""} onChange={(e) => setCustom((old) => ({ ...old, [def.key]: e.target.value }))} />
                )}
              </Field>
            ))}
            {error && <div className="sm:col-span-2"><ErrorNotice message={error} /></div>}
            {canEdit && (
              <div className="flex justify-end sm:col-span-2">
                <Button type="submit" disabled={busy}>{busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Save changes</Button>
              </div>
            )}
          </form>
        )}
      </CardContent>
    </Card>
  )
}

const draftOf = (def) => ({ ...def, optionsText: (def.options || []).join(", "), existing: true })

function FieldDefinitions({ fields, onSaved }) {
  const [rows, setRows] = useState(() => fields.map(draftOf))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const update = (index, patch) => setRows((old) => old.map((row, i) => (i === index ? { ...row, ...patch } : row)))

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const payload = rows.map((row) => ({
      key: row.existing ? row.key : fieldKey(row.label), label: row.label.trim(), type: row.type,
      options: row.type === "select" ? row.optionsText.split(",").map((o) => o.trim()).filter(Boolean) : [],
    }))
    try {
      const res = await clientsApi.putFields(payload)
      toast.success("Custom field definitions saved")
      const saved = res.data.data.fields
      setRows(saved.map(draftOf))
      onSaved(saved)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Field definitions</CardTitle>
        <CardDescription>Shared by every client in the workspace. Removing a field hides its values; it doesn’t delete them.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="grid gap-3" onSubmit={submit}>
          {rows.length === 0 && <p className="text-sm text-muted-foreground">No fields yet. Add one, such as “Contract renewal” or “Account tier”.</p>}
          {rows.map((row, index) => (
            <div key={row.key || `new-${index}`} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[1fr_10rem_1fr_auto] sm:items-end">
              <Field label="Label">{(id) => <input id={id} className={fieldClass} required maxLength={60} value={row.label} onChange={(e) => update(index, { label: e.target.value })} />}</Field>
              <Field label="Type">
                {(id) => (
                  <select id={id} className={fieldClass} value={row.type} onChange={(e) => update(index, { type: e.target.value })}>
                    {typeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                )}
              </Field>
              <Field label="Options" hint={row.type === "select" ? "Separate with commas." : undefined}>
                {(id) => <input id={id} className={cn(fieldClass)} disabled={row.type !== "select"} required={row.type === "select"} value={row.type === "select" ? row.optionsText : ""} onChange={(e) => update(index, { optionsText: e.target.value })} />}
              </Field>
              <Button type="button" variant="outline" size="icon" aria-label={`Remove ${row.label || "field"}`} onClick={() => setRows((old) => old.filter((_, i) => i !== index))}><Trash2 /></Button>
            </div>
          ))}
          {error && <ErrorNotice message={error} />}
          <div className="flex flex-wrap justify-between gap-2">
            <Button type="button" variant="outline" disabled={rows.length >= 30} onClick={() => setRows((old) => [...old, { key: "", label: "", type: "text", optionsText: "", existing: false }])}>
              <Plus data-icon="inline-start" /> Add field
            </Button>
            <Button type="submit" disabled={busy || rows.some((r) => !r.existing && !fieldKey(r.label))}>
              {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Save fields
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

export function ClientSettings({ client, fields, canEdit, isAdmin, onSaved, onFieldsChanged }) {
  return (
    <div className="grid gap-4 pt-4">
      <FieldValues key={client.updatedAt} client={client} fields={fields} canEdit={canEdit} onSaved={onSaved} />
      {isAdmin && <FieldDefinitions fields={fields} onSaved={onFieldsChanged} />}
    </div>
  )
}
