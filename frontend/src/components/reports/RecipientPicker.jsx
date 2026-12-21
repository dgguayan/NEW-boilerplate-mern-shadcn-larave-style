import { useEffect, useId, useMemo, useState } from "react"

import { listMembers } from "@/api/clients.api"
import { fieldClass } from "@/components/admin/shared"
import { Skeleton } from "@/components/ui/skeleton"
import { missingRecipients } from "./automation.js"

/** Everyone active in the workspace, loaded once: `{ id, name, isMe }`. `null` while loading. */
export function useMembers() {
  const [members, setMembers] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    listMembers().then((res) => live && setMembers(res.data.data.members)).catch(() => live && (setFailed(true), setMembers([])))
    return () => { live = false }
  }, [])
  return { members, failed }
}

/** A multi-select of the workspace’s people: a search box over a list of checkboxes. `value` is a list of user ids. */
export function RecipientPicker({ members, failed = false, value, onChange, label = "Recipients", known = [] }) {
  const id = useId()
  const [query, setQuery] = useState("")
  const shown = useMemo(() => (members || []).filter((m) => m.name.toLowerCase().includes(query.trim().toLowerCase())), [members, query])
  const chosen = new Set(value)
  // People chosen earlier who are not active any more: shown with the name stored with the schedule or alert, so they can be removed.
  const gone = useMemo(() => (failed ? [] : missingRecipients(members, value, known)), [members, value, known, failed])
  const toggle = (memberId) => onChange(chosen.has(memberId) ? value.filter((v) => v !== memberId) : [...value, memberId])

  return (
    <fieldset className="grid gap-2" aria-describedby={`${id}-count`}>
      <legend className="text-sm font-medium">{label}</legend>
      <input type="search" className={fieldClass} placeholder="Search people" aria-label={`Search ${label.toLowerCase()}`} value={query} onChange={(e) => setQuery(e.target.value)} />
      {!members && <div aria-busy="true"><Skeleton className="h-24 w-full" /></div>}
      {failed && <p role="alert" className="text-sm text-destructive">Couldn’t load the people in this workspace.</p>}
      {members && (
        <ul className="max-h-44 divide-y overflow-y-auto rounded-lg border">
          {shown.map((m) => (
            <li key={m.id}>
              <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-accent has-[:focus-visible]:bg-accent">
                <input type="checkbox" className="size-4" checked={chosen.has(m.id)} onChange={() => toggle(m.id)} />
                <span className="min-w-0 truncate">{m.name}{m.isMe && <span className="text-muted-foreground"> (you)</span>}</span>
              </label>
            </li>
          ))}
          {gone.map((m) => (
            <li key={m.id}>
              <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-accent has-[:focus-visible]:bg-accent">
                <input type="checkbox" className="size-4" checked onChange={() => toggle(m.id)} />
                <span className="min-w-0 truncate">{m.name}<span className="text-muted-foreground"> (no longer in the workspace; clear to remove)</span></span>
              </label>
            </li>
          ))}
          {shown.length === 0 && gone.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">Nobody matches “{query}”.</li>}
        </ul>
      )}
      <p id={`${id}-count`} className="text-xs text-muted-foreground" aria-live="polite">{value.length === 1 ? "1 person chosen" : `${value.length} people chosen`}</p>
    </fieldset>
  )
}
