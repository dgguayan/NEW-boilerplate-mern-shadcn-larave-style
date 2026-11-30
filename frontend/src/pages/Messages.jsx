import { useCallback, useEffect, useState } from "react"
import { useNavigate, useParams, useSearchParams } from "react-router-dom"
import { MessagesSquare } from "lucide-react"
import { toast } from "sonner"

import * as messagesApi from "@/api/messages.api"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { ConversationList } from "@/components/messages/ConversationList"
import { DetailsPanel } from "@/components/messages/DetailsPanel"
import { NewChatDialog } from "@/components/messages/dialogs"
import { useMessaging } from "@/components/messages/MessagingProvider"
import { Thread } from "@/components/messages/Thread"

const DETAILS_KEY = "messages.detailsOpen"
const wide = () => window.matchMedia?.("(min-width: 80rem)").matches ?? true

/**
 * Messages: the conversation list beside the open conversation (and its details on wide screens).
 * Phones show one pane at a time; the list is /messages, a conversation is /messages/:id.
 */
export default function MessagesPage() {
  const messaging = useMessaging()
  const { state } = messaging
  const { conversationId } = useParams()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const [newChat, setNewChat] = useState(null) // "direct" | "group"
  const [isWide, setIsWide] = useState(wide)
  // The side panel on wide screens remembers whether it was open; the sheet on smaller ones starts closed.
  const [detailsOpen, setDetailsOpen] = useState(() => {
    try {
      return wide() && localStorage.getItem(DETAILS_KEY) === "1"
    } catch {
      return false
    }
  })
  const [missing, setMissing] = useState(false)
  const jumpSeq = Number(params.get("m")) || null

  useEffect(() => {
    const mq = window.matchMedia?.("(min-width: 80rem)")
    if (!mq) return undefined
    const on = () => {
      setIsWide(mq.matches)
      if (!mq.matches) setDetailsOpen(false)
    }
    mq.addEventListener("change", on)
    return () => mq.removeEventListener("change", on)
  }, [])

  const conversation = conversationId ? state.conversations[conversationId] : null

  // A link to a chat that isn't in the list yet (a new direct chat, or from a notification).
  useEffect(() => {
    setMissing(false)
    if (!conversationId || conversation || !state.list.loaded) return
    messaging.loadConversation(conversationId).catch(() => setMissing(true))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, state.list.loaded])

  // The jump target in ?m= is used once.
  useEffect(() => {
    if (!jumpSeq) return undefined
    const t = setTimeout(() => setParams((p) => { p.delete("m"); return p }, { replace: true }), 1500)
    return () => clearTimeout(t)
  }, [jumpSeq, setParams])

  const toggleDetails = () => {
    if (!isWide) return setDetailsOpen((o) => !o)
    setDetailsOpen((o) => {
      try {
        localStorage.setItem(DETAILS_KEY, o ? "0" : "1")
      } catch {
        /* not kept */
      }
      return !o
    })
  }

  const openCreated = (view) => {
    messaging.dispatch({ type: "conv:upsert", conversation: view })
    navigate(`/messages/${view.id}`)
  }

  const openPerson = async (person) => {
    try {
      const res = await messagesApi.openDirect(person.id)
      openCreated(res.data.data)
    } catch (err) {
      toast.error(messagesApi.errorMessage(err, "Couldn’t open the chat."))
    }
  }

  const setBlock = useCallback(
    async (userId, blocking) => {
      try {
        await (blocking ? messagesApi.block(userId) : messagesApi.unblock(userId))
        toast.success(blocking ? "Blocked" : "Unblocked")
        messaging.loadList()
        if (conversationId) messaging.loadConversation(conversationId).catch(() => {})
      } catch (err) {
        toast.error(messagesApi.errorMessage(err, blocking ? "Couldn’t block them." : "Couldn’t unblock them."))
        throw err
      }
    },
    [messaging, conversationId]
  )

  const details = conversation && <DetailsPanel messaging={messaging} conversation={conversation} onLeft={() => navigate("/messages")} onBlockChange={setBlock} />

  return (
    <div className="flex h-[calc(100svh-4rem)] min-h-140 w-full min-w-0 overflow-hidden">
      <aside
        aria-label="Conversations"
        className={cn("flex min-h-0 w-full flex-col bg-background md:w-[22rem] md:shrink-0 md:border-r lg:w-96", conversationId && "max-md:hidden")}
      >
        <ConversationList messaging={messaging} activeId={conversationId} onNew={setNewChat} onOpenPerson={openPerson} />
      </aside>

      {/* A section, not <main>: the app layout's content area is already the page's main landmark. */}
      <section aria-label={conversation ? `Conversation with ${conversation.name}` : "Conversation"} className={cn("flex min-h-0 min-w-0 flex-1", !conversationId && "max-md:hidden")}>
        {conversation ? (
          <Thread
            key={conversation.id}
            messaging={messaging}
            conversation={conversation}
            jumpSeq={jumpSeq}
            onBack={() => navigate("/messages")}
            detailsOpen={detailsOpen}
            onToggleDetails={toggleDetails}
            onBlock={(userId) => setBlock(userId, true)}
          />
        ) : conversationId && !missing ? (
          <div className="flex flex-1 flex-col gap-3 p-4" aria-busy="true">
            <Skeleton className="h-10 w-1/2" />
            <Skeleton className="h-16 w-2/3" />
            <Skeleton className="ml-auto h-12 w-1/2" />
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <MessagesSquare className="size-8 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium">{missing ? "This conversation isn’t available" : "Choose a conversation"}</p>
            <p className="max-w-xs text-xs text-muted-foreground">
              {missing ? "You may have left it, or it was removed from your list." : "Pick a chat on the left, or start a new one with someone in your workspace."}
            </p>
            <Button className="mt-2" onClick={() => setNewChat("direct")}>New message</Button>
          </div>
        )}
      </section>

      {conversation && isWide && detailsOpen && (
        <aside aria-label="Conversation details" className="flex min-h-0 w-80 shrink-0 flex-col border-l">
          {details}
        </aside>
      )}
      {conversation && !isWide && (
        <Sheet open={detailsOpen} onOpenChange={setDetailsOpen}>
          <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-sm">
            <SheetHeader className="border-b">
              <SheetTitle>Details</SheetTitle>
              <SheetDescription className="sr-only">Settings and people for {conversation.name}</SheetDescription>
            </SheetHeader>
            {details}
          </SheetContent>
        </Sheet>
      )}

      <NewChatDialog open={Boolean(newChat)} mode={newChat || "direct"} onClose={() => setNewChat(null)} onCreated={openCreated} />
    </div>
  )
}
