import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { io } from "socket.io-client"
import { toast } from "sonner"

import api from "@/api/axios"
import * as messagesApi from "@/api/messages.api"
import { useAuth } from "@/hooks/useAuth"
import { attachmentWord, newClientId, playChime } from "./lib"

/*
 * Messaging state for the whole app: the conversation list, loaded threads, messages being
 * sent (the outbox), presence, typing and receipts, kept current by the live connection.
 * Mounted once inside the signed-in layout, so unread badges and notifications work on every page.
 */

const MessagingContext = createContext(null)
const UnreadContext = createContext({ total: 0, connected: false })

export const useMessaging = () => useContext(MessagingContext)
export const useUnreadMessages = () => useContext(UnreadContext)

const SOCKET_URL = /^https?:\/\//.test(messagesApi.API_BASE) ? new URL(messagesApi.API_BASE).origin : undefined
const TYPING_MS = 6000
const OUTBOX_KEY = (userId) => `messages.outbox.${userId}`

const initial = {
  status: "connecting", // connecting | online | reconnecting | offline
  list: { loaded: false, error: null },
  conversations: {},
  threads: {}, // id → { messages, hasMoreBefore, hasMoreAfter, loading, error, loaded }
  outbox: {}, // id → [{ clientId, text, replyTo, attachments, uploadIds, status, error, retryable, createdAt }]
  typing: {}, // id → { userId: { name, until } }
  presence: {}, // userId → { online, lastSeenAt }
  receipts: {}, // id → { userId: { lastDeliveredSeq, lastReadSeq } }
  details: {}, // id → conversation with members
  prefs: null,
}

const bySeq = (a, b) => a.seq - b.seq

function upsertMessage(list, message) {
  const i = list.findIndex((m) => m.id === message.id)
  if (i >= 0) {
    const copy = list.slice()
    copy[i] = message
    return copy
  }
  return [...list, message].sort(bySeq)
}

function summaryOf(m) {
  const first = m.attachments?.[0]
  const preview = m.unsentAt
    ? ""
    : m.kind === "system"
      ? m.system?.text
      : m.text || (first ? (m.attachments.length > 1 ? `${m.attachments.length} attachments` : first.kind === "file" ? `File: ${first.name}` : attachmentWord(first.kind)) : "")
  return { id: m.id, seq: m.seq, senderId: m.senderId, senderName: m.senderName, kind: m.kind, preview: (preview || "").slice(0, 140), unsent: Boolean(m.unsentAt), at: m.createdAt }
}

