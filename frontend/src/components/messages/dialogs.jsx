import { useEffect, useMemo, useRef, useState } from "react"
import { Check, LoaderCircle, Search, Users } from "lucide-react"
import { toast } from "sonner"

import * as messagesApi from "@/api/messages.api"
import { fieldClass } from "@/components/admin/shared"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { ConversationAvatar } from "./media"
import { newClientId, plural, presenceText } from "./lib"

function Field({ id, label, hint, error, children }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
      {children}
      {hint && !error && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      {error && <p id={`${id}-error`} className="mt-1 text-xs text-destructive">{error}</p>}
    </div>
  )
}

/** Workspace members, searchable; one or several can be chosen. */
function PeoplePicker({ multiple, selected, onToggle, exclude = [], autoFocus }) {
  const [people, setPeople] = useState(null)
  const [error, setError] = useState(null)
  const [query, setQuery] = useState("")

  useEffect(() => {
    let cancelled = false
    messagesApi
      .listPeople()
      .then((res) => !cancelled && setPeople(res.data.data.people))
      .catch((err) => !cancelled && setError(messagesApi.errorMessage(err, "Couldn’t load people.")))
    return () => {
      cancelled = true
    }
  }, [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (people || []).filter((p) => !exclude.includes(p.id) && (!q || p.name.toLowerCase().includes(q)))
  }, [people, query, exclude])

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input type="search" className={cn(fieldClass, "pl-8")} placeholder="Search people" aria-label="Search people" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus={autoFocus} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!people && !error && (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      )}
      {people && (
        <ul className="max-h-72 overflow-y-auto rounded-lg border" role={multiple ? "group" : "listbox"} aria-label="People">
          {shown.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">{query ? "No one matches that name." : "No one else is in this workspace yet."}</li>}
          {shown.map((p) => {
            const on = selected.includes(p.id)
            return (
              <li key={p.id}>
                <button
                  type="button"
                  role={multiple ? "checkbox" : "option"}
                  aria-checked={multiple ? on : undefined}
                  aria-selected={multiple ? undefined : on}
                  onClick={() => onToggle(p)}
                  className={cn("flex w-full items-center gap-3 px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent", on && "bg-accent/60")}
                >
                  <ConversationAvatar name={p.name} online={p.online} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.name}</span>
                    {(p.blockedByMe || p.online) && <span className="block text-xs text-muted-foreground">{p.blockedByMe ? "Blocked" : presenceText(p)}</span>}
                  </span>
                  {on && <Check className="size-4 text-primary" aria-hidden="true" />}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** Start a direct chat (one person) or create a group (a name and several people). */
export function NewChatDialog({ open, mode: initialMode = "direct", onClose, onCreated }) {
  const [mode, setMode] = useState(initialMode)
  const [selected, setSelected] = useState([])
  const [name, setName] = useState("")
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const created = useRef(false)

  useEffect(() => {
    if (!open) return
    created.current = false
    setMode(initialMode)
    setSelected([])
    setName("")
    setError(null)
  }, [open, initialMode])

  const toggle = async (person) => {
    if (mode === "direct") {
      setSaving(true)
      try {
        const res = await messagesApi.openDirect(person.id)
        created.current = true
        onCreated(res.data.data)
        onClose()
      } catch (err) {
        toast.error(messagesApi.errorMessage(err, "Couldn’t open the chat."))
      } finally {
        setSaving(false)
      }
      return
    }
    setSelected((list) => (list.includes(person.id) ? list.filter((id) => id !== person.id) : [...list, person.id]))
  }

  const create = async (e) => {
    e.preventDefault()
    if (!name.trim()) return setError("Give the group a name.")
    if (!selected.length) return setError("Choose at least one person.")
    setSaving(true)
    try {
      const res = await messagesApi.createGroup(name.trim(), selected)
      created.current = true
      onCreated(res.data.data)
      onClose()
    } catch (err) {
      setError(messagesApi.errorMessage(err, "Couldn’t create the group."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && onClose()}>
      {/* Focus goes to the new chat's message box, not back to the button that opened this. */}
      <DialogContent className="sm:max-w-md" onCloseAutoFocus={(e) => created.current && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{mode === "direct" ? "New message" : "New group"}</DialogTitle>
          <DialogDescription>{mode === "direct" ? "Choose someone in your workspace to message." : "Name the group and choose who’s in it. You’ll be its admin."}</DialogDescription>
        </DialogHeader>
        <div className="inline-flex self-start rounded-lg bg-muted p-1" role="tablist" aria-label="Chat type">
          {[["direct", "Direct message"], ["group", "Group"]].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={mode === key}
              onClick={() => setMode(key)}
              className={cn("rounded-md px-3 py-1.5 text-sm text-muted-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50", mode === key && "bg-background text-foreground shadow-sm")}
            >
              {label}
            </button>
          ))}
        </div>
        <form onSubmit={create} className="flex min-h-0 flex-col gap-3">
          {mode === "group" && (
            <Field id="group-name" label="Group name" error={error && !name.trim() ? error : null}>
              <input id="group-name" className={fieldClass} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-invalid={Boolean(error && !name.trim()) || undefined} />
            </Field>
          )}
          <PeoplePicker multiple={mode === "group"} selected={selected} onToggle={toggle} autoFocus={mode === "direct"} />
          {mode === "group" && error && name.trim() && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {mode === "group" && (
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={saving}>
                {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
                Create group{selected.length ? ` (${selected.length + 1})` : ""}
              </Button>
            </DialogFooter>
          )}
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AddMembersDialog({ conversation, open, onClose, onDone }) {
  const [selected, setSelected] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (open) {
      setSelected([])
      setError(null)
    }
  }, [open])
  const exclude = useMemo(() => (conversation?.members || []).map((m) => m.id), [conversation])

  const save = async () => {
    if (!selected.length) return setError("Choose at least one person.")
    setSaving(true)
    try {
      const res = await messagesApi.addMembers(conversation.id, selected)
      onDone(res.data.data)
      toast.success(`${plural(selected.length, "person", "people")} added`)
      onClose()
    } catch (err) {
      setError(messagesApi.errorMessage(err, "Couldn’t add them."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add people</DialogTitle>
          <DialogDescription>They’ll see messages sent from now on.</DialogDescription>
        </DialogHeader>
        <PeoplePicker multiple selected={selected} exclude={exclude} onToggle={(p) => setSelected((l) => (l.includes(p.id) ? l.filter((x) => x !== p.id) : [...l, p.id]))} autoFocus />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving}>
            {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
            Add{selected.length ? ` ${selected.length}` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Forward a message to up to 10 chats. */
export function ForwardDialog({ message, conversations, onClose }) {
  const [selected, setSelected] = useState([])
  const [query, setQuery] = useState("")
  const [saving, setSaving] = useState(false)
  const [clientId, setClientId] = useState(null)
  useEffect(() => {
    if (message) {
      setSelected([])
      setQuery("")
      setClientId(newClientId())
    }
  }, [message])

  const shown = conversations.filter((c) => c.canSend && (!query.trim() || c.name.toLowerCase().includes(query.trim().toLowerCase())))

  const forward = async () => {
    setSaving(true)
    try {
      await messagesApi.forwardMessage(message.id, clientId, selected)
      toast.success(selected.length === 1 ? "Forwarded" : `Forwarded to ${selected.length} chats`)
      onClose()
    } catch (err) {
      toast.error(messagesApi.errorMessage(err, "Couldn’t forward the message."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={Boolean(message)} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Forward message</DialogTitle>
          <DialogDescription>Choose up to 10 chats. It will show as forwarded.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input type="search" className={cn(fieldClass, "pl-8")} placeholder="Search chats" aria-label="Search chats" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        </div>
        <ul className="max-h-72 overflow-y-auto rounded-lg border" role="group" aria-label="Chats">
          {shown.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">No chats to forward to.</li>}
          {shown.map((c) => {
            const on = selected.includes(c.id)
            return (
              <li key={c.id}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  disabled={!on && selected.length >= 10}
                  onClick={() => setSelected((l) => (on ? l.filter((x) => x !== c.id) : [...l, c.id]))}
                  className={cn("flex w-full items-center gap-3 px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:opacity-50", on && "bg-accent/60")}
                >
                  <ConversationAvatar conversation={c} size="sm" />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  {on && <Check className="size-4 text-primary" aria-hidden="true" />}
                </button>
              </li>
            )
          })}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={forward} disabled={saving || !selected.length}>
            {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
            Forward{selected.length > 1 ? ` to ${selected.length}` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const REASONS = [
  ["harassment", "Harassment or bullying"],
  ["spam", "Spam"],
  ["inappropriate", "Inappropriate content"],
  ["other", "Something else"],
]

/** Report a message to the workspace administrators. */
export function ReportDialog({ message, onClose, onBlock }) {
  const [reason, setReason] = useState("harassment")
  const [note, setNote] = useState("")
  const [alsoBlock, setAlsoBlock] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => {
    if (message) {
      setReason("harassment")
      setNote("")
      setAlsoBlock(false)
      setError(null)
    }
  }, [message])

  const submit = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      await messagesApi.reportMessage(message.id, reason, note.trim())
      if (alsoBlock) await onBlock(message.senderId)
      toast.success("Reported. An administrator will review it.")
      onClose()
    } catch (err) {
      setError(messagesApi.errorMessage(err, "Couldn’t send the report."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={Boolean(message)} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Report message</DialogTitle>
          <DialogDescription>
            Administrators will see this message and the few before it, with your note. {message?.senderName} isn’t told who reported it.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <fieldset>
            <legend className="mb-1 text-sm font-medium">Reason</legend>
            <div className="space-y-1">
              {REASONS.map(([value, label]) => (
                <label key={value} className="flex items-center gap-2 text-sm">
                  <input type="radio" name="report-reason" value={value} checked={reason === value} onChange={() => setReason(value)} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <Field id="report-note" label="Note (optional)" hint="Anything that helps an administrator understand.">
            <textarea id="report-note" className={cn(fieldClass, "h-20 py-1.5")} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={alsoBlock} onChange={(e) => setAlsoBlock(e.target.checked)} />
            Also block {message?.senderName}
          </label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button type="submit" variant="destructive" disabled={saving}>
              {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
              Report
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Who has received and read one of my messages in a group. */
export function MessageInfoDialog({ message, members, me, onClose }) {
  const others = (members || []).filter((m) => m.id !== me)
  const read = others.filter((m) => (m.lastReadSeq || 0) >= (message?.seq || 0))
  const delivered = others.filter((m) => !read.includes(m) && (m.lastDeliveredSeq || 0) >= (message?.seq || 0))
  const waiting = others.filter((m) => !read.includes(m) && !delivered.includes(m))
  const Section = ({ title, people }) =>
    people.length > 0 && (
      <section>
        <h3 className="mb-1 text-sm font-medium">{title} · {people.length}</h3>
        <ul className="space-y-1">
          {people.map((p) => (
            <li key={p.id} className="flex items-center gap-2 text-sm">
              <ConversationAvatar name={p.name} size="sm" />
              {p.name}
            </li>
          ))}
        </ul>
      </section>
    )
  return (
    <Dialog open={Boolean(message)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Message info</DialogTitle>
          <DialogDescription className="line-clamp-2">{message?.text || "Attachment"}</DialogDescription>
        </DialogHeader>
        <div className="max-h-80 space-y-4 overflow-y-auto">
          <Section title="Read by" people={read} />
          <Section title="Delivered to" people={delivered} />
          <Section title="Not delivered yet" people={waiting} />
          {!others.length && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Users className="size-4" aria-hidden="true" />
              No one else is in this group.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
