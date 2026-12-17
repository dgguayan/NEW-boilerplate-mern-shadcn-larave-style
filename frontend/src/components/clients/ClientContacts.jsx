import { useId, useState } from "react"
import { Archive, ArchiveRestore, LoaderCircle, Mail, MoreHorizontal, Pencil, Phone, Plus, Star, Trash2 } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { CONTACT_ROLES, label, options } from "./format.js"
import { ErrorNotice, Field } from "./shared.jsx"
import { useLoad } from "./useLoad.js"

const roleOptions = options(CONTACT_ROLES)

function ContactDialog({ clientId, contact, onClose, onSaved }) {
  const editing = Boolean(contact)
  const formId = useId()
  const [values, setValues] = useState({
    name: contact?.name || "", jobTitle: contact?.jobTitle || "", email: contact?.email || "", phone: contact?.phone || "",
    role: contact?.role || "other", notes: contact?.notes || "", isPrimary: Boolean(contact?.isPrimary),
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (name) => (event) => setValues((old) => ({ ...old, [name]: event.target.value }))

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const data = { ...values }
      if (editing) await clientsApi.updateContact(clientId, contact._id, data)
      else await clientsApi.addContact(clientId, data)
      toast.success(editing ? `“${values.name}” saved` : `“${values.name}” added`)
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
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit contact" : "Add contact"}</DialogTitle>
          <DialogDescription>People at this client you work with.</DialogDescription>
        </DialogHeader>
        <form id={formId} className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
          <Field label="Name" className="sm:col-span-2">{(id) => <input id={id} className={fieldClass} required maxLength={120} value={values.name} onChange={set("name")} />}</Field>
          <Field label="Job title">{(id) => <input id={id} className={fieldClass} maxLength={120} value={values.jobTitle} onChange={set("jobTitle")} />}</Field>
          <Field label="Role">
            {(id) => (
              <select id={id} className={fieldClass} value={values.role} onChange={set("role")}>
                {roleOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            )}
          </Field>
          <Field label="Email">{(id) => <input id={id} type="email" className={fieldClass} maxLength={160} value={values.email} onChange={set("email")} />}</Field>
          <Field label="Phone">{(id) => <input id={id} type="tel" className={fieldClass} maxLength={40} value={values.phone} onChange={set("phone")} />}</Field>
          <Field label="Notes" className="sm:col-span-2">
            {(id) => <textarea id={id} rows={3} maxLength={1000} className={cn(fieldClass, "h-auto py-2")} value={values.notes} onChange={set("notes")} />}
          </Field>
          <Field label="Primary contact" className="sm:col-span-2">
            {(id) => (
              <label htmlFor={id} className="flex items-center gap-2 text-sm font-normal">
                <input id={id} type="checkbox" checked={values.isPrimary} onChange={(e) => setValues((old) => ({ ...old, isPrimary: e.target.checked }))} />
                Make this the main person to reach
              </label>
            )}
          </Field>
          {error && <div className="sm:col-span-2"><ErrorNotice message={error} /></div>}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}{editing ? "Save changes" : "Add contact"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ClientContacts({ client, canEdit, onChanged }) {
  const [showArchived, setShowArchived] = useState(false)
  const [state, reload] = useLoad(() => clientsApi.listContacts(client._id, { archived: showArchived }).then((r) => r.data.data.items), [client._id, showArchived])
  const [dialog, setDialog] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const changed = () => { reload(); onChanged?.() }

  async function run(action, success) {
    try {
      await action()
      toast.success(success)
      changed()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  return (
    <div className="grid gap-3 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Contact list" className="flex gap-1">
          <Button size="sm" variant={showArchived ? "ghost" : "secondary"} aria-pressed={!showArchived} onClick={() => setShowArchived(false)}>Current</Button>
          <Button size="sm" variant={showArchived ? "secondary" : "ghost"} aria-pressed={showArchived} onClick={() => setShowArchived(true)}>Archived</Button>
        </div>
        {canEdit && <Button className="ml-auto" onClick={() => setDialog({})}><Plus data-icon="inline-start" /> Add contact</Button>}
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {!state.value && !state.error && <Skeleton className="h-24 w-full" />}
      {state.value?.length === 0 && (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          {showArchived ? "No archived contacts." : canEdit ? "No contacts yet. Add the people you work with at this client." : "No contacts yet."}
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {state.value?.map((contact) => (
          <Card key={contact._id} className="py-3">
            <CardContent className="space-y-2 px-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium wrap-break-word">
                    {contact.name}
                    {contact.isPrimary && <Badge variant="secondary" className="gap-1"><Star className="size-3 fill-amber-400 text-amber-500" aria-hidden="true" /> Primary</Badge>}
                  </p>
                  {contact.jobTitle && <p className="text-sm text-muted-foreground">{contact.jobTitle}</p>}
                </div>
                {canEdit && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${contact.name}`}><MoreHorizontal /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setDialog(contact)}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>
                      {!contact.archivedAt && !contact.isPrimary && (
                        <DropdownMenuItem onSelect={() => run(() => clientsApi.updateContact(client._id, contact._id, { isPrimary: true }), `“${contact.name}” is now the primary contact`)}>
                          <Star aria-hidden="true" /> Make primary
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onSelect={() => run(() => clientsApi.updateContact(client._id, contact._id, { archived: !contact.archivedAt }), contact.archivedAt ? `“${contact.name}” restored` : `“${contact.name}” archived`)}>
                        {contact.archivedAt ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />} {contact.archivedAt ? "Restore" : "Archive"}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({
                        title: `Remove “${contact.name}”?`,
                        description: "The contact is removed from this client and from the timeline entries that mention them. This can’t be undone.",
                        action: "Remove contact", destructive: true,
                        onConfirm: () => run(() => clientsApi.deleteContact(client._id, contact._id), `“${contact.name}” removed`),
                      })}><Trash2 aria-hidden="true" /> Remove</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              <Badge variant="outline">{label(contact.role)}</Badge>
              {contact.email && <p className="flex items-center gap-2 text-sm"><Mail className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><a className="min-w-0 truncate underline-offset-2 hover:underline" href={`mailto:${contact.email}`}>{contact.email}</a></p>}
              {contact.phone && <p className="flex items-center gap-2 text-sm"><Phone className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><a className="tabular-nums underline-offset-2 hover:underline" href={`tel:${contact.phone}`}>{contact.phone}</a></p>}
              {contact.notes && <p className="text-sm text-muted-foreground wrap-break-word">{contact.notes}</p>}
            </CardContent>
          </Card>
        ))}
      </div>
      {dialog && <ContactDialog clientId={client._id} contact={dialog._id ? dialog : null} onClose={() => setDialog(null)} onSaved={changed} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
