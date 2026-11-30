import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { Archive, BellOff, Ban, MessageSquarePlus, Pin, Search, Users, WifiOff } from "lucide-react"

import * as messagesApi from "@/api/messages.api"
import { fieldClass, useDebounced } from "@/components/admin/shared"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ConversationAvatar } from "./media"
import { listTime } from "./lib"

const FILTERS = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "groups", label: "Groups" },
  { key: "archived", label: "Archived" },
]

/** Pinned first (most recently pinned on top), then by latest message. */
export function sortConversations(list) {
  return list.slice().sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (a.pinned && b.pinned ? new Date(b.pinnedAt) - new Date(a.pinnedAt) : 0) ||
      new Date(b.lastMessageAt || b.createdAt) - new Date(a.lastMessageAt || a.createdAt)
  )
}

function Row({ c, active, typing, me, online }) {
  const last = c.lastMessage
  const who = last && last.kind !== "system" && c.type === "group" ? (last.senderId === me ? "You: " : `${last.senderName}: `) : last?.senderId === me && last.kind !== "system" ? "You: " : ""
  const preview = typing ? typing : last ? (last.unsent ? "Message unsent" : `${who}${last.preview || ""}`) : c.type === "direct" ? "No messages yet" : ""
  return (
    <Link
      to={`/messages/${c.id}`}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-3 rounded-lg px-2 py-2 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
        active && "bg-accent"
      )}
    >
      <ConversationAvatar conversation={c} online={online} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1">
          <span className={cn("truncate text-sm", c.unread ? "font-semibold" : "font-medium")}>{c.name}</span>
          {c.pinned && <Pin className="size-3 shrink-0 text-muted-foreground" aria-label="Pinned" />}
          {c.muted && <BellOff className="size-3 shrink-0 text-muted-foreground" aria-label="Muted" />}
          {c.blocked && <Ban className="size-3 shrink-0 text-muted-foreground" aria-label="Blocked" />}
          <span className="ml-auto shrink-0 text-[0.6875rem] text-muted-foreground tabular-nums">{listTime(c.lastMessageAt)}</span>
        </span>
        <span className="flex items-center gap-2">
          <span className={cn("truncate text-xs", typing ? "text-primary italic" : c.unread ? "text-foreground" : "text-muted-foreground")}>{preview}</span>
          {c.unread > 0 && (
            <span
              className={cn("ml-auto flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1 text-[0.625rem] font-semibold tabular-nums", c.muted ? "bg-muted-foreground/30 text-foreground" : "bg-primary text-primary-foreground")}
              aria-label={`${c.unread} unread`}
            >
              {c.unread > 99 ? "99+" : c.unread}
            </span>
          )}
        </span>
      </span>
    </Link>
  )
}

