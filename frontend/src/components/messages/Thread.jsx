import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ArrowDown, ArrowLeft, ChevronDown, ChevronUp, Info, LoaderCircle, Search, X } from "lucide-react"
import { toast } from "sonner"

import * as messagesApi from "@/api/messages.api"
import { fieldClass, useDebounced } from "@/components/admin/shared"
import { useConfirm } from "@/components/map/ConfirmDialog"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Composer } from "./Composer"
import { ForwardDialog, MessageInfoDialog, ReportDialog } from "./dialogs"
import { ConversationAvatar, ImageViewer } from "./media"
import { MessageBubble } from "./MessageBubble"
import { sortConversations } from "./ConversationList"
import { dayKey, dayLabel, plural, presenceText } from "./lib"

const NEAR_BOTTOM = 96
const NEAR_TOP = 160
const JOIN_MS = 5 * 60 * 1000

function subtitle(conversation, presence, typing, detail) {
  const people = Object.values(typing || {})
  if (people.length) return conversation.type === "direct" ? "typing…" : people.length === 1 ? `${people[0].name} is typing…` : `${plural(people.length, "person", "people")} are typing…`
  if (conversation.type === "direct") {
    if (conversation.other && !conversation.other.active) return "No longer in the workspace"
    return presenceText(presence)
  }
  if (conversation.left) return "You’re no longer in this group"
  const online = (detail?.members || []).filter((m) => !m.isMe && m.online).length
  return `${plural(conversation.memberCount, "member")}${online ? `, ${online} online` : ""}`
}

/** Searching inside the open conversation; results jump to the message. */
function ThreadSearch({ conversationId, onJump, onClose }) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState(null)
  const [index, setIndex] = useState(0)
  const q = useDebounced(query.trim(), 300)

  useEffect(() => {
    if (q.length < 2) {
      setResults(null)
      return undefined
    }
    const controller = new AbortController()
    messagesApi
      .search(q, { conversationId, signal: controller.signal })
      .then((res) => {
        const list = res.data.data.messages
        setResults(list)
        setIndex(0)
        if (list[0]) onJump(list[0].seq)
      })
      .catch((err) => !controller.signal.aborted && toast.error(messagesApi.errorMessage(err, "Search failed.")))
    return () => controller.abort()
  }, [q, conversationId, onJump])

  const go = (i) => {
    if (!results?.length) return
    const next = (i + results.length) % results.length
    setIndex(next)
    onJump(results[next].seq)
  }

  return (
    <div className="flex items-center gap-1 border-b px-3 py-2" role="search">
      <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        type="search"
        autoFocus
        className={cn(fieldClass, "h-7")}
        placeholder="Search this conversation"
        aria-label="Search this conversation"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") go(index + (e.shiftKey ? -1 : 1))
          if (e.key === "Escape") onClose()
        }}
      />
      <span className="shrink-0 px-1 text-xs text-muted-foreground tabular-nums" aria-live="polite">
        {results ? (results.length ? `${index + 1} of ${results.length}` : "No results") : ""}
      </span>
      <Button variant="ghost" size="icon" className="size-7" onClick={() => go(index + 1)} disabled={!results?.length} aria-label="Older result">
        <ChevronUp />
      </Button>
      <Button variant="ghost" size="icon" className="size-7" onClick={() => go(index - 1)} disabled={!results?.length} aria-label="Newer result">
        <ChevronDown />
      </Button>
      <Button variant="ghost" size="icon" className="size-7" onClick={onClose} aria-label="Close search">
        <X />
      </Button>
    </div>
  )
}

