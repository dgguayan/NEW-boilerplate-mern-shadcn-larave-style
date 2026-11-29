import { useEffect, useMemo, useState } from "react"
import { Check, Copy, Link2, LoaderCircle, Lock, Trash2, UserPlus, X } from "lucide-react"
import { toast } from "sonner"

import * as docsApi from "@/api/documents.api"
import { fieldClass, RelativeTime } from "@/components/admin/shared"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { formatDate } from "./columns"
import { plural } from "./lib"

const ROLE_LABEL = { viewer: "Can view", editor: "Can edit" }

/**
 * Who an item is shared with by name, and (files) links for anyone.
 * Only the owner or an administrator changes either; others see the list.
 */
export function SharingPanel({ item, onChanged }) {
  return (
    <div className="grid gap-6">
      <People item={item} onChanged={onChanged} />
      {item.kind === "file" && item.canManage && <Links item={item} />}
      {item.kind === "file" && !item.canManage && (
        <p className="text-xs text-muted-foreground">Only the owner or an administrator can make a link that works without signing in.</p>
      )}
    </div>
  )
}

function People({ item, onChanged }) {
  const [members, setMembers] = useState(null)
  const [entries, setEntries] = useState(() => item.sharedWith.map(({ id, role }) => ({ userId: id, role })))
  const [adding, setAdding] = useState({ userId: "", role: "viewer" })
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setEntries(item.sharedWith.map(({ id, role }) => ({ userId: id, role })))
  }, [item._id, item.updatedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!item.canManage) return
    let live = true
    docsApi
      .listMembers()
      .then((res) => live && setMembers(res.data.data.members))
      .catch(() => live && setMembers([]))
    return () => {
      live = false
    }
  }, [item.canManage])

  const nameOf = useMemo(() => {
    const map = new Map([...(members || []).map((m) => [m.id, m.name]), ...item.sharedWith.map((p) => [p.id, p.name])])
    return (id) => map.get(id) || "A former member"
  }, [members, item.sharedWith])
  const candidates = (members || []).filter((m) => m.id !== item.owner.id && !entries.some((e) => e.userId === m.id))
  const dirty = JSON.stringify(entries) !== JSON.stringify(item.sharedWith.map(({ id, role }) => ({ userId: id, role })))

  const save = async () => {
    setSaving(true)
    try {
      await docsApi.setAccess(item._id, entries)
      toast.success("Sharing saved")
      onChanged()
    } catch (err) {
      toast.error(docsApi.errorMessage(err, "Couldn’t save the sharing."))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="share-people-heading" className="grid gap-3">
      <div>
        <h3 id="share-people-heading" className="font-medium">
          People
        </h3>
        <p className="text-xs text-muted-foreground">
          {item.kind === "folder" ? "People you add can open everything in this folder." : "People you add can open this even when it’s private."} They’re told in their notifications.
        </p>
      </div>

      <ul className="grid gap-1.5" aria-label="Shared with">
        <li className="flex items-center gap-2 text-sm">
          <span className="flex-1 truncate">
            {item.owner.name}
            {item.isMine && " (you)"}
          </span>
          <Badge variant="secondary">Owner</Badge>
        </li>
        {entries.map((e) => (
          <li key={e.userId} className="flex items-center gap-2 text-sm">
            <span className="flex-1 truncate">{nameOf(e.userId)}</span>
            {item.canManage ? (
              <>
                <select
                  className={cn(fieldClass, "h-7 w-auto shrink-0")}
                  aria-label={`What ${nameOf(e.userId)} can do`}
                  value={e.role}
                  onChange={(ev) => setEntries((list) => list.map((x) => (x.userId === e.userId ? { ...x, role: ev.target.value } : x)))}
                >
                  <option value="viewer">Can view</option>
                  <option value="editor">Can edit</option>
                </select>
                <Button size="icon-sm" variant="ghost" aria-label={`Stop sharing with ${nameOf(e.userId)}`} onClick={() => setEntries((list) => list.filter((x) => x.userId !== e.userId))}>
                  <X />
                </Button>
              </>
            ) : (
              <Badge variant="outline">{ROLE_LABEL[e.role]}</Badge>
            )}
          </li>
        ))}
        {!entries.length && <li className="text-sm text-muted-foreground">Not shared with anyone by name.</li>}
      </ul>

      {item.canManage && (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-40 flex-1">
              <label htmlFor="share-person" className="mb-1 block text-xs text-muted-foreground">
                Add a person
              </label>
              <select id="share-person" className={fieldClass} value={adding.userId} disabled={!members} onChange={(e) => setAdding((a) => ({ ...a, userId: e.target.value }))}>
                <option value="">{members ? (candidates.length ? "Choose someone…" : "Everyone is added") : "Loading…"}</option>
                {candidates.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <select className={cn(fieldClass, "w-auto")} aria-label="Role for the person you add" value={adding.role} onChange={(e) => setAdding((a) => ({ ...a, role: e.target.value }))}>
              <option value="viewer">Can view</option>
              <option value="editor">Can edit</option>
            </select>
            <Button
              variant="outline"
              disabled={!adding.userId}
              onClick={() => {
                setEntries((list) => [...list, adding])
                setAdding({ userId: "", role: adding.role })
              }}
            >
              <UserPlus data-icon="inline-start" />
              Add
            </Button>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={!dirty || saving} onClick={() => setEntries(item.sharedWith.map(({ id, role }) => ({ userId: id, role })))}>
              Reset
            </Button>
            <Button disabled={!dirty || saving} onClick={save}>
              {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
              Save sharing
            </Button>
          </div>
        </>
      )}
    </section>
  )
}

const DAY_OPTIONS = [
  [1, "1 day"],
  [7, "7 days"],
  [30, "30 days"],
  [90, "90 days"],
]

function Links({ item }) {
  const [links, setLinks] = useState(null)
  const [days, setDays] = useState(7)
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let live = true
    docsApi
      .listLinks(item._id)
      .then((res) => live && setLinks(res.data.data.links))
      .catch(() => live && setLinks([]))
    return () => {
      live = false
    }
  }, [item._id, reload])

  const full = (url) => `${window.location.origin}${url}`
  const copy = async (link, quiet = false) => {
    try {
      await navigator.clipboard.writeText(full(link.url))
      setCopied(link.id)
      setTimeout(() => setCopied(null), 2000)
      return true
    } catch {
      if (!quiet) toast.error("Couldn’t copy. Select the link and copy it yourself.")
      return false
    }
  }

  const create = async (e) => {
    e.preventDefault()
    if (password && password.length < 6) return toast.error("Passwords need at least 6 characters.")
    setBusy(true)
    try {
      const res = await docsApi.createLink(item._id, { days, password: password || undefined })
      const link = res.data.data.link
      setPassword("")
      setLinks((list) => [link, ...(list || [])])
      toast.success((await copy(link, true)) ? "Link created and copied" : "Link created. Copy it from the list below.")
    } catch (err) {
      toast.error(docsApi.errorMessage(err, "Couldn’t create the link."))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (link) => {
    try {
      await docsApi.revokeLink(item._id, link.id)
      toast.success("Link turned off")
      setReload((n) => n + 1)
    } catch (err) {
      toast.error(docsApi.errorMessage(err, "Couldn’t turn the link off."))
    }
  }

  const active = (links || []).filter((l) => l.active)
  const ended = (links || []).filter((l) => !l.active)
  return (
    <section aria-labelledby="share-links-heading" className="grid gap-3 border-t pt-4">
      <div>
        <h3 id="share-links-heading" className="font-medium">
          Links for anyone
        </h3>
        <p className="text-xs text-muted-foreground">Anyone with the link can view and download the current version, without signing in. Add a password for anything sensitive.</p>
      </div>

      <form onSubmit={create} className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor="link-days" className="mb-1 block text-xs text-muted-foreground">
            Works for
          </label>
          <select id="link-days" className={cn(fieldClass, "w-auto")} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {DAY_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-40 flex-1">
          <label htmlFor="link-password" className="mb-1 block text-xs text-muted-foreground">
            Password (optional)
          </label>
          <input id="link-password" type="password" autoComplete="new-password" className={fieldClass} value={password} minLength={6} maxLength={100} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <Link2 data-icon="inline-start" />}
          Create link
        </Button>
      </form>

      {!links ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <ul className="grid gap-2" aria-label="Working links">
          {active.map((link) => (
            <li key={link.id} className="rounded-lg border p-3 text-sm">
              <div className="flex items-center gap-2">
                <input readOnly value={full(link.url)} aria-label="Link" className={cn(fieldClass, "flex-1 font-mono text-xs")} onFocus={(e) => e.target.select()} />
                <Button size="sm" variant="outline" onClick={() => copy(link)}>
                  {copied === link.id ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
                  {copied === link.id ? "Copied" : "Copy"}
                </Button>
                <Button size="icon-sm" variant="ghost" className="text-destructive" aria-label="Turn this link off" onClick={() => revoke(link)}>
                  <Trash2 />
                </Button>
              </div>
              <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                {link.hasPassword && (
                  <span className="inline-flex items-center gap-1">
                    <Lock className="size-3" aria-hidden="true" />
                    Password
                  </span>
                )}
                <span>Works until {formatDate(link.expiresAt)}</span>
                <span>{plural(link.views, "open")}</span>
                {link.lastViewedAt && (
                  <span>
                    last <RelativeTime value={link.lastViewedAt} />
                  </span>
                )}
                <span>by {link.createdBy}</span>
              </p>
            </li>
          ))}
          {!active.length && <li className="text-sm text-muted-foreground">No working links.</li>}
          {ended.length > 0 && <li className="text-xs text-muted-foreground">{plural(ended.length, "link")} expired or turned off.</li>}
        </ul>
      )}
    </section>
  )
}