function SearchResults({ query, onOpenPerson }) {
  const [results, setResults] = useState(null)
  const [error, setError] = useState(null)
  const q = useDebounced(query.trim(), 300)

  useEffect(() => {
    if (q.length < 2) {
      setResults(null)
      return undefined
    }
    const controller = new AbortController()
    setError(null)
    messagesApi
      .search(q, { signal: controller.signal })
      .then((res) => setResults(res.data.data))
      .catch((err) => !controller.signal.aborted && setError(messagesApi.errorMessage(err, "Search failed.")))
    return () => controller.abort()
  }, [q])

  if (query.trim().length < 2) return <p className="px-3 py-6 text-center text-sm text-muted-foreground">Type at least 2 characters.</p>
  if (error) return <p role="alert" className="px-3 py-4 text-sm text-destructive">{error}</p>
  if (!results || q !== query.trim()) {
    return (
      <div className="space-y-2 p-2" aria-busy="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    )
  }
  const empty = !results.people.length && !results.conversations.length && !results.messages.length
  const heading = "px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground"
  return (
    <div aria-live="polite">
      {empty && <p className="px-3 py-6 text-center text-sm text-muted-foreground">Nothing matches “{q}”.</p>}
      {results.people.length > 0 && (
        <section>
          <h3 className={heading}>People</h3>
          {results.people.map((p) => (
            <button key={p.id} type="button" onClick={() => onOpenPerson(p)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50">
              <ConversationAvatar name={p.name} online={p.online} size="sm" />
              <span className="truncate">{p.name}</span>
            </button>
          ))}
        </section>
      )}
      {results.conversations.length > 0 && (
        <section>
          <h3 className={heading}>Chats</h3>
          {results.conversations.map((c) => (
            <Link key={c.id} to={`/messages/${c.id}`} className="flex items-center gap-3 rounded-lg px-2 py-2 text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50">
              <ConversationAvatar conversation={c} size="sm" />
              <span className="truncate">{c.name}</span>
            </Link>
          ))}
        </section>
      )}
      {results.messages.length > 0 && (
        <section>
          <h3 className={heading}>Messages</h3>
          {results.messages.map((m) => (
            <Link key={m.id} to={`/messages/${m.conversationId}?m=${m.seq}`} className="block rounded-lg px-2 py-2 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50">
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="truncate font-medium text-foreground">{m.conversationName}</span>
                <span className="ml-auto shrink-0">{listTime(m.createdAt)}</span>
              </span>
              <span className="line-clamp-2 text-sm">
                <span className="text-muted-foreground">{m.senderName}: </span>
                {m.text || m.attachments?.[0]?.name}
              </span>
            </Link>
          ))}
        </section>
      )}
    </div>
  )
}

/** The left pane: search, filters and the conversation list. */
export function ConversationList({ messaging, activeId, onNew, onOpenPerson }) {
  const { state, me } = messaging
  const [filter, setFilter] = useState("all")
  const [query, setQuery] = useState("")

  const all = useMemo(() => sortConversations(Object.values(state.conversations)), [state.conversations])
  const archivedUnread = all.filter((c) => c.archived && c.unread).length
  const shown = all.filter((c) =>
    filter === "archived" ? c.archived : !c.archived && (filter === "unread" ? c.unread > 0 || c.id === activeId : filter === "groups" ? c.type === "group" : true)
  )

  const typingText = (c) => {
    const people = Object.values(state.typing[c.id] || {})
    if (!people.length) return null
    if (c.type === "direct") return "typing…"
    return people.length === 1 ? `${people[0].name} is typing…` : `${people.length} people are typing…`
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-3 pt-3">
        <h1 className="text-lg font-semibold tracking-tight">Messages</h1>
        <Button variant="ghost" size="icon" className="ml-auto" onClick={() => onNew("group")} aria-label="New group" title="New group">
          <Users />
        </Button>
        <Button variant="ghost" size="icon" onClick={() => onNew("direct")} aria-label="New message" title="New message">
          <MessageSquarePlus />
        </Button>
      </div>
      <form role="search" className="relative px-3 pt-2" onSubmit={(e) => e.preventDefault()}>
        <Search className="pointer-events-none absolute top-1/2 left-5.5 mt-1 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          className={cn(fieldClass, "pl-8")}
          placeholder="Search people, chats and messages"
          aria-label="Search people, chats and messages"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </form>
      {state.status !== "online" && state.status !== "connecting" && (
        <p className="mx-3 mt-2 flex items-center gap-2 rounded-md bg-muted px-2 py-1.5 text-xs text-muted-foreground" role="status">
          <WifiOff className="size-3.5" aria-hidden="true" />
          {state.status === "offline" ? "You’re offline. Messages will send when you reconnect." : "Reconnecting…"}
        </p>
      )}
      {!query && (
        <nav aria-label="Conversation filters" className="flex gap-1 overflow-x-auto px-3 pt-2 pb-1">
          {FILTERS.map((f) => (
            <Button key={f.key} variant={filter === f.key ? "secondary" : "ghost"} size="sm" aria-current={filter === f.key ? "page" : undefined} onClick={() => setFilter(f.key)} className="shrink-0">
              {f.key === "archived" && <Archive data-icon="inline-start" />}
              {f.label}
              {f.key === "archived" && archivedUnread > 0 && <span className="ml-0.5 text-xs text-muted-foreground tabular-nums">{archivedUnread}</span>}
            </Button>
          ))}
        </nav>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {query ? (
          <SearchResults query={query} onOpenPerson={(p) => { setQuery(""); onOpenPerson(p) }} />
        ) : state.list.error && !state.list.loaded ? (
          <div role="alert" className="m-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-sm text-destructive">
            {state.list.error}
            <Button variant="outline" size="sm" className="mt-2" onClick={messaging.loadList}>Try again</Button>
          </div>
        ) : !state.list.loaded ? (
          <div className="space-y-2 p-2" aria-busy="true">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="flex items-center gap-3">
                <Skeleton className="size-8 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-2/3" />
                  <Skeleton className="h-3 w-full" />
                </div>
              </div>
            ))}
          </div>
        ) : shown.length === 0 ? (
          <div className="flex flex-col items-center gap-1 px-6 py-10 text-center">
            <MessageSquarePlus className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium">{filter === "all" ? "No conversations yet" : filter === "archived" ? "No archived chats" : filter === "unread" ? "You’re all caught up" : "No group chats yet"}</p>
            <p className="text-xs text-muted-foreground">{filter === "archived" ? "Archived chats stay here until you unarchive them." : "Start one with New message or New group."}</p>
          </div>
        ) : (
          <ul className="space-y-0.5" aria-label="Conversations">
            {shown.map((c) => (
              <li key={c.id}>
                <Row c={c} me={me} active={c.id === activeId} typing={typingText(c)} online={c.other ? state.presence[c.other.id]?.online : false} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

