import { useState } from "react"
import { Bookmark, Check, LoaderCircle, Plus } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { fieldClass } from "@/components/admin/shared"
import { useMapWorkspace } from "./MapContext"

/** "Save": add a place to one of your collections, or start a new one with it. */
export function SaveMenu({ place, size = "sm", variant = "outline" }) {
  const { collections, loadItems } = useMapWorkspace()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(null)
  const mine = collections.filter((c) => c.isMine)
  const body = { locationId: place.type === "location" ? place.id : null, name: place.name, lng: place.lng, lat: place.lat }
  const savedIn = new Set(mine.filter((c) => c.places?.some((p) => (body.locationId ? p.locationId === body.locationId : p.lng === body.lng && p.lat === body.lat))).map((c) => c.id))

  const saveTo = async (collection) => {
    setBusy(collection.id)
    try {
      await mapApi.addPlace(collection.id, body)
      toast.success(`Saved to “${collection.name}”`)
      await loadItems("collections")
      setOpen(false)
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "Couldn't save the place."))
    } finally {
      setBusy(null)
    }
  }

  const createWith = async (e) => {
    e.preventDefault()
    if (!name.trim()) return
    setBusy("new")
    try {
      await mapApi.createItem("collections", { name: name.trim(), places: [{ locationId: body.locationId, name: body.name, point: { lng: body.lng, lat: body.lat } }] })
      toast.success(`Saved to new collection “${name.trim()}” (private)`)
      setName("")
      await loadItems("collections")
      setOpen(false)
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "Couldn't create the collection."))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant={variant} size={size}>
          <Bookmark data-icon="inline-start" />
          {savedIn.size ? "Saved" : "Save"}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1">
        <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Save to a collection</p>
        {mine.length === 0 && <p className="px-2 py-1 text-sm text-muted-foreground">You have no collections yet.</p>}
        {mine.map((c) => (
          <button
            key={c.id}
            type="button"
            disabled={Boolean(busy) || savedIn.has(c.id)}
            onClick={() => saveTo(c)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:opacity-60"
          >
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: c.color }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{c.name}</span>
            {busy === c.id ? <LoaderCircle className="size-4 animate-spin" /> : savedIn.has(c.id) && <Check className="size-4" aria-label="Already saved" />}
          </button>
        ))}
        <form onSubmit={createWith} className="mt-1 flex gap-1 border-t p-1 pt-2">
          <label htmlFor="new-collection" className="sr-only">
            New collection name
          </label>
          <input id="new-collection" className={fieldClass} placeholder="New collection…" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" size="icon-sm" variant="outline" disabled={!name.trim() || Boolean(busy)} aria-label="Create collection and save">
            {busy === "new" ? <LoaderCircle className="animate-spin" /> : <Plus />}
          </Button>
        </form>
        <p className="px-2 pt-1 pb-1.5 text-[0.7rem] text-muted-foreground">Collections are private until you share them.</p>
      </PopoverContent>
    </Popover>
  )
}
