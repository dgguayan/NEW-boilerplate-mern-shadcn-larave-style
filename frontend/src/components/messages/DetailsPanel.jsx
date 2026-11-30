import { useEffect, useRef, useState } from "react"
import {
  Archive, ArchiveRestore, Ban, BellOff, Camera, Check, Eraser, LogOut, MoreHorizontal, Pencil, Pin, PinOff,
  ShieldCheck, ShieldOff, Trash2, UserMinus, UserPlus, X,
} from "lucide-react"
import { toast } from "sonner"

import * as messagesApi from "@/api/messages.api"
import { fieldClass } from "@/components/admin/shared"
import { useConfirm } from "@/components/map/ConfirmDialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { AddMembersDialog } from "./dialogs"
import { ConversationAvatar } from "./media"
import { presenceText } from "./lib"

const MUTE_OPTIONS = [
  ["off", "Not muted"],
  ["1h", "For 1 hour"],
  ["8h", "For 8 hours"],
  ["1w", "For 1 week"],
  ["always", "Until I turn it back on"],
]

function Section({ title, children }) {
  return (
    <section className="border-t px-4 py-3">
      {title && <h3 className="mb-2 text-xs font-medium text-muted-foreground">{title}</h3>}
      {children}
    </section>
  )
}

/** Conversation details: who's in it, its settings, and the person's own options. */
export function DetailsPanel({ messaging, conversation, onLeft, onBlockChange }) {
  const { state, me } = messaging
  const detail = state.details[conversation.id]
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(conversation.name)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirm, confirmDialog] = useConfirm()
  const photoInput = useRef(null)
  const group = conversation.type === "group"
  const admin = group && conversation.role === "admin" && !conversation.left

  useEffect(() => {
    setRenaming(false)
    setName(conversation.name)
  }, [conversation.id, conversation.name])

  const apply = (res) => res?.data?.data && messaging.dispatch(res.data.data.members ? { type: "details", detail: res.data.data } : { type: "conv:upsert", conversation: res.data.data })

  const act = async (fn, fallback, success) => {
    setBusy(true)
    try {
      const res = await fn()
      apply(res)
      if (success) toast.success(success)
      return res
    } catch (err) {
      toast.error(messagesApi.errorMessage(err, fallback))
      return null
    } finally {
      setBusy(false)
    }
  }

  const rename = async (e) => {
    e.preventDefault()
    if (!name.trim()) return toast.error("Give the group a name.")
    if (await act(() => messagesApi.renameGroup(conversation.id, name.trim()), "Couldn’t rename the group.")) setRenaming(false)
  }

  const uploadPhoto = async (file) => {
    if (!/\.(png|jpe?g|gif|webp)$/i.test(file.name)) return toast.error("Choose a PNG, JPEG, GIF or WebP image.")
    if (file.size > 5 * 1024 * 1024) return toast.error("Group photos can be up to 5 MB.")
    await act(() => messagesApi.uploadGroupPhoto(conversation.id, file), "Couldn’t change the photo.", "Group photo updated")
  }

  const blocked = conversation.blocked
  const other = conversation.other
  const presence = other ? state.presence[other.id] : null

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-col items-center gap-2 px-4 py-5 text-center">
        <div className="relative">
          <ConversationAvatar conversation={conversation} online={presence?.online} className="[&_[data-slot=avatar]]:size-20" />
          {admin && (
            <>
              <Button variant="secondary" size="icon" className="absolute -right-1 -bottom-1 size-7 rounded-full shadow" onClick={() => photoInput.current?.click()} aria-label="Change group photo" title="Change photo" disabled={busy}>
                <Camera />
              </Button>
              <input
                ref={photoInput}
                type="file"
                accept=".png,.jpg,.jpeg,.gif,.webp"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) uploadPhoto(file)
                  e.target.value = ""
                }}
              />
            </>
          )}
        </div>
        {renaming ? (
          <form onSubmit={rename} className="flex w-full items-center gap-1">
            <label htmlFor="group-rename" className="sr-only">Group name</label>
            <input id="group-rename" className={fieldClass} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoFocus />
            <Button type="submit" size="icon" className="size-8 shrink-0" aria-label="Save name" disabled={busy}><Check /></Button>
            <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Cancel" onClick={() => setRenaming(false)}><X /></Button>
          </form>
        ) : (
          <h2 className="flex items-center gap-1 text-base font-semibold">
            {conversation.name}
            {admin && (
              <Button variant="ghost" size="icon" className="size-7" onClick={() => setRenaming(true)} aria-label="Rename group" title="Rename">
                <Pencil />
              </Button>
            )}
          </h2>
        )}
        <p className="text-xs text-muted-foreground">
          {group ? (conversation.left ? "You’re no longer in this group" : `${conversation.memberCount} members`) : other?.active === false ? "No longer in the workspace" : presenceText(presence) || "Direct message"}
        </p>
        {admin && conversation.photoFileId && (
          <Button variant="ghost" size="sm" onClick={() => act(() => messagesApi.removeGroupPhoto(conversation.id), "Couldn’t remove the photo.")} disabled={busy}>
            Remove photo
          </Button>
        )}
      </div>

      <Section title="Your settings">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <BellOff className="size-4 text-muted-foreground" aria-hidden="true" />
            <label htmlFor="mute" className="flex-1 text-sm">Mute</label>
            <select
              id="mute"
              className={`${fieldClass} w-auto`}
              value={conversation.muted ? (new Date(conversation.mutedUntil).getFullYear() > 9000 ? "always" : "custom") : "off"}
              onChange={(e) => e.target.value !== "custom" && act(() => messagesApi.updateSettings(conversation.id, { mute: e.target.value }), "Couldn’t change the mute setting.")}
              disabled={busy}
            >
              {conversation.muted && new Date(conversation.mutedUntil).getFullYear() < 9000 && (
                <option value="custom">Until {new Date(conversation.mutedUntil).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</option>
              )}
              {MUTE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => act(() => messagesApi.updateSettings(conversation.id, { pinned: !conversation.pinned }), "Couldn’t change the pin.")}>
              {conversation.pinned ? <PinOff data-icon="inline-start" /> : <Pin data-icon="inline-start" />}
              {conversation.pinned ? "Unpin" : "Pin"}
            </Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => act(() => messagesApi.updateSettings(conversation.id, { archived: !conversation.archived }), "Couldn’t change the archive.", conversation.archived ? "Moved out of the archive" : "Archived")}>
              {conversation.archived ? <ArchiveRestore data-icon="inline-start" /> : <Archive data-icon="inline-start" />}
              {conversation.archived ? "Unarchive" : "Archive"}
            </Button>
          </div>
        </div>
      </Section>

      {group && (
        <Section title={`Members${detail ? ` · ${detail.members.length}` : ""}`}>
          {admin && (
            <Button variant="outline" size="sm" className="mb-2 w-full" onClick={() => setAdding(true)}>
              <UserPlus data-icon="inline-start" />
              Add people
            </Button>
          )}
          {!detail ? (
            <div className="space-y-2" aria-busy="true">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : (
            <ul className="space-y-1">
              {detail.members.map((m) => (
                <li key={m.id} className="flex items-center gap-2">
                  <ConversationAvatar name={m.name} online={!m.isMe && state.presence[m.id]?.online} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{m.isMe ? `${m.name} (you)` : m.name}</span>
                    {!m.active && <span className="block text-xs text-muted-foreground">Inactive</span>}
                  </span>
                  {m.role === "admin" && <Badge variant="secondary">Admin</Badge>}
                  {admin && !m.isMe && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="size-7" aria-label={`Options for ${m.name}`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {m.role === "admin" ? (
                          <DropdownMenuItem onSelect={() => act(() => messagesApi.setMemberRole(conversation.id, m.id, "member"), "Couldn’t change their role.")}>
                            <ShieldOff />Remove as admin
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onSelect={() => act(() => messagesApi.setMemberRole(conversation.id, m.id, "admin"), "Couldn’t change their role.")}>
                            <ShieldCheck />Make admin
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={async () => {
                            if (await confirm({ title: `Remove ${m.name}?`, description: "They’ll keep the messages they’ve already seen but won’t get new ones.", confirmLabel: "Remove" })) {
                              act(() => messagesApi.removeMember(conversation.id, m.id), "Couldn’t remove them.", `${m.name} removed`)
                            }
                          }}
                        >
                          <UserMinus />Remove from group
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      <Section>
        <div className="flex flex-col items-start gap-1">
          {!group && other && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={async () => {
                const blocking = blocked !== "blocked"
                if (blocking && !(await confirm({ title: `Block ${other.name}?`, description: "Neither of you will be able to message the other, and they won’t see when you’re online. They aren’t told.", confirmLabel: "Block" }))) return
                await onBlockChange(other.id, blocking)
              }}
            >
              <Ban data-icon="inline-start" />
              {blocked ? `Unblock ${other.name}` : `Block ${other.name}`}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={async () => {
              if (await confirm({ title: "Clear this chat?", description: "Messages so far will be removed for you only. Others still see them.", confirmLabel: "Clear chat" })) {
                act(() => messagesApi.clearConversation(conversation.id), "Couldn’t clear the chat.", "Chat cleared").then((res) => res && messaging.loadThread(conversation.id))
              }
            }}
          >
            <Eraser data-icon="inline-start" />
            Clear chat
          </Button>
          {group && !conversation.left && (
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={async () => {
                if (await confirm({ title: `Leave “${conversation.name}”?`, description: "You’ll keep the messages so far but won’t get new ones. An admin can add you back.", confirmLabel: "Leave group" })) {
                  act(() => messagesApi.leaveGroup(conversation.id), "Couldn’t leave the group.", "You left the group")
                }
              }}
            >
              <LogOut data-icon="inline-start" />
              Leave group
            </Button>
          )}
          {group && conversation.left && (
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={async () => {
                if (await confirm({ title: "Remove this chat from your list?", description: "Its messages will no longer be available to you.", confirmLabel: "Remove" })) {
                  const res = await act(() => messagesApi.removeFromList(conversation.id), "Couldn’t remove it.")
                  if (res) {
                    messaging.dispatch({ type: "conv:remove", id: conversation.id })
                    onLeft()
                  }
                }
              }}
            >
              <Trash2 data-icon="inline-start" />
              Remove from my list
            </Button>
          )}
        </div>
      </Section>

      <AddMembersDialog conversation={detail} open={adding} onClose={() => setAdding(false)} onDone={(d) => messaging.dispatch({ type: "details", detail: d })} />
      {confirmDialog}
    </div>
  )
}