/** The open conversation: header, messages and composer. */
export function Thread({ messaging, conversation, jumpSeq, onBack, detailsOpen, onToggleDetails, onBlock }) {
  const { state, me } = messaging
  const id = conversation.id
  const thread = state.threads[id]
  const detail = state.details[id]
  const receipts = state.receipts[id]
  const outbox = state.outbox[id]
  const typing = state.typing[id]

  const scroller = useRef(null)
  const atBottom = useRef(true)
  const anchor = useRef(null) // { height, top } while older messages are prepended
  const pendingJump = useRef(null)
  // Where the view opened (the unread divider, or the bottom), held while the content settles
  // (avatars, previews and players finishing their layout) until the reader scrolls themselves.
  const pin = useRef(null)
  const pinnedTop = useRef(0)
  const content = useRef(null)
  const lastCount = useRef(0)
  const [newCount, setNewCount] = useState(0)
  const [highlight, setHighlight] = useState(null)
  const [searching, setSearching] = useState(false)
  const [replyTo, setReplyTo] = useState(null)
  const [editing, setEditing] = useState(null)
  const [forwarding, setForwarding] = useState(null)
  const [reporting, setReporting] = useState(null)
  const [info, setInfo] = useState(null)
  const [image, setImage] = useState(null)
  const [confirm, confirmDialog] = useConfirm()
  // Where "unread" starts, as it was when the chat was opened.
  const [unreadFrom, setUnreadFrom] = useState(null)

  /* ── Opening ── */

  useEffect(() => {
    messaging.setActive(id)
    setReplyTo(null)
    setEditing(null)
    setSearching(false)
    setNewCount(0)
    setUnreadFrom(conversation.unread ? (conversation.lastReadSeq || 0) + 1 : null)
    atBottom.current = true
    lastCount.current = 0
    messaging.loadConversation(id).catch(() => {})
    if (jumpSeq) {
      pendingJump.current = jumpSeq
      messaging.loadThread(id, "around", jumpSeq)
    } else if (!state.threads[id]?.loaded || state.threads[id]?.hasMoreAfter) {
      messaging.loadThread(id)
    } else {
      messaging.loadThread(id, "newer") // catch up on anything missed while elsewhere
    }
    return () => messaging.setActive(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  useEffect(() => {
    if (!jumpSeq) return
    jumpTo(jumpSeq)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpSeq])

  /* ── What is shown ── */

  const items = useMemo(() => {
    const list = thread?.messages || []
    const pending = (outbox || []).map((o) => ({
      id: `pending-${o.clientId}`,
      clientId: o.clientId,
      pending: true,
      status: o.status,
      error: o.error,
      senderId: me,
      senderName: "You",
      kind: "text",
      text: o.text,
      replyTo: o.replyTo && { id: o.replyTo.id, seq: o.replyTo.seq, senderName: o.replyTo.senderName, text: o.replyTo.text, attachmentKind: o.replyTo.attachments?.[0]?.kind },
      attachments: (o.attachments || []).map((a) => ({ ...a, fileId: a.fileId })),
      reactions: [],
      createdAt: o.createdAt,
      seq: Infinity,
    }))
    return thread?.hasMoreAfter ? list : [...list, ...pending]
  }, [thread, outbox, me])

  const nameOf = useCallback((userId) => detail?.members.find((m) => m.id === userId)?.name || "Someone", [detail])

  const receiptFor = useCallback(
    (m) => {
      if (m.senderId !== me || m.pending) return null
      if (conversation.type === "direct") {
        const r = conversation.other && receipts?.[conversation.other.id]
        if (r?.lastReadSeq >= m.seq) return { state: "read", title: "Read" }
        if (r?.lastDeliveredSeq >= m.seq) return { state: "delivered", title: "Delivered" }
        return { state: "sent", title: "Sent" }
      }
      const others = (detail?.members || []).filter((x) => !x.isMe)
      if (!others.length) return { state: "sent", title: "Sent" }
      const read = others.filter((x) => (receipts?.[x.id]?.lastReadSeq || 0) >= m.seq).length
      const delivered = others.filter((x) => (receipts?.[x.id]?.lastDeliveredSeq || 0) >= m.seq).length
      if (read === others.length) return { state: "read", title: `Read by everyone` }
      if (read) return { state: "delivered", title: `Read by ${read} of ${others.length}` }
      if (delivered) return { state: "delivered", title: `Delivered to ${delivered} of ${others.length}` }
      return { state: "sent", title: "Sent" }
    },
    [me, conversation.type, conversation.other, receipts, detail]
  )

  /* ── Scrolling ── */

  const scrollToBottom = useCallback((smooth) => {
    const el = scroller.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" })
    atBottom.current = true
    setNewCount(0)
  }, [])

  const hasMoreAfter = thread?.hasMoreAfter
  const readIfVisible = useCallback(() => {
    if (document.visibilityState === "visible" && atBottom.current && !hasMoreAfter) messaging.markRead(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messaging.markRead, id, hasMoreAfter])

  const flash = (seq) => {
    setHighlight(seq)
    setTimeout(() => setHighlight((h) => (h === seq ? null : h)), 2000)
  }

  const jumpTo = useCallback(
    (seq) => {
      const el = scroller.current?.querySelector(`[data-seq="${seq}"]`)
      if (el) {
        pin.current = null
        el.scrollIntoView({ block: "center" })
        flash(seq)
        return
      }
      pin.current = null
      pendingJump.current = seq
      messaging.loadThread(id, "around", seq)
    },
    [messaging, id]
  )

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !thread?.loaded) return
    const count = items.length
    const added = count - lastCount.current
    const first = lastCount.current === 0
    lastCount.current = count

    if (anchor.current) {
      // Older messages went in above: keep the reader where they were (once they've arrived).
      if (added > 0 || !thread.loading) {
        el.scrollTop = el.scrollHeight - anchor.current.height + anchor.current.top
        anchor.current = null
      }
      return
    }
    if (pendingJump.current != null) {
      const target = el.querySelector(`[data-seq="${pendingJump.current}"]`)
      if (target) {
        target.scrollIntoView({ block: "center" })
        flash(pendingJump.current)
        pendingJump.current = null
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM
        return
      }
    }
    if (first) {
      pin.current = el.querySelector("[data-unread-divider]") ? "divider" : "bottom"
      applyPin()
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM
      readIfVisible()
      return
    }
    if (added > 0) {
      const last = items.at(-1)
      if (atBottom.current || last?.senderId === me) {
        if (pin.current === "divider") pin.current = null
        el.scrollTop = el.scrollHeight
        readIfVisible()
      } else {
        setNewCount((n) => n + items.slice(-added).filter((m) => m.senderId !== me && m.kind === "text").length)
      }
    }
  }, [items, thread?.loaded, me, readIfVisible])

  function applyPin() {
    const el = scroller.current
    if (!el || !pin.current) return
    const divider = pin.current === "divider" && el.querySelector("[data-unread-divider]")
    el.scrollTop = divider ? divider.offsetTop - 8 : el.scrollHeight
    pinnedTop.current = el.scrollTop
  }

  useEffect(() => {
    const el = scroller.current
    if (!el || typeof ResizeObserver === "undefined") return undefined
    const observer = new ResizeObserver(() => {
      if (!pin.current) return
      applyPin()
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM
    })
    if (content.current) observer.observe(content.current)
    // The reader taking over (wheel, touch, keys, scrollbar) ends the hold.
    const release = () => {
      pin.current = null
    }
    const events = ["wheel", "touchmove", "keydown", "pointerdown"]
    events.forEach((e) => el.addEventListener(e, release, { passive: true }))
    return () => {
      observer.disconnect()
      events.forEach((e) => el.removeEventListener(e, release))
    }
  }, [])

  const onScroll = () => {
    const el = scroller.current
    if (!el || !thread) return
    // Any move away from the held position (however it was scrolled) ends the hold.
    if (pin.current && Math.abs(el.scrollTop - pinnedTop.current) > 4) pin.current = null
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM
    if (atBottom.current) {
      setNewCount(0)
      readIfVisible()
      if (thread.hasMoreAfter && !thread.loading) messaging.loadThread(id, "newer")
    }
    if (el.scrollTop < NEAR_TOP && thread.hasMoreBefore && !thread.loading) {
      anchor.current = { height: el.scrollHeight, top: el.scrollTop }
      messaging.loadThread(id, "older")
    }
  }

  useEffect(() => {
    const onVisible = () => readIfVisible()
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("focus", onVisible)
    return () => {
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener("focus", onVisible)
    }
  }, [readIfVisible])

  const toLatest = () => {
    pin.current = null
    if (thread?.hasMoreAfter) {
      lastCount.current = 0
      messaging.loadThread(id)
    } else scrollToBottom(true)
  }

  /* ── Actions ── */

  const run = async (fn, fallback) => {
    try {
      const res = await fn()
      if (res?.data?.data?.message) messaging.dispatch({ type: "message:upsert", message: res.data.data.message, me, isNew: false })
      return res
    } catch (err) {
      toast.error(messagesApi.errorMessage(err, fallback))
      return null
    }
  }

  const actions = useMemo(
    () => ({
      reply: (m) => {
        setEditing(null)
        setReplyTo(m)
      },
      edit: (m) => {
        setReplyTo(null)
        setEditing(m)
      },
      forward: (m) => setForwarding(m),
      report: (m) => setReporting(m),
      info: (m) => setInfo(m),
      jump: (seq) => (seq ? jumpTo(seq) : null),
      openImage: (attachment, url) => setImage({ attachment, url }),
      react: (m, emoji, on) => run(() => (on ? messagesApi.addReaction(m.id, emoji) : messagesApi.removeReaction(m.id, emoji)), "Couldn’t update the reaction."),
      unsend: async (m) => {
        if (await confirm({ title: "Unsend this message?", description: "It will be removed for everyone in this chat. They’ll see that a message was unsent.", confirmLabel: "Unsend" })) {
          run(() => messagesApi.unsendMessage(m.id), "Couldn’t unsend the message.")
        }
      },
      hide: async (m) => {
        if (await confirm({ title: "Delete this message for you?", description: "Others in the chat will still see it.", confirmLabel: "Delete for me" })) {
          const res = await run(() => messagesApi.hideMessage(m.id), "Couldn’t delete the message.")
          if (res) messaging.dispatch({ type: "message:remove", conversationId: id, messageId: m.id })
        }
      },
      retry: (m) => messaging.retry(id, m.clientId),
      discard: (m) => messaging.discard(id, m.clientId),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messaging, id, me, jumpTo, confirm]
  )

  const saveEdit = async (m, text) => {
    const res = await run(() => messagesApi.editMessage(m.id, text), "Couldn’t save the edit.")
    if (!res) throw new Error("not saved")
  }

  const send = ({ text, attachments }) => {
    messaging.send(id, { text, attachments, replyTo })
    setReplyTo(null)
    atBottom.current = true
    if (thread?.hasMoreAfter) toLatest()
  }

  const { emitTyping, markRead } = messaging
  const onTyping = useCallback((on) => emitTyping(id, on), [emitTyping, id]) // returns whether it was sent

  const disabledReason = conversation.left
    ? "You’re no longer in this group, so you can’t send messages."
    : conversation.blocked
      ? conversation.other && "You can’t message this person while one of you has blocked the other."
      : conversation.type === "direct" && conversation.other && !conversation.other.active
        ? "This person is no longer active in the workspace."
        : null

  const presence = conversation.other ? state.presence[conversation.other.id] : null
  const sub = subtitle(conversation, presence, typing, detail)

  /* ── Render ── */

  // Messages grouped by day, with whether each joins the one before (same sender, within minutes).
  const firstUnreadSeq = unreadFrom != null ? items.find((x) => x.seq >= unreadFrom && x.senderId !== me && !x.pending)?.seq : null
  const days = []
  let prev = null
  for (const m of items) {
    const key = dayKey(m.createdAt)
    const newDay = days.at(-1)?.key !== key
    if (newDay) days.push({ key, items: [] })
    const joined = !newDay && prev && prev.kind !== "system" && m.kind !== "system" && prev.senderId === m.senderId && new Date(m.createdAt) - new Date(prev.createdAt) < JOIN_MS
    days.at(-1).items.push({ m, joined, showDivider: firstUnreadSeq != null && m.seq === firstUnreadSeq })
    prev = m
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2 sm:px-3">
        <Button variant="ghost" size="icon" className="md:hidden" onClick={onBack} aria-label="Back to conversations">
          <ArrowLeft />
        </Button>
        <button type="button" onClick={onToggleDetails} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg p-1 text-left outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50" aria-label={`Details for ${conversation.name}`}>
          <ConversationAvatar conversation={conversation} online={presence?.online} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold">{conversation.name}</span>
            <span className={cn("block truncate text-xs", typing && Object.keys(typing).length ? "text-primary italic" : "text-muted-foreground")} aria-live="polite">{sub}</span>
          </span>
        </button>
        <Button variant={searching ? "secondary" : "ghost"} size="icon" onClick={() => setSearching((s) => !s)} aria-label="Search this conversation" title="Search" aria-pressed={searching}>
          <Search />
        </Button>
        <Button variant={detailsOpen ? "secondary" : "ghost"} size="icon" onClick={onToggleDetails} aria-label="Conversation details" title="Details" aria-pressed={detailsOpen}>
          <Info />
        </Button>
      </header>

      {searching && <ThreadSearch conversationId={id} onJump={jumpTo} onClose={() => setSearching(false)} />}

      <div className="relative min-h-0 flex-1">
        <div ref={scroller} onScroll={onScroll} className="absolute inset-0 overflow-y-auto overscroll-contain py-2" role="log" aria-label={`Messages with ${conversation.name}`} aria-busy={Boolean(thread?.loading)}>
          <div ref={content}>
          {thread?.loading === "older" && (
            <div className="flex justify-center py-2" role="status">
              <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-label="Loading earlier messages" />
            </div>
          )}
          {!thread?.hasMoreBefore && thread?.loaded && (
            <p className="px-6 py-4 text-center text-xs text-muted-foreground">
              {conversation.type === "direct" ? `This is the start of your conversation with ${conversation.name}.` : "This is the start of the conversation."}
            </p>
          )}
          {thread?.error && (
            <div role="alert" className="mx-4 my-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {thread.error}
              <Button variant="outline" size="sm" className="ml-2" onClick={() => messaging.loadThread(id)}>Try again</Button>
            </div>
          )}
          {!thread?.loaded && !thread?.error && (
            <div className="space-y-3 px-4 py-2" aria-busy="true">
              {[60, 40, 75, 50, 30].map((w, i) => (
                <div key={i} className={cn("flex", i % 2 ? "justify-end" : "justify-start")}>
                  <Skeleton className="h-10 rounded-2xl" style={{ width: `${w}%` }} />
                </div>
              ))}
            </div>
          )}
          {days.map((group) => (
            // Each day is its own block, so its sticky label scrolls away when the next day's arrives.
            <div key={group.key}>
              <div className="sticky top-0 z-10 my-2 flex justify-center" role="separator" aria-label={dayLabel(group.items[0].m.createdAt)}>
                <span className="rounded-full border bg-background px-3 py-0.5 text-xs text-muted-foreground shadow-sm">{dayLabel(group.items[0].m.createdAt)}</span>
              </div>
              {group.items.map(({ m, joined, showDivider }) => (
                <Fragment key={m.id}>
                  {showDivider && (
                    <div data-unread-divider className="my-2 flex items-center gap-2 px-4 text-xs font-medium text-primary" role="separator" aria-label="Unread messages">
                      <span className="h-px flex-1 bg-primary/40" />
                      Unread messages
                      <span className="h-px flex-1 bg-primary/40" />
                    </div>
                  )}
                  <MessageBubble
                    message={m}
                    me={me}
                    isGroup={conversation.type === "group"}
                    showSender={!joined}
                    joined={joined}
                    highlight={highlight === m.seq}
                    receipt={receiptFor(m)}
                    canAct={!conversation.left}
                    nameOf={nameOf}
                    actions={actions}
                  />
                </Fragment>
              ))}
            </div>
          ))}
          {thread?.loading === "newer" && thread?.hasMoreAfter && (
            <div className="flex justify-center py-2" role="status">
              <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-label="Loading newer messages" />
            </div>
          )}
          </div>
        </div>

        {(newCount > 0 || thread?.hasMoreAfter) && (
          <Button size="sm" variant="secondary" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-md" onClick={toLatest}>
            <ArrowDown data-icon="inline-start" />
            {newCount > 0 ? `${plural(newCount, "new message")}` : "Jump to latest"}
          </Button>
        )}
      </div>

      <Composer
        conversation={conversation}
        me={me}
        replyTo={replyTo}
        editing={editing}
        onCancelReply={() => setReplyTo(null)}
        onCancelEdit={() => setEditing(null)}
        onSend={send}
        onSaveEdit={saveEdit}
        onTyping={onTyping}
        disabledReason={disabledReason}
      />

      <ForwardDialog message={forwarding} conversations={sortConversations(Object.values(state.conversations))} onClose={() => setForwarding(null)} />
      <ReportDialog message={reporting} onClose={() => setReporting(null)} onBlock={onBlock} />
      <MessageInfoDialog
        message={info}
        me={me}
        members={(detail?.members || []).map((m) => ({ ...m, ...receipts?.[m.id] }))}
        onClose={() => setInfo(null)}
      />
      <ImageViewer image={image} onClose={() => setImage(null)} />
      {confirmDialog}
    </div>
  )
}
