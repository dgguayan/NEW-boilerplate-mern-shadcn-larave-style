import { useId, useMemo, useState } from "react"
import { AtSign, Cog, LoaderCircle, Mail, MoreHorizontal, NotebookPen, Pencil, Phone, Pin, PinOff, Trash2, Users } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass, Pagination, RelativeTime } from "@/components/admin/shared"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/hooks/useAuth"
import { cn } from "@/lib/utils"
import { ENTRY_KINDS, fromDateInput, insertMention, label, mentionedIds, options, toDateTimeInput } from "./format.js"
import { ErrorNotice, Field } from "./shared.jsx"
import { useLoad } from "./useLoad.js"

export const ENTRY_ICONS = { note: NotebookPen, call: Phone, email: Mail, meeting: Users, system: Cog }
const kindOptions = options(ENTRY_KINDS)
const filterOptions = [{ value: "", label: "All activity" }, ...options([...ENTRY_KINDS, "system"])]

/** Composer and editor for one timeline entry: kind, date, contacts, @mentions, pin. */
function EntryForm({ clientId, entry, members, contacts, onDone, onCancel, inDialog, formId }) {
  const editing = Boolean(entry)
  const [values, setValues] = useState(() => ({
    kind: entry?.kind || "note",
    body: entry?.body || "",
    occurredAt: toDateTimeInput(entry?.occurredAt || new Date().toISOString()),
    contactIds: (entry?.contactIds || []).map(String),
    pinned: Boolean(entry?.pinned),
  }))
  const [picked, setPicked] = useState(() => (entry?.mentions || []).map((id) => members.find((m) => String(m.id) === String(id))).filter(Boolean))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const set = (name) => (event) => setValues((old) => ({ ...old, [name]: event.target.value }))

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const data = {
      kind: values.kind, body: values.body, contactIds: values.contactIds, pinned: values.pinned,
      mentions: mentionedIds(values.body, picked),
      ...(fromDateInput(values.occurredAt) && { occurredAt: fromDateInput(values.occurredAt) }),
    }
    try {
      if (editing) await clientsApi.updateActivity(clientId, entry._id, data)
      else await clientsApi.addActivity(clientId, data)
      toast.success(editing ? "Entry saved" : "Added to the timeline")
      if (!editing) setValues((old) => ({ ...old, body: "", pinned: false, contactIds: [] }))
      if (!editing) setPicked([])
      onDone()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const mention = (member) => {
    setValues((old) => ({ ...old, body: insertMention(old.body, member.name) }))
    setPicked((old) => (old.some((p) => p.id === member.id) ? old : [...old, member]))
  }

  return (
    <form id={formId} className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
      <Field label="Type">
        {(id) => (
          <select id={id} className={fieldClass} value={values.kind} onChange={set("kind")}>
            {kindOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        )}
      </Field>
      <Field label="When">{(id) => <input id={id} type="datetime-local" className={cn(fieldClass, "tabular-nums")} value={values.occurredAt} onChange={set("occurredAt")} />}</Field>
      <Field label="Details" className="sm:col-span-2">
        {(id) => <textarea id={id} rows={3} required maxLength={5000} className={cn(fieldClass, "h-auto py-2")} value={values.body} onChange={set("body")} placeholder="What happened? Use @ to mention a teammate." />}
      </Field>
      {contacts.length > 0 && (
        <fieldset className="min-w-0 space-y-1 sm:col-span-2">
          <legend className="text-sm font-medium">Contacts involved</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {contacts.map((contact) => (
              <label key={contact._id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={values.contactIds.includes(String(contact._id))}
                  onChange={(e) => setValues((old) => ({ ...old, contactIds: e.target.checked ? [...old.contactIds, String(contact._id)] : old.contactIds.filter((c) => c !== String(contact._id)) }))} />
                {contact.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {error && <div className="sm:col-span-2"><ErrorNotice message={error} /></div>}
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" disabled={!members.length}><AtSign data-icon="inline-start" /> Mention</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-64 overflow-y-auto">
            <DropdownMenuLabel>Mention a teammate</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {members.map((member) => <DropdownMenuItem key={member.id} onSelect={() => mention(member)}>{member.name}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={values.pinned} onChange={(e) => setValues((old) => ({ ...old, pinned: e.target.checked }))} />
          Pin to the top
        </label>
        {!inDialog && (
          <div className="ml-auto flex gap-2">
            {onCancel && <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>}
            <Button type="submit" disabled={busy || !values.body.trim()}>
              {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Add to timeline
            </Button>
          </div>
        )}
      </div>
    </form>
  )
}

function EditEntryDialog({ clientId, entry, members, contacts, onClose, onSaved }) {
  const formId = useId()
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit entry</DialogTitle>
          <DialogDescription>Change what was logged on the timeline.</DialogDescription>
        </DialogHeader>
        <EntryForm formId={formId} inDialog clientId={clientId} entry={entry} members={members} contacts={contacts} onDone={() => { onSaved(); onClose() }} />
        <DialogFooter>
          <Button variant="outline" type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId}>Save changes</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ClientActivity({ client, canEdit, members, onChanged }) {
  const { user } = useAuth()
  const [kind, setKind] = useState("")
  const [page, setPage] = useState(1)
  const [state, reload] = useLoad(() => clientsApi.listActivity(client._id, { page, ...(kind && { kind }) }).then((r) => r.data.data), [client._id, page, kind])
  const [contactState] = useLoad(() => clientsApi.listContacts(client._id).then((r) => r.data.data.items), [client._id])
  const contacts = useMemo(() => contactState.value || [], [contactState.value])
  const [editing, setEditing] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const names = useMemo(() => new Map(members.map((m) => [String(m.id), m.name])), [members])
  const contactNames = useMemo(() => new Map(contacts.map((c) => [String(c._id), c.name])), [contacts])
  const changed = () => { reload(); onChanged?.() }

  async function run(action, success) {
    try {
      await action()
      if (success) toast.success(success)
      changed()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const mine = (entry) => String(entry.authorId) === String(user?.id)

  return (
    <div className="grid gap-4 pt-4">
      <Card className="py-4">
        <CardContent className="px-4">
          <h2 className="mb-3 text-sm font-medium">Log activity</h2>
          <EntryForm clientId={client._id} members={members} contacts={contacts} onDone={() => { setPage(1); changed() }} />
        </CardContent>
      </Card>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="activity-kind" className="text-sm font-medium">Show</label>
        <select id="activity-kind" className={cn(fieldClass, "w-auto")} value={kind} onChange={(e) => { setKind(e.target.value); setPage(1) }}>
          {filterOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {state.value && <span className="text-sm text-muted-foreground tabular-nums">{state.value.total} {state.value.total === 1 ? "entry" : "entries"}</span>}
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {!state.value && !state.error && <Skeleton className="h-24 w-full" />}
      {state.value?.items.length === 0 && (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          {kind ? `No ${label(kind).toLowerCase()} entries yet.` : "Nothing logged yet. Record the first call, email, meeting, or note above."}
        </p>
      )}
      <ol className="grid gap-3">
        {state.value?.items.map((entry) => {
          const Icon = ENTRY_ICONS[entry.kind] || ENTRY_ICONS.note
          const system = entry.kind === "system"
          const mayEdit = !system && (mine(entry) || canEdit)
          const mayDelete = system ? canEdit : mayEdit
          return (
            <li key={entry._id}>
              <Card className="py-3">
                <CardContent className="flex items-start gap-3 px-4">
                  <span className="mt-0.5 rounded-md bg-muted p-1.5"><Icon className="size-4" aria-hidden="true" /></span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                      <span className="font-medium">{label(entry.kind)}</span>
                      <span className="text-muted-foreground">{system ? "System" : names.get(String(entry.authorId)) || "Someone"}</span>
                      <span className="text-muted-foreground"><RelativeTime value={entry.occurredAt} /></span>
                      {entry.pinned && <Badge variant="secondary" className="gap-1"><Pin className="size-3" aria-hidden="true" /> Pinned</Badge>}
                    </p>
                    <p className="text-sm whitespace-pre-wrap wrap-break-word">{entry.body}</p>
                    {entry.contactIds?.length > 0 && (
                      <p className="text-xs text-muted-foreground">With {entry.contactIds.map((id) => contactNames.get(String(id))).filter(Boolean).join(", ") || "removed contacts"}</p>
                    )}
                  </div>
                  {(mayEdit || mayDelete) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label="Entry actions"><MoreHorizontal /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {mayEdit && <DropdownMenuItem onSelect={() => setEditing(entry)}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>}
                        {mayEdit && (
                          <DropdownMenuItem onSelect={() => run(() => clientsApi.updateActivity(client._id, entry._id, { pinned: !entry.pinned }), entry.pinned ? "Unpinned" : "Pinned to the top")}>
                            {entry.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />} {entry.pinned ? "Unpin" : "Pin to the top"}
                          </DropdownMenuItem>
                        )}
                        {mayDelete && (
                          <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({
                            title: "Delete this entry?", description: "It is removed from the timeline. This can’t be undone.", action: "Delete entry", destructive: true,
                            onConfirm: () => run(() => clientsApi.deleteActivity(client._id, entry._id), "Entry deleted"),
                          })}><Trash2 aria-hidden="true" /> Delete</DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </CardContent>
              </Card>
            </li>
          )
        })}
      </ol>
      {state.value && state.value.pages > 1 && <Pagination page={state.value.page} pages={state.value.pages} total={state.value.total} label="entries" onPage={setPage} />}
      {editing && <EditEntryDialog clientId={client._id} entry={editing} members={members} contacts={contacts} onClose={() => setEditing(null)} onSaved={changed} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
