import { memo } from "react"
import {
  AlertCircle, Ban, Check, CheckCheck, Clock, Copy, CornerUpLeft, Flag, Forward, Info, MoreHorizontal,
  Pencil, RotateCcw, SmilePlus, Trash2, Undo2,
} from "lucide-react"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { EmojiPicker } from "./EmojiPicker"
import { Attachments } from "./media"
import { QUICK_REACTIONS, attachmentWord, fullTime, linkParts, messageTime } from "./lib"

export const EDIT_WINDOW_MS = 15 * 60 * 1000
export const UNSEND_WINDOW_MS = 24 * 60 * 60 * 1000

function Text({ text }) {
  return linkParts(text).map((p, i) =>
    p.href ? (
      <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow" className="break-all underline underline-offset-2">
        {p.text}
      </a>
    ) : (
      <span key={i}>{p.text}</span>
    )
  )
}

function ReplyQuote({ reply, mine, onJump }) {
  if (reply.unavailable) {
    return <div className={cn("mb-1 rounded-md border-l-2 px-2 py-1 text-xs italic opacity-70", mine ? "border-primary-foreground/50" : "border-foreground/30")}>Original message unavailable</div>
  }
  return (
    <button
      type="button"
      onClick={() => onJump(reply.seq)}
      className={cn("mb-1 block w-full rounded-md border-l-2 px-2 py-1 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50", mine ? "border-primary-foreground/50 bg-primary-foreground/10" : "border-foreground/30 bg-background/60")}
      aria-label={`Replying to ${reply.senderName}. Go to that message`}
    >
      <span className="block font-medium">{reply.senderName}</span>
      <span className="line-clamp-2 opacity-80">{reply.unsent ? "This message was unsent" : reply.text || attachmentWord(reply.attachmentKind)}</span>
    </button>
  )
}

/** Sent / delivered / read for my own messages; "read by n" in groups. */
function Status({ message, receipt }) {
  if (message.pending) {
    return message.status === "failed" ? (
      <AlertCircle className="size-3.5 text-destructive" aria-label="Not sent" />
    ) : (
      <Clock className="size-3.5" aria-label="Sending" />
    )
  }
  if (!receipt) return null
  const { state, title } = receipt
  const Icon = state === "sent" ? Check : CheckCheck
  return (
    <span title={title} className="inline-flex">
      <Icon className={cn("size-3.5", state === "read" && "text-sky-300 dark:text-sky-600")} aria-hidden="true" />
      <span className="sr-only">{title}</span>
    </span>
  )
}

function Reactions({ reactions, me, nameOf, onToggle, disabled }) {
  const groups = new Map()
  for (const r of reactions) {
    const g = groups.get(r.emoji) || { emoji: r.emoji, users: [] }
    g.users.push(r.userId)
    groups.set(r.emoji, g)
  }
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {[...groups.values()].map((g) => {
        const mine = g.users.includes(me)
        const who = g.users.map((u) => (u === me ? "You" : nameOf(u))).join(", ")
        return (
          <button
            key={g.emoji}
            type="button"
            disabled={disabled}
            onClick={() => onToggle(g.emoji, !mine)}
            title={who}
            aria-label={`${g.emoji} ${g.users.length}: ${who}. ${mine ? "Remove your reaction" : "React with this"}`}
            aria-pressed={mine}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-full border bg-background px-1.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:hover:bg-background",
              mine && "border-primary/50 bg-primary/10"
            )}
          >
            <span>{g.emoji}</span>
            <span className="tabular-nums">{g.users.length}</span>
          </button>
        )
      })}
    </div>
  )
}

/**
 * One message. Its actions show on hover and when it has focus (keyboard, or a tap on touch
 * screens), so every action is reachable without a mouse.
 */
