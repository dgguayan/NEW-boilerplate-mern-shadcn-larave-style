import { useState } from "react"

import { cn } from "@/lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { EMOJI_GROUPS, recentEmoji, rememberEmoji } from "./lib"

/** A grid of emoji by group, with the ones used recently first. Built in: no extra package. */
export function EmojiPicker({ trigger, onPick, align = "end", side = "top", label = "Choose an emoji" }) {
  const [open, setOpen] = useState(false)
  const [group, setGroup] = useState(0)
  const recent = open ? recentEmoji() : []
  const groups = recent.length ? [{ label: "Recent", emoji: recent }, ...EMOJI_GROUPS] : EMOJI_GROUPS
  const current = groups[Math.min(group, groups.length - 1)]

  const pick = (emoji) => {
    rememberEmoji(emoji)
    onPick(emoji)
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o) setGroup(0) }}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align={align} side={side} className="w-[min(20rem,calc(100vw-2rem))] p-2" aria-label={label}>
        <div role="tablist" aria-label="Emoji groups" className="mb-2 flex gap-1 overflow-x-auto pb-1">
          {groups.map((g, i) => (
            <button
              key={g.label}
              type="button"
              role="tab"
              aria-selected={g === current}
              onClick={() => setGroup(i)}
              className={cn("shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50", g === current && "bg-accent font-medium text-accent-foreground")}
            >
              {g.label}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={current.label} className="grid max-h-56 grid-cols-8 gap-0.5 overflow-y-auto">
          {current.emoji.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => pick(e)}
              className="flex aspect-square items-center justify-center rounded-md text-xl outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
              aria-label={e}
            >
              {e}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
