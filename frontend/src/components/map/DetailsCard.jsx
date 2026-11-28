import { useState } from "react"
import { ChevronDown, ChevronUp, CloudSun, Copy, ExternalLink, Info, Link2, Navigation, Pencil, Plus, Route as RouteIcon, Trash2, X } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { categoryColor, categoryOf } from "./lib/categories"
import { formatArea, formatCoords, formatDistance, distanceBetween, measureGeometry, placesInside } from "./lib/geo"
import { writeMapUrl } from "./lib/url-state"
import { useMapWorkspace } from "./MapContext"
import { SaveMenu } from "./SaveMenu"
import { WeatherReadout } from "./Weather"

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`${what} copied`)
  } catch {
    toast.error("Couldn't copy. Select the text and copy it yourself.")
  }
}

/** The selected place, search result, dropped pin or drawn area, with what can be done with it. */
export function DetailsCard() {
  const ws = useMapWorkspace()
  const { selected, setSelected, units, reference, dark, directionsTo, addToRoute, locations, loadLocations, setPins, setPanel, setSidebarOpen, center, canManage } = ws
  const [expanded, setExpanded] = useState(false)
  const [weather, setWeather] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const setEditing = ws.setEditLocation

  if (!selected) return null

  const close = () => {
    setSelected(null)
    setExpanded(false)
    setWeather(false)
  }

  if (selected.type === "drawing") {
    const d = selected
    const m = measureGeometry(d.drawing.geometry)
    const inside = d.drawing.geometry.type === "Polygon" && locations ? placesInside(locations, d.drawing.geometry) : null
    return (
      <Card onClose={close} title={d.name} kicker={`${d.drawing.shape} · ${d.isMine ? "yours" : `shared by ${d.owner?.name || "someone"}`}`} color={d.color}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
          {m.length != null && (<><dt className="text-muted-foreground">Length</dt><dd>{formatDistance(m.length, units)}</dd></>)}
          {m.area != null && (<><dt className="text-muted-foreground">Area</dt><dd>{formatArea(m.area, units)}</dd></>)}
          {m.perimeter != null && (<><dt className="text-muted-foreground">Perimeter</dt><dd>{formatDistance(m.perimeter, units)}</dd></>)}
          {d.drawing.radius != null && (<><dt className="text-muted-foreground">Radius</dt><dd>{formatDistance(d.drawing.radius, units)}</dd></>)}
          {inside && (<><dt className="text-muted-foreground">Inside</dt><dd>{inside.length} workspace location{inside.length === 1 ? "" : "s"}</dd></>)}
        </dl>
        {d.description && <p className="text-sm text-muted-foreground">{d.description}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => { setPanel("draw"); setSidebarOpen(true) }}>
            <Pencil data-icon="inline-start" />
            Open in Draw
          </Button>
          {inside && inside.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => { ws.setFilters((f) => ({ ...f, area: `drawing:${d.id}` })); setPanel("explore"); setSidebarOpen(true) }}>
              List places inside
            </Button>
          )}
        </div>
      </Card>
    )
  }

  const p = selected
  const isLocation = p.type === "location"
  const cat = isLocation ? categoryOf(p.category) : null
  const distance = distanceBetween(reference, p)
  const shareLink = () => {
    const params = writeMapUrl({ view: { lat: p.lat, lng: p.lng, zoom: Math.max(center.zoom || 15, 15) }, place: isLocation ? p.id : undefined, style: ws.basemap })
    copy(`${window.location.origin}/map?${params}`, "Link")
  }
  const external = `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}#map=17/${p.lat}/${p.lng}`

  const remove = async () => {
    setConfirmDelete(false)
    try {
      await mapApi.deleteLocation(p.id)
      toast.success("Location deleted")
      close()
      loadLocations()
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "Couldn't delete the location."))
    }
  }

  return (
    <>
      <Card
        onClose={close}
        title={p.name}
        image={isLocation ? p.imageUrl : null}
        kicker={
          isLocation ? (
            <span className="inline-flex items-center gap-1">
              <cat.icon className="size-3.5" style={{ color: categoryColor(p.category, dark) }} aria-hidden="true" />
              {cat.label}
            </span>
          ) : p.type === "pin" ? (
            "Dropped pin"
          ) : (
            "Map result · OpenStreetMap"
          )
        }
      >
        <div className="flex flex-wrap gap-1.5">
          {p.fictional && <Badge variant="secondary">Fictional demo place</Badge>}
          {isLocation && p.source === "demo" && !p.fictional && <Badge variant="outline">Sample data</Badge>}
        </div>
        {p.address && <p className="text-sm">{p.address}</p>}
        <p className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span>{formatCoords(p.lng, p.lat)}</span>
          <span aria-hidden="true">·</span>
          <span>
            {formatDistance(distance, units)} from {reference.label}
          </span>
        </p>
        {isLocation && p.description && <p className={expanded ? "text-sm" : "line-clamp-2 text-sm"}>{p.description}</p>}
        {!isLocation && !p.address && <p className="text-sm text-muted-foreground">No address found for this point.</p>}

        {expanded && isLocation && (
          <div className="space-y-2 text-sm">
            {p.details?.length > 0 && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                {p.details.map((d) => (
                  <div key={d.label} className="contents">
                    <dt className="text-muted-foreground">{d.label}</dt>
                    <dd>{d.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {p.tags?.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {p.tags.map((t) => (
                  <Badge key={t} variant="outline">
                    #{t}
                  </Badge>
                ))}
              </div>
            )}
            {p.website && (
              <a href={p.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline">
                <ExternalLink className="size-3.5" aria-hidden="true" />
                Website
              </a>
            )}
            {!p.description && !p.details?.length && !p.tags?.length && !p.website && <p className="text-muted-foreground">No more information has been added for this place.</p>}
          </div>
        )}

        {weather && <WeatherReadout lng={p.lng} lat={p.lat} />}

        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" onClick={() => directionsTo(p)}>
            <Navigation data-icon="inline-start" />
            Directions
          </Button>
          <SaveMenu place={p} />
          <Button size="sm" variant="outline" onClick={() => addToRoute(p)}>
            <RouteIcon data-icon="inline-start" />
            Add to route
          </Button>
          {isLocation && (
            <Button size="sm" variant="outline" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
              {expanded ? <ChevronUp data-icon="inline-start" /> : <Info data-icon="inline-start" />}
              {expanded ? "Less" : "View details"}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="ghost" onClick={shareLink}>
            <Link2 data-icon="inline-start" />
            Share
          </Button>
          <Button size="sm" variant="ghost" onClick={() => copy(formatCoords(p.lng, p.lat, 6), "Coordinates")}>
            <Copy data-icon="inline-start" />
            Copy coordinates
          </Button>
          <Button size="sm" variant="ghost" aria-pressed={weather} onClick={() => setWeather((v) => !v)}>
            <CloudSun data-icon="inline-start" />
            Weather
          </Button>
          <Button size="sm" variant="ghost" asChild>
            <a href={external} target="_blank" rel="noopener noreferrer">
              <ExternalLink data-icon="inline-start" />
              OpenStreetMap
            </a>
          </Button>
          {isLocation && p.canEdit && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setEditing({ location: p })}>
                <Pencil data-icon="inline-start" />
                Edit
              </Button>
              <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirmDelete(true)}>
                <Trash2 data-icon="inline-start" />
                Delete
              </Button>
            </>
          )}
          {!isLocation && canManage && (
            <Button size="sm" variant="ghost" onClick={() => setEditing({ prefill: p })}>
              <Plus data-icon="inline-start" />
              Add to workspace
            </Button>
          )}
          {p.type === "pin" && (
            <Button size="sm" variant="ghost" onClick={() => { setPins((list) => list.filter((x) => x.id !== p.id)); close() }}>
              <X data-icon="inline-start" />
              Remove pin
            </Button>
          )}
        </div>
      </Card>
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete “{p.name}”?</DialogTitle>
            <DialogDescription>It leaves the workspace map for everyone. Places people saved to their collections keep their own pin.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button variant="destructive" autoFocus onClick={remove}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function Card({ title, kicker, image, color, onClose, children }) {
  const [collapsed, setCollapsed] = useState(false)
  return (
    <section
      aria-label={`Details: ${title}`}
      className="absolute bottom-8 left-3 z-[3] flex max-h-[calc(100%-5rem)] w-[min(24rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-xl border bg-background shadow-xl max-md:bottom-16"
    >
      {image && !collapsed && <img src={image} alt="" className="aspect-[2.4/1] w-full shrink-0 object-cover" />}
      {color && !image && <div className="h-1.5 w-full shrink-0" style={{ background: color }} aria-hidden="true" />}
      <div className="flex items-start gap-2 p-3 pb-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground capitalize">{kicker}</p>
          <h3 className="text-base leading-snug font-semibold break-words">{title}</h3>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label={collapsed ? "Expand details" : "Collapse details"} onClick={() => setCollapsed((v) => !v)}>
          {collapsed ? <ChevronUp /> : <ChevronDown />}
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Close details" onClick={onClose}>
          <X />
        </Button>
      </div>
      {!collapsed && <div className="min-h-0 space-y-2.5 overflow-y-auto px-3 pb-3">{children}</div>}
    </section>
  )
}