function reducer(state, action) {
  switch (action.type) {
    case "status":
      return { ...state, status: action.status }
    case "list:loaded": {
      const conversations = {}
      const presence = { ...state.presence }
      for (const c of action.conversations) {
        conversations[c.id] = c
        if (c.other?.id && c.other.online !== undefined) presence[c.other.id] = { online: c.other.online, lastSeenAt: c.other.lastSeenAt }
      }
      // Keep a direct chat being started (not listed until someone writes in it).
      for (const [id, c] of Object.entries(state.conversations)) if (!conversations[id] && c.type === "direct" && !c.lastMessage) conversations[id] = c
      return { ...state, conversations, presence, list: { loaded: true, error: null } }
    }
    case "list:error":
      return { ...state, list: { ...state.list, error: action.error } }
    case "conv:upsert": {
      const c = action.conversation
      const presence = c.other?.id && c.other.online !== undefined ? { ...state.presence, [c.other.id]: { online: c.other.online, lastSeenAt: c.other.lastSeenAt } } : state.presence
      return { ...state, presence, conversations: { ...state.conversations, [c.id]: { ...state.conversations[c.id], ...c } } }
    }
    case "conv:patch": {
      const c = state.conversations[action.id]
      if (!c) return state
      return { ...state, conversations: { ...state.conversations, [action.id]: { ...c, ...action.patch } } }
    }
    case "conv:remove": {
      const conversations = { ...state.conversations }
      delete conversations[action.id]
      return { ...state, conversations }
    }
    case "thread:loading":
      return { ...state, threads: { ...state.threads, [action.id]: { messages: [], ...state.threads[action.id], loading: action.what, error: null } } }
    case "thread:error":
      return { ...state, threads: { ...state.threads, [action.id]: { messages: [], ...state.threads[action.id], loading: null, error: action.error } } }
    case "thread:loaded": {
      const t = state.threads[action.id] || { messages: [] }
      const { messages, hasMoreBefore, hasMoreAfter, mode } = action
      let next
      if (mode === "older") next = { ...t, messages: [...messages, ...t.messages.filter((m) => !messages.some((x) => x.id === m.id))].sort(bySeq), hasMoreBefore }
      else if (mode === "newer") {
        let list = t.messages
        for (const m of messages) list = upsertMessage(list, m)
        next = { ...t, messages: list, hasMoreAfter }
      } else next = { ...t, messages, hasMoreBefore, hasMoreAfter: Boolean(hasMoreAfter) }
      return { ...state, threads: { ...state.threads, [action.id]: { ...next, loading: null, error: null, loaded: true } } }
    }
    case "message:upsert": {
      const { message: m, me, reading } = action
      const id = m.conversationId
      const t = state.threads[id]
      const existed = Boolean(t?.messages.some((x) => x.id === m.id))
      let threads = state.threads
      // A thread showing an older stretch (after a jump) is not extended past its end.
      if (t?.loaded && (existed || !t.hasMoreAfter)) threads = { ...threads, [id]: { ...t, messages: upsertMessage(t.messages, m) } }
      let outbox = state.outbox
      if (m.senderId === me && m.clientId && outbox[id]?.some((o) => o.clientId === m.clientId)) {
        outbox = { ...outbox, [id]: outbox[id].filter((o) => o.clientId !== m.clientId) }
      }
      let conversations = state.conversations
      const c = conversations[id]
      if (c) {
        const isLatest = !c.lastMessage || m.seq >= (c.lastMessage.seq || 0)
        const counts = action.isNew && !existed && m.senderId !== me && m.kind === "text" && !reading
        const patch = {
          seq: Math.max(c.seq || 0, m.seq),
          ...(isLatest && { lastMessage: summaryOf(m), lastMessageAt: m.createdAt }),
          ...(counts && { unread: (c.unread || 0) + 1 }),
          ...(m.senderId === me && { lastReadSeq: Math.max(c.lastReadSeq || 0, m.seq) }),
        }
        conversations = { ...conversations, [id]: { ...c, ...patch } }
      }
      // Whoever just sent a message has stopped typing.
      let typing = state.typing
      if (typing[id]?.[m.senderId]) {
        const forConv = { ...typing[id] }
        delete forConv[m.senderId]
        typing = { ...typing, [id]: forConv }
      }
      return { ...state, threads, outbox, conversations, typing }
    }
    case "message:remove": {
      const t = state.threads[action.conversationId]
      if (!t) return state
      return { ...state, threads: { ...state.threads, [action.conversationId]: { ...t, messages: t.messages.filter((m) => m.id !== action.messageId) } } }
    }
    case "outbox:add": {
      const list = state.outbox[action.conversationId] || []
      return { ...state, outbox: { ...state.outbox, [action.conversationId]: [...list, action.item] } }
    }
    case "outbox:update": {
      const list = state.outbox[action.conversationId] || []
      return { ...state, outbox: { ...state.outbox, [action.conversationId]: list.map((o) => (o.clientId === action.clientId ? { ...o, ...action.patch } : o)) } }
    }
    case "outbox:remove": {
      const list = state.outbox[action.conversationId] || []
      return { ...state, outbox: { ...state.outbox, [action.conversationId]: list.filter((o) => o.clientId !== action.clientId) } }
    }
    case "typing": {
      const forConv = { ...state.typing[action.conversationId] }
      if (action.typing) forConv[action.userId] = { name: action.name, until: Date.now() + TYPING_MS }
      else delete forConv[action.userId]
      return { ...state, typing: { ...state.typing, [action.conversationId]: forConv } }
    }
    case "typing:expire": {
      const now = Date.now()
      let changed = false
      const typing = {}
      for (const [id, people] of Object.entries(state.typing)) {
        typing[id] = Object.fromEntries(Object.entries(people).filter(([, p]) => p.until > now || !(changed = true)))
      }
      return changed ? { ...state, typing } : state
    }
    case "presence":
      return { ...state, presence: { ...state.presence, [action.userId]: { online: action.online, lastSeenAt: action.lastSeenAt } } }
    case "receipt": {
      const r = state.receipts[action.conversationId] || {}
      const old = r[action.userId] || {}
      return {
        ...state,
        receipts: {
          ...state.receipts,
          [action.conversationId]: {
            ...r,
            [action.userId]: {
              lastDeliveredSeq: Math.max(old.lastDeliveredSeq || 0, action.lastDeliveredSeq || 0),
              lastReadSeq: Math.max(old.lastReadSeq || 0, action.lastReadSeq || 0),
            },
          },
        },
      }
    }
    case "details": {
      const d = action.detail
      const receipts = Object.fromEntries(d.members.map((m) => [m.id, { lastDeliveredSeq: m.lastDeliveredSeq, lastReadSeq: m.lastReadSeq }]))
      const presence = { ...state.presence }
      for (const m of d.members) if (!m.isMe) presence[m.id] = { online: m.online, lastSeenAt: m.lastSeenAt }
      const { members, ...view } = d
      return {
        ...state,
        presence,
        details: { ...state.details, [d.id]: d },
        receipts: { ...state.receipts, [d.id]: { ...state.receipts[d.id], ...receipts } },
        conversations: { ...state.conversations, [d.id]: { ...state.conversations[d.id], ...view } },
      }
    }
    case "prefs":
      return { ...state, prefs: action.prefs }
    default:
      return state
  }
}

