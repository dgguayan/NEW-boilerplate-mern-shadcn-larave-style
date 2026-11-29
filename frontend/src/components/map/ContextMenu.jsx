import { useEffect, useRef } from "react"
import { Copy, Flag, HelpCircle, MapPin, Navigation, Plus, Radar, Ruler } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { formatCoords } from "./lib/geo"
import { useMapWorkspace } from "./MapContext"

/** Right-click (or long-press) menu for a point on the map. */
export function ContextMenu() {
  const ws = useMapWorkspace()
  const { map, contextMenu: menu, setContextMenu, dropPin, directionsTo, directionsFrom, addToRoute, select, setFilters, setPanel, setSidebarOpen, flyTo, setAppliedBounds, canManage } = ws
  const ref = useRef(null)

  // Long-press on touch screens opens the same menu.
  useEffect(() => {
    if (!map) return
    let timer
    const start = (e) => {
      if (e.originalEvent.touches?.length !== 1) return
      timer = setTimeout(() => setContextMenu({ x: e.point.x, y: e.point.y, lng: e.lngLat.lng, lat: e.lngLat.lat }), 600)
    }
    const cancel = () => clearTimeout(timer)
    map.on("touchstart", start)
    map.on("touchend", cancel)
    map.on("touchmove", cancel)
    map.on("movestart", cancel)
    // Keyboard: the menu key or Shift+F10 on the focused map opens it at the map center.
    const canvas = map.getCanvas()
    const onKey = (e) => {
      if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return
      e.preventDefault()
      const c = map.getCenter()
      const p = map.project(c)
      setContextMenu({ x: p.x, y: p.y, lng: c.lng, lat: c.lat })
    }
    canvas.addEventListener("keydown", onKey)
    return () => {
      canvas.removeEventListener("keydown", onKey)
      map.off("touchstart", start)
      map.off("touchend", cancel)
      map.off("touchmove", cancel)
      map.off("movestart", cancel)
    }
  }, [map, setContextMenu])

  useEffect(() => {
    if (!menu) return
    const returnTo = document.activeElement
    ref.current?.querySelector("button")?.focus()
    const onKey = (e) => {
      if (e.key === "Escape") return setContextMenu(null)
      const buttons = [...(ref.current?.querySelectorAll("button") || [])]
      const at = buttons.indexOf(document.activeElement)
      const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[e.key]
      if (next === undefined || !buttons.length) return
      e.preventDefault()
      buttons[(next + buttons.length) % buttons.length].focus()
    }
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("keydown", onKey)
      // Back to where the person was (the map, usually), unless focus already moved on.
      if (returnTo?.isConnected && (!document.activeElement || document.activeElement === document.body || ref.current?.contains(document.activeElement))) returnTo.focus?.()
    }
  }, [menu, setContextMenu])

  if (!menu) return null
  const here = { lng: menu.lng, lat: menu.lat, name: formatCoords(menu.lng, menu.lat) }
  const run = (fn) => () => {
    setContextMenu(null)
    fn()
  }

  const items = [
    {
      icon: HelpCircle,
      label: "What's here?",
      action: async () => {
        try {
          const res = await mapApi.reverse(here.lat, here.lng)
          const place = res.data.data.place
          select({ type: "result", id: `here-${Date.now()}`, lng: here.lng, lat: here.lat, name: place?.name || "Unnamed point", address: place?.address || "" })
        } catch (err) {
          toast.error(mapApi.errorMessage(err, "Couldn't look up this point."))
        }
      },
    },
    { icon: MapPin, label: "Drop a pin", action: () => dropPin(here.lng, here.lat) },
    { icon: Flag, label: "Directions from here", action: () => directionsFrom(here) },
    { icon: Navigation, label: "Directions to here", action: () => directionsTo(here) },
    { icon: Plus, label: "Add as a route stop", action: () => addToRoute(here) },
    {
      icon: Radar,
      label: "Places within 1 km",
      action: () => {
        flyTo(here, 14)
        setAppliedBounds(null)
        setFilters((f) => ({ ...f, maxKm: 1, sort: "distance" }))
        ws.setOrigin(here)
        setPanel("explore")
        setSidebarOpen(true)
      },
    },
    {
      icon: Ruler,
      label: "Measure from here",
      action: () => {
        ws.startMeasureFrom(here)
        setPanel("draw")
        setSidebarOpen(true)
      },
    },
    {
      icon: Copy,
      label: `Copy ${formatCoords(here.lng, here.lat)}`,
      action: async () => {
        try {
          await navigator.clipboard.writeText(formatCoords(here.lng, here.lat, 6))
          toast.success("Coordinates copied")
        } catch {
          toast.error("Couldn't copy.")
        }
      },
    },
    ...(canManage ? [{ icon: Plus, label: "Add to workspace…", action: () => ws.openAddLocation(here) }] : []),
  ]

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={`Actions for ${here.name}`}
      className="absolute z-[4] w-56 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-lg"
      style={{ left: Math.max(4, Math.min(menu.x, (map?.getContainer().clientWidth || 400) - 232)), top: Math.max(4, Math.min(menu.y, (map?.getContainer().clientHeight || 400) - 330)) }}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={run(item.action)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:bg-accent"
        >
          <item.icon className="size-4 text-muted-foreground" aria-hidden="true" />
          {item.label}
        </button>
      ))}
    </div>
  )
}