export const MessageBubble = memo(function MessageBubble({
  message, me, isGroup, showSender, joined, highlight, receipt, canAct, nameOf, actions,
}) {
  const mine = message.senderId === me
  const unsent = Boolean(message.unsentAt)

  if (message.kind === "system") {
    return (
      <div className="my-2 flex justify-center px-4" data-seq={message.seq}>
        <p className="rounded-full bg-muted px-3 py-1 text-center text-xs text-muted-foreground">
          {message.system?.text} · <time dateTime={message.createdAt} title={fullTime(message.createdAt)}>{messageTime(message.createdAt)}</time>
        </p>
      </div>
    )
  }

  const age = Date.now() - new Date(message.createdAt).getTime()
  const live = !message.pending && !unsent && canAct
  const canEdit = live && mine && age < EDIT_WINDOW_MS
  const canUnsend = live && mine && age < UNSEND_WINDOW_MS
  const failed = message.pending && message.status === "failed"

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.text)
      toast.success("Copied")
    } catch {
      toast.error("Couldn’t copy. Select the text and copy it instead.")
    }
  }

  return (
    <div
      data-seq={message.seq}
      className={cn("group/msg relative flex px-3 sm:px-4", mine ? "justify-end" : "justify-start", joined ? "mt-0.5" : "mt-3")}
    >
      <div className={cn("flex max-w-[min(85%,40rem)] flex-col", mine ? "items-end" : "items-start")}>
        {showSender && !mine && isGroup && <span className="mb-0.5 px-1 text-xs font-medium text-muted-foreground">{message.senderName}</span>}
        {message.forwarded && !unsent && (
          <span className="mb-0.5 inline-flex items-center gap-1 px-1 text-xs text-muted-foreground">
            <Forward className="size-3" aria-hidden="true" />
            Forwarded
          </span>
        )}
        <div className={cn("flex items-end gap-1", mine && "flex-row-reverse")}>
          <div
            tabIndex={0}
            aria-label={`${mine ? "You" : message.senderName}, ${messageTime(message.createdAt)}`}
            className={cn(
              "min-w-0 rounded-2xl px-3 py-2 text-sm wrap-break-word whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50 transition-shadow",
              mine ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
              unsent && "border border-dashed bg-transparent text-muted-foreground italic",
              failed && "opacity-70",
              highlight && "ring-3 ring-ring/60"
            )}
          >
            {unsent ? (
              <span className="inline-flex items-center gap-1.5">
                <Ban className="size-3.5" aria-hidden="true" />
                {message.moderated ? "Removed by an administrator" : mine ? "You unsent a message" : "This message was unsent"}
              </span>
            ) : (
              <>
                {message.replyTo && <ReplyQuote reply={message.replyTo} mine={mine} onJump={actions.jump} />}
                {message.attachments?.length > 0 && (
                  <div className={cn(message.text && "mb-1.5")}>
                    <Attachments attachments={message.attachments} mine={mine} onOpenImage={actions.openImage} />
                  </div>
                )}
                {message.text && <Text text={message.text} />}
              </>
            )}
            <span className={cn("mt-0.5 flex items-center justify-end gap-1 text-[0.6875rem] leading-none", mine && !unsent ? "text-primary-foreground/70" : "text-muted-foreground")}>
              {message.editedAt && !unsent && <span>edited</span>}
              <time dateTime={message.createdAt} title={fullTime(message.createdAt)}>{messageTime(message.createdAt)}</time>
              {mine && !unsent && <Status message={message} receipt={receipt} />}
            </span>
          </div>

          {live && (
            <div
              className={cn(
                "flex shrink-0 items-center opacity-0 transition-opacity group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 has-data-[state=open]:opacity-100",
                // Phones have no hover: a tap on the message (which focuses it) shows them.
                "max-sm:hidden max-sm:opacity-100 max-sm:group-focus-within/msg:flex!"
              )}
            >
              <EmojiPicker
                label="React with an emoji"
                align={mine ? "end" : "start"}
                onPick={(e) => actions.react(message, e, true)}
                trigger={
                  <Button variant="ghost" size="icon" className="size-7" aria-label="Add a reaction" title="React">
                    <SmilePlus />
                  </Button>
                }
              />
              <Button variant="ghost" size="icon" className="size-7" aria-label="Reply" title="Reply" onClick={() => actions.reply(message)}>
                <CornerUpLeft />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-7" aria-label="More actions" title="More">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align={mine ? "end" : "start"} className="min-w-44">
                  <div className="flex justify-between gap-0.5 px-1 py-1" role="group" aria-label="Quick reactions">
                    {QUICK_REACTIONS.map((e) => (
                      <DropdownMenuItem key={e} className="size-8 justify-center p-0 text-lg" onSelect={() => actions.react(message, e, true)} aria-label={`React with ${e}`}>
                        {e}
                      </DropdownMenuItem>
                    ))}
                  </div>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => actions.reply(message)}><CornerUpLeft />Reply</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => actions.forward(message)}><Forward />Forward</DropdownMenuItem>
                  {message.text && <DropdownMenuItem onSelect={copy}><Copy />Copy text</DropdownMenuItem>}
                  {canEdit && message.text !== undefined && <DropdownMenuItem onSelect={() => actions.edit(message)}><Pencil />Edit</DropdownMenuItem>}
                  {mine && isGroup && <DropdownMenuItem onSelect={() => actions.info(message)}><Info />Message info</DropdownMenuItem>}
                  <DropdownMenuSeparator />
                  {canUnsend && <DropdownMenuItem onSelect={() => actions.unsend(message)}><Undo2 />Unsend for everyone</DropdownMenuItem>}
                  <DropdownMenuItem onSelect={() => actions.hide(message)}><Trash2 />Delete for me</DropdownMenuItem>
                  {!mine && <DropdownMenuItem variant="destructive" onSelect={() => actions.report(message)}><Flag />Report</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </div>

        {failed && (
          <div className="mt-1 flex items-center gap-2 text-xs text-destructive" role="alert">
            <span>{message.error || "Not sent."}</span>
            <Button variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={() => actions.retry(message)}>
              <RotateCcw data-icon="inline-start" />
              Retry
            </Button>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => actions.discard(message)}>
              Discard
            </Button>
          </div>
        )}
        {!unsent && message.reactions?.length > 0 && (
          <Reactions reactions={message.reactions} me={me} nameOf={nameOf} disabled={!canAct} onToggle={(emoji, on) => actions.react(message, emoji, on)} />
        )}
      </div>
    </div>
  )
})