export function MessagingProvider({ children }) {
  const { user } = useAuth()
  const me = user?.id || user?._id
  const navigate = useNavigate()
  const [state, dispatch] = useReducer(reducer, initial)
  const stateRef = useRef(state)
  stateRef.current = state
  const socketRef = useRef(null)
  const activeRef = useRef(null) // the conversation open on screen
  const readInFlight = useRef(new Set())

  /* ── Loading ── */

  const loadList = useCallback(async () => {
    try {
      const res = await messagesApi.listConversations()
      dispatch({ type: "list:loaded", conversations: res.data.data.conversations })
    } catch (err) {
      dispatch({ type: "list:error", error: messagesApi.errorMessage(err, "Couldn’t load your conversations.") })
    }
  }, [])

  const loadConversation = useCallback(async (id) => {
    try {
      const res = await messagesApi.getConversation(id)
      dispatch({ type: "details", detail: res.data.data })
      return res.data.data
    } catch (err) {
      if (err.response?.status === 404) dispatch({ type: "conv:remove", id })
      throw err
    }
  }, [])

  const loadThread = useCallback(async (id, mode = "latest", seq) => {
    const t = stateRef.current.threads[id]
    if (t?.loading && mode !== "latest" && mode !== "around") return
    const params =
      mode === "older" ? { before: t?.messages[0]?.seq } : mode === "newer" ? { after: t?.messages.at(-1)?.seq ?? 0 } : mode === "around" ? { around: seq } : {}
    if (mode === "older" && !params.before) return
    dispatch({ type: "thread:loading", id, what: mode })
    try {
      const res = await messagesApi.listMessages(id, params)
      dispatch({ type: "thread:loaded", id, mode, ...res.data.data })
    } catch (err) {
      dispatch({ type: "thread:error", id, error: messagesApi.errorMessage(err, "Couldn’t load messages.") })
    }
  }, [])

  /* ── Reading ── */

  const markRead = useCallback(async (id) => {
    const c = stateRef.current.conversations[id]
    if (!c || c.left || readInFlight.current.has(id)) return
    const seq = Math.max(c.seq || 0, c.lastMessage?.seq || 0)
    if (!c.unread && (c.lastReadSeq || 0) >= seq) return
    readInFlight.current.add(id)
    dispatch({ type: "conv:patch", id, patch: { unread: 0, lastReadSeq: seq } })
    try {
      await messagesApi.markRead(id, seq)
    } catch {
      /* the next visit marks it again */
    } finally {
      readInFlight.current.delete(id)
    }
  }, [])

  const setActive = useCallback((id) => {
    activeRef.current = id
  }, [])

  /* ── Sending ── */

  const attempt = useCallback(async (conversationId, item) => {
    dispatch({ type: "outbox:update", conversationId, clientId: item.clientId, patch: { status: "sending", error: null } })
    try {
      const res = await messagesApi.sendMessage(conversationId, {
        clientId: item.clientId,
        text: item.text,
        ...(item.replyTo && { replyToId: item.replyTo.id }),
        uploadIds: item.uploadIds,
      })
      dispatch({ type: "message:upsert", message: res.data.data.message, me, isNew: true })
    } catch (err) {
      const status = err.response?.status
      dispatch({
        type: "outbox:update",
        conversationId,
        clientId: item.clientId,
        patch: {
          status: "failed",
          retryable: !status || status >= 500 || status === 429,
          // A proxy answers 502/504 when the server is down; that is a connection problem too.
          error: !status || [502, 503, 504].includes(status) ? "Not sent: no connection." : `Not sent: ${messagesApi.errorMessage(err, "something went wrong.")}`,
        },
      })
    }
  }, [me])

  /** Queues a message and sends it; it shows at once and is retried after a lost connection. */
  const send = useCallback((conversationId, { text, replyTo, attachments = [] }) => {
    const item = {
      clientId: newClientId(),
      conversationId,
      text,
      replyTo: replyTo || null,
      attachments,
      uploadIds: attachments.map((a) => a.id),
      status: "sending",
      createdAt: new Date().toISOString(),
    }
    dispatch({ type: "outbox:add", conversationId, item })
    attempt(conversationId, item)
  }, [attempt])

  const retry = useCallback((conversationId, clientId) => {
    const item = stateRef.current.outbox[conversationId]?.find((o) => o.clientId === clientId)
    if (item) attempt(conversationId, item)
  }, [attempt])

  const discard = useCallback((conversationId, clientId) => dispatch({ type: "outbox:remove", conversationId, clientId }), [])

  const retryAll = useCallback(() => {
    for (const [conversationId, list] of Object.entries(stateRef.current.outbox)) {
      for (const item of list) if (item.status === "failed" && item.retryable) attempt(conversationId, item)
    }
  }, [attempt])

  // Unsent text messages survive a reload in this browser; they come back as "not sent".
  useEffect(() => {
    if (!me) return
    try {
      const saved = JSON.parse(localStorage.getItem(OUTBOX_KEY(me)) || "[]")
      for (const item of saved) dispatch({ type: "outbox:add", conversationId: item.conversationId, item: { ...item, status: "failed", retryable: true, error: "Not sent yet." } })
    } catch {
      /* nothing saved */
    }
  }, [me])
  useEffect(() => {
    if (!me) return
    try {
      const pending = Object.values(state.outbox).flat().filter((o) => !o.uploadIds?.length)
      if (pending.length) localStorage.setItem(OUTBOX_KEY(me), JSON.stringify(pending.map(({ clientId, conversationId, text, replyTo, createdAt }) => ({ clientId, conversationId, text, replyTo, uploadIds: [], attachments: [], createdAt }))))
      else localStorage.removeItem(OUTBOX_KEY(me))
    } catch {
      /* storage blocked */
    }
  }, [state.outbox, me])

  /** @returns whether the signal went out (it doesn't while the connection is down). */
  const emitTyping = useCallback((conversationId, typing) => {
    if (!socketRef.current?.connected) return false
    socketRef.current.emit("typing", { conversationId, typing })
    return true
  }, [])

  /* ── Preferences ── */

  const loadPrefs = useCallback(async () => {
    try {
      const res = await messagesApi.getPrefs()
      dispatch({ type: "prefs", prefs: res.data.data })
    } catch {
      /* defaults apply until they load */
    }
  }, [])

  const updatePrefs = useCallback(async (changes) => {
    const res = await messagesApi.updatePrefs(changes)
    dispatch({ type: "prefs", prefs: res.data.data })
    return res.data.data
  }, [])

  /* ── Notifications ── */

  const notifyIncoming = useCallback((conversation, message) => {
    const prefs = stateRef.current.prefs || { sounds: true, inApp: true, browser: false, previews: true }
    const title = conversation.type === "group" ? `${message.senderName} in ${conversation.name}` : message.senderName
    const preview = summaryOf(message).preview || "New message"
    const body = prefs.previews ? preview : "New message"
    const open = () => navigate(`/messages/${conversation.id}`)
    const hidden = document.visibilityState !== "visible"
    if (prefs.sounds) playChime()
    if (hidden && prefs.browser && typeof Notification !== "undefined" && Notification.permission === "granted") {
      const n = new Notification(title, { body, tag: `conversation-${conversation.id}` })
      n.onclick = () => {
        window.focus()
        open()
        n.close()
      }
    } else if (prefs.inApp && !hidden) {
      toast(title, { description: body, action: { label: "Open", onClick: open }, id: `message-${conversation.id}` })
    }
  }, [navigate])

  /* ── Live connection ── */

  useEffect(() => {
    if (!me) return undefined
    loadList()
    loadPrefs()

    const socket = io(SOCKET_URL, {
      auth: (cb) => cb({ token: localStorage.getItem("accessToken") }),
      transports: ["websocket", "polling"],
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
    })
    socketRef.current = socket

    // An expired token is refreshed by any API call (axios refreshes on 401); then reconnect.
    const refreshAndReconnect = async () => {
      try {
        await api.get("/auth/me")
        socket.connect()
      } catch {
        dispatch({ type: "status", status: "offline" })
      }
    }

    const resync = () => {
      loadList()
      for (const [id, t] of Object.entries(stateRef.current.threads)) if (t.loaded && !t.hasMoreAfter) loadThread(id, "newer")
      for (const id of Object.keys(stateRef.current.details)) loadConversation(id).catch(() => {})
      retryAll()
    }

    let connectedOnce = false
    socket.on("connect", () => {
      dispatch({ type: "status", status: "online" })
      if (connectedOnce) resync()
      connectedOnce = true
    })
    socket.on("disconnect", (reason) => {
      dispatch({ type: "status", status: navigator.onLine === false ? "offline" : "reconnecting" })
      if (reason === "io server disconnect") refreshAndReconnect()
    })
    socket.on("connect_error", (err) => {
      if (err.message === "token_expired") refreshAndReconnect()
      else if (err.message === "unauthorized") dispatch({ type: "status", status: "offline" })
      else dispatch({ type: "status", status: navigator.onLine === false ? "offline" : "reconnecting" })
    })
    socket.on("auth:expired", () => {
      /* the server disconnects next; "io server disconnect" refreshes and reconnects */
    })

    socket.on("message:new", ({ message }) => {
      const s = stateRef.current
      const conversation = s.conversations[message.conversationId]
      const viewing = activeRef.current === message.conversationId && document.visibilityState === "visible"
      dispatch({ type: "message:upsert", message, me, isNew: true, reading: viewing })
      if (message.senderId === me) return
      if (message.kind === "text") socket.emit("delivered", { conversationId: message.conversationId, seq: message.seq })
      if (!conversation) {
        loadConversation(message.conversationId)
          .then((c) => message.kind === "text" && !c.muted && notifyIncoming(c, message))
          .catch(() => {})
        return
      }
      if (message.kind === "text" && !viewing && !conversation.muted) notifyIncoming(conversation, message)
      if (viewing) markRead(message.conversationId)
    })
    socket.on("message:updated", ({ message }) => dispatch({ type: "message:upsert", message, me, isNew: false }))
    socket.on("message:hidden", ({ conversationId, messageId }) => dispatch({ type: "message:remove", conversationId, messageId }))
    socket.on("receipt", (r) => dispatch({ type: "receipt", ...r }))
    socket.on("typing", (t) => dispatch({ type: "typing", ...t }))
    socket.on("presence", (p) => dispatch({ type: "presence", ...p }))
    socket.on("conversation:changed", ({ conversationId }) => {
      loadConversation(conversationId).catch(() => {})
      if (stateRef.current.threads[conversationId]?.loaded) loadThread(conversationId, "newer")
    })
    socket.on("conversation:removed", ({ conversationId }) => dispatch({ type: "conv:remove", id: conversationId }))

    const online = () => {
      if (!socket.connected) socket.connect()
      retryAll()
    }
    const offline = () => dispatch({ type: "status", status: "offline" })
    window.addEventListener("online", online)
    window.addEventListener("offline", offline)
    const expire = setInterval(() => dispatch({ type: "typing:expire" }), 2000)

    return () => {
      socket.removeAllListeners()
      socket.close()
      socketRef.current = null
      window.removeEventListener("online", online)
      window.removeEventListener("offline", offline)
      clearInterval(expire)
    }
  }, [me, loadList, loadPrefs, loadThread, loadConversation, retryAll, markRead, notifyIncoming])

  const total = useMemo(
    () => Object.values(state.conversations).reduce((n, c) => n + (!c.muted && !c.archived ? c.unread || 0 : 0), 0),
    [state.conversations]
  )

  const value = useMemo(
    () => ({
      me,
      state,
      dispatch,
      loadList,
      loadConversation,
      loadThread,
      markRead,
      setActive,
      send,
      retry,
      discard,
      emitTyping,
      updatePrefs,
      loadPrefs,
    }),
    [me, state, loadList, loadConversation, loadThread, markRead, setActive, send, retry, discard, emitTyping, updatePrefs, loadPrefs]
  )
  const unread = useMemo(() => ({ total, connected: state.status === "online" }), [total, state.status])

  return (
    <MessagingContext.Provider value={value}>
      <UnreadContext.Provider value={unread}>{children}</UnreadContext.Provider>
    </MessagingContext.Provider>
  )
}
