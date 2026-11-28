import { useState } from "react"
import { Bike, Car, ChevronDown, ChevronRight, Copy, Download, Eye, EyeOff, Footprints, Globe2, Lock, Navigation, Pencil, Plus, Route as RouteIcon, Scan, Trash2, X } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { fieldClass } from "@/components/admin/shared"
import { EXPORTERS, downloadText } from "../lib/formats"
import { formatDistance, formatDuration } from "../lib/geo"
import { useMapWorkspace } from "../MapContext"
import { useConfirm } from "../ConfirmDialog"

const MODE_ICON = { car: Car, bike: Bike, foot: Footprints }
const COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]
const fileName = (name, ext) => `${name.replace(/[^\w.-]+/g, "-").slice(0, 60) || "export"}.${ext}`

function ExportMenu({ name, items, formats = ["geojson", "csv", "kml", "gpx"] }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Export ${name}`} title="Export">
          <Download />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-48 p-1">
        {formats.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => downloadText(fileName(name, EXPORTERS[f].ext), EXPORTERS[f].build(items(), name), EXPORTERS[f].type)}
            className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
          >
            {EXPORTERS[f].label}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}

function Visibility({ item }) {
  return item.visibility === "workspace" ? (
    <Badge variant="secondary" className="gap-1">
      <Globe2 className="size-3" aria-hidden="true" />
      Shared
    </Badge>
  ) : (
    <Badge variant="outline" className="gap-1">
      <Lock className="size-3" aria-hidden="true" />
      Private
    </Badge>
  )
}

/** Collections of saved places, and saved routes — yours, and those shared with the workspace. */
export function SavedPanel() {
  const ws = useMapWorkspace()
  const { collections, routes, loadItems, flyTo, fitTo, select, locations, directionsTo, setDirections, setPanel, visibleCollections, setVisibleCollections, units } = ws
  const [open, setOpen] = useState(() => new Set())
  const [newName, setNewName] = useState("")
  const [editing, setEditing] = useState(null) // collection id being renamed
  const [confirm, confirmDialog] = useConfirm()

  const act = async (fn, ok, kind = "collections") => {
    try {
      await fn()
      if (ok) toast.success(ok)
      await loadItems(kind)
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "That didn't work."))
    }
  }
  const toggleOpen = (id) => setOpen((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])))
  const shown = (id) => !visibleCollections || visibleCollections.has(id)
  const toggleShown = (id) =>
    setVisibleCollections((v) => {
      const all = new Set(v || collections.map((c) => c.id))
      if (all.has(id)) all.delete(id)
      else all.add(id)
      return all
    })

  const create = (e) => {
    e.preventDefault()
    if (!newName.trim()) return
    act(() => mapApi.createItem("collections", { name: newName.trim() }), "Collection created (private)").then(() => setNewName(""))
  }

  const openRoute = (r) => {
    setDirections((d) => ({
      ...d,
      mode: r.route.mode,
      roundTrip: Boolean(r.route.roundTrip),
      optimize: false,
      stops: r.route.stops.map((s) => ({ lng: s.point.lng, lat: s.point.lat, name: s.name, locationId: s.locationId })),
      result: null,
      savedId: r.isMine ? r.id : null,
    }))
    setPanel("directions")
  }

  const placeItems = (c) => () => c.places.map((p) => ({ name: p.name, note: p.note, geometry: { type: "Point", coordinates: [p.lng, p.lat] } }))
  const routeItems = (r) => () => [
    ...r.route.stops.map((s, i) => ({ name: `${String.fromCharCode(65 + i)}: ${s.name || "Stop"}`, geometry: { type: "Point", coordinates: [s.point.lng, s.point.lat] } })),
    { name: `${r.name} (stops joined in order)`, geometry: { type: "LineString", coordinates: r.route.stops.map((s) => [s.point.lng, s.point.lat]) } },
  ]

  return (
    <div className="space-y-5 p-3">
      <section aria-labelledby="saved-collections" className="space-y-2">
        <h3 id="saved-collections" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Collections
        </h3>
        <form onSubmit={create} className="flex gap-2">
          <label htmlFor="collection-new" className="sr-only">
            New collection name
          </label>
          <input id="collection-new" className={fieldClass} placeholder="New collection" maxLength={120} value={newName} onChange={(e) => setNewName(e.target.value)} />
          <Button type="submit" size="sm" disabled={!newName.trim()}>
            <Plus data-icon="inline-start" />
            Create
          </Button>
        </form>
        {collections.length === 0 && <p className="text-sm text-muted-foreground">No collections yet. Use “Save” on any place to start one.</p>}
        <ul className="space-y-2">
          {collections.map((c) => (
            <li key={c.id} className="rounded-lg border">
              <div className="flex items-start gap-1 p-2">
                <button type="button" className="flex min-w-0 flex-1 items-start gap-2 text-left" aria-expanded={open.has(c.id)} onClick={() => toggleOpen(c.id)}>
                  {open.has(c.id) ? <ChevronDown className="mt-0.5 size-4 shrink-0" /> : <ChevronRight className="mt-0.5 size-4 shrink-0" />}
                  <span className="mt-1 size-2.5 shrink-0 rounded-full" style={{ background: c.color }} aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{c.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {c.places.length} place{c.places.length === 1 ? "" : "s"}
                      {!c.isMine && ` · by ${c.owner?.name || "someone"}`}
                    </span>
                  </span>
                </button>
                <Visibility item={c} />
              </div>
              <div className="flex flex-wrap gap-0.5 border-t px-1 py-0.5">
                <Button variant="ghost" size="icon-sm" aria-label={shown(c.id) ? "Hide on map" : "Show on map"} title={shown(c.id) ? "Hide on map" : "Show on map"} onClick={() => toggleShown(c.id)}>
                  {shown(c.id) ? <Eye /> : <EyeOff />}
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label="Show all on map" title="Show all on map" disabled={!c.places.length} onClick={() => fitTo(c.places)}>
                  <Scan />
                </Button>
                <ExportMenu name={c.name} items={placeItems(c)} />
                {c.isMine ? (
                  <>
                    <Button variant="ghost" size="icon-sm" aria-label="Rename and colour" title="Rename and colour" onClick={() => setEditing(editing === c.id ? null : c.id)}>
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={c.visibility === "workspace" ? "Make private" : "Share with workspace"}
                      title={c.visibility === "workspace" ? "Make private" : "Share with workspace (read-only for others)"}
                      onClick={() => act(() => mapApi.updateItem("collections", c.id, { visibility: c.visibility === "workspace" ? "private" : "workspace" }), c.visibility === "workspace" ? "Now private" : "Shared with the workspace")}
                    >
                      {c.visibility === "workspace" ? <Lock /> : <Globe2 />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-destructive"
                      aria-label="Delete collection"
                      title="Delete"
                      onClick={async () => (await confirm({ title: `Delete “${c.name}”?`, description: `Its ${c.places.length} saved place${c.places.length === 1 ? "" : "s"} and notes go with it. Workspace locations stay on the map.` })) && act(() => mapApi.deleteItem("collections", c.id), "Collection deleted")}
                    >
                      <Trash2 />
                    </Button>
                  </>
                ) : (
                  <Button variant="ghost" size="sm" onClick={() => act(() => mapApi.copyItem("collections", c.id), "Copied to your collections (private)")}>
                    <Copy data-icon="inline-start" />
                    Save a copy
                  </Button>
                )}
              </div>
              {editing === c.id && <CollectionEditor collection={c} onDone={() => setEditing(null)} act={act} />}
              {open.has(c.id) && (
                <ul className="divide-y border-t">
                  {c.places.length === 0 && <li className="p-2 text-sm text-muted-foreground">Empty. Use “Save” on a place to add it.</li>}
                  {c.places.map((p) => (
                    <SavedPlace
                      key={p.id}
                      place={p}
                      canEdit={c.isMine}
                      onOpen={() => {
                        const loc = p.locationId && locations?.find((l) => l.id === p.locationId)
                        if (loc) select({ type: "location", ...loc }, { fly: true })
                        else {
                          select({ type: "result", id: `saved-${p.id}`, name: p.name, lng: p.lng, lat: p.lat, address: "" })
                          flyTo(p, 16)
                        }
                      }}
                      onDirections={() => directionsTo({ ...p, type: "saved" })}
                      onNote={(note) => act(() => mapApi.updatePlace(c.id, p.id, note), "Note saved")}
                      onRemove={() => act(() => mapApi.removePlace(c.id, p.id), "Removed from the collection")}
                    />
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="saved-routes" className="space-y-2">
        <h3 id="saved-routes" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Routes
        </h3>
        {routes.length === 0 && <p className="text-sm text-muted-foreground">No saved routes. Plan one in Directions and save it.</p>}
        <ul className="divide-y rounded-lg border">
          {routes.map((r) => {
            const Icon = MODE_ICON[r.route.mode] || RouteIcon
            return (
              <li key={r.id} className="space-y-1 p-2">
                <div className="flex items-start gap-2">
                  <Icon className="mt-0.5 size-4 shrink-0" style={{ color: r.color }} aria-hidden="true" />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => openRoute(r)}>
                    <span className="block truncate text-sm font-medium">{r.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {r.route.stops.length} stops{r.route.roundTrip ? " · round trip" : ""}
                      {r.route.distance ? ` · ${formatDistance(r.route.distance, units)} · ${formatDuration(r.route.duration)}` : ""}
                      {!r.isMine && ` · by ${r.owner?.name || "someone"}`}
                    </span>
                    {r.description && <span className="block truncate text-xs text-muted-foreground">{r.description}</span>}
                  </button>
                  <Visibility item={r} />
                </div>
                <div className="flex flex-wrap gap-0.5">
                  <Button variant="ghost" size="sm" onClick={() => openRoute(r)}>
                    <Navigation data-icon="inline-start" />
                    Open
                  </Button>
                  <ExportMenu name={r.name} items={routeItems(r)} formats={["gpx", "geojson", "kml"]} />
                  {r.isMine ? (
                    <>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={r.visibility === "workspace" ? "Make private" : "Share with workspace"}
                        title={r.visibility === "workspace" ? "Make private" : "Share with workspace"}
                        onClick={() => act(() => mapApi.updateItem("routes", r.id, { visibility: r.visibility === "workspace" ? "private" : "workspace" }), r.visibility === "workspace" ? "Now private" : "Shared with the workspace", "routes")}
                      >
                        {r.visibility === "workspace" ? <Lock /> : <Globe2 />}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-destructive"
                        aria-label="Delete route"
                        title="Delete"
                        onClick={async () => (await confirm({ title: `Delete “${r.name}”?` })) && act(() => mapApi.deleteItem("routes", r.id), "Route deleted", "routes")}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  ) : (
                    <Button variant="ghost" size="sm" onClick={() => act(() => mapApi.copyItem("routes", r.id), "Copied to your routes (private)", "routes")}>
                      <Copy data-icon="inline-start" />
                      Save a copy
                    </Button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      </section>
      <p className="text-xs text-muted-foreground">Drawings are in Draw & measure. Everything you save is private until you share it; shared items are read-only for others.</p>
      {confirmDialog}
    </div>
  )
}

function SavedPlace({ place, canEdit, onOpen, onDirections, onNote, onRemove }) {
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState(place.note)
  return (
    <li className="space-y-1 px-2 py-1.5">
      <div className="flex items-start gap-1">
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
          <span className="block truncate text-sm">{place.name}</span>
          {place.note && !editing && <span className="block text-xs text-muted-foreground">“{place.note}”</span>}
        </button>
        <Button variant="ghost" size="icon-sm" aria-label={`Directions to ${place.name}`} title="Directions" onClick={onDirections}>
          <Navigation />
        </Button>
        {canEdit && (
          <>
            <Button variant="ghost" size="icon-sm" aria-label={`Note for ${place.name}`} title="Note" onClick={() => setEditing((v) => !v)}>
              <Pencil />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={`Remove ${place.name}`} title="Remove" onClick={onRemove}>
              <X />
            </Button>
          </>
        )}
      </div>
      {editing && (
        <form
          className="flex gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            onNote(note.trim())
            setEditing(false)
          }}
        >
          <label htmlFor={`note-${place.id}`} className="sr-only">
            Note
          </label>
          <input id={`note-${place.id}`} className={fieldClass} maxLength={1000} placeholder="Add a personal note" value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
          <Button type="submit" size="sm">
            Save
          </Button>
        </form>
      )}
    </li>
  )
}

function CollectionEditor({ collection, onDone, act }) {
  const [name, setName] = useState(collection.name)
  const [description, setDescription] = useState(collection.description)
  const [color, setColor] = useState(collection.color)
  return (
    <form
      className="space-y-2 border-t p-2"
      onSubmit={(e) => {
        e.preventDefault()
        act(() => mapApi.updateItem("collections", collection.id, { name: name.trim() || collection.name, description: description.trim(), color }), "Collection updated").then(onDone)
      }}
    >
      <label htmlFor={`c-name-${collection.id}`} className="block text-xs text-muted-foreground">
        Name
      </label>
      <input id={`c-name-${collection.id}`} className={fieldClass} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      <label htmlFor={`c-desc-${collection.id}`} className="block text-xs text-muted-foreground">
        Description
      </label>
      <input id={`c-desc-${collection.id}`} className={fieldClass} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
      <div role="radiogroup" aria-label="Colour" className="flex gap-1.5">
        {COLORS.map((c, i) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={color === c}
            aria-label={`Colour ${i + 1}`}
            onClick={() => setColor(c)}
            className={cn("size-6 rounded-full border-2 border-background", color === c && "ring-2 ring-foreground")}
            style={{ background: c }}
          />
        ))}
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm">
          Save
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
