import { useEffect, useRef, useState } from "react"
import { Box, Check, Expand, Globe, Home, LocateFixed, Map as MapIcon, Minus, Navigation, Plus, Radio, RefreshCw, Scan, Shrink } from "lucide-react"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { BASEMAPS, basemapById } from "./lib/basemaps"
import { useMapWorkspace } from "./MapContext"

const HOME = { lng: -73.98, lat: 40.735, zoom: 11 }

function ControlButton({ label, pressed, onClick, children, className }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex size-9 items-center justify-center bg-background text-foreground outline-none hover:bg-accent focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50",
        pressed && "bg-primary text-primary-foreground hover:bg-primary/90",
        className
      )}
    >
      {children}
    </button>
  )
}

const Group = ({ children, label }) => (
  <div role="group" aria-label={label} className="flex flex-col divide-y overflow-hidden rounded-lg border shadow-sm">
    {children}
  </div>
)

/** Zoom, compass, location, 3D/globe, fit, reset, fullscreen and the base-map picker. */
export function MapControls() {
  const ws = useMapWorkspace()
  const { map, center, basemap, setBasemap, globe, setGlobe, filtered, results, pins, fitTo, locate, me, setMe, viewMoved, appliedBounds, searchThisArea, setAppliedBounds } = ws
  const [fullscreen, setFullscreen] = useState(false)
  const [following, setFollowing] = useState(false)
  const watchRef = useRef(null)

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener("fullscreenchange", onChange)
    return () => document.removeEventListener("fullscreenchange", onChange)
  }, [])

  // Opt-in live location: the map follows the device until switched off.
  useEffect(() => {
    if (!following) return
    if (!("geolocation" in navigator)) {
      toast.error("This browser can't share its location.")
      setFollowing(false)
      return
    }
    watchRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const here = { lng: pos.coords.longitude, lat: pos.coords.latitude, accuracy: pos.coords.accuracy, at: new Date(pos.timestamp), live: true }
        setMe(here)
        map?.easeTo({ center: [here.lng, here.lat], duration: 500 })
      },
      (err) => {
        toast.error(err.code === err.PERMISSION_DENIED ? "Location permission was denied, so the map can't follow you." : "Your location couldn't be found.")
        setFollowing(false)
      },
      { enableHighAccuracy: true, maximumAge: 5000 }
    )
    return () => {
      if (watchRef.current != null) navigator.geolocation.clearWatch(watchRef.current)
      setMe((m) => (m ? { ...m, live: false } : m))
    }
  }, [following, map, setMe])

  const bearing = center.bearing || 0
  const pitched = (center.pitch || 0) > 5

  const toggleFullscreen = () => {
    const el = document.querySelector(".map-page")
    if (!document.fullscreenElement) el?.requestFullscreen?.().catch(() => toast.error("Fullscreen isn't available here."))
    else document.exitFullscreen?.()
  }

  const fitResults = () => {
    const points = [...filtered, ...results, ...pins]
    if (!points.length) return toast.info("Nothing to fit: no results are showing.")
    fitTo(points)
  }

  const current = basemapById(basemap)

  return (
    <>
      {viewMoved && (appliedBounds || results.length > 0) && (
        <div className="absolute top-3 left-1/2 z-[2] flex -translate-x-1/2 gap-2">
          <button
            type="button"
            onClick={searchThisArea}
            className="flex items-center gap-1.5 rounded-full border bg-background px-3 py-1.5 text-sm font-medium shadow-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            Search this area
          </button>
          {appliedBounds && (
            <button type="button" onClick={() => setAppliedBounds(null)} className="rounded-full border bg-background px-3 py-1.5 text-sm shadow-md hover:bg-accent">
              Everywhere
            </button>
          )}
        </div>
      )}

      <div className="absolute top-3 right-3 z-[2] flex flex-col items-end gap-2 max-md:top-16">
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="flex items-center gap-1.5 rounded-lg border bg-background px-2.5 py-1.5 text-sm font-medium shadow-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50"
              aria-label={`Base map: ${current.label}. Change base map`}
            >
              <MapIcon className="size-4" aria-hidden="true" />
              {current.label}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 p-1">
            <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Base map</p>
            {BASEMAPS.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setBasemap(b.id)}
                aria-pressed={b.id === basemap}
                className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
              >
                <Check className={cn("mt-0.5 size-4 shrink-0", b.id !== basemap && "invisible")} aria-hidden="true" />
                <span>
                  <span className="block font-medium">{b.label}</span>
                  <span className="block text-xs text-muted-foreground">{b.note}</span>
                </span>
              </button>
            ))}
            <p className="border-t px-2 pt-2 pb-1 text-xs text-muted-foreground">More options (3D, terrain, overlays) are in Layers.</p>
          </PopoverContent>
        </Popover>

        <Group label="Zoom">
          <ControlButton label="Zoom in" onClick={() => map?.zoomIn()}>
            <Plus className="size-4" />
          </ControlButton>
          <ControlButton label="Zoom out" onClick={() => map?.zoomOut()}>
            <Minus className="size-4" />
          </ControlButton>
          <ControlButton label={`Facing ${Math.round(((bearing % 360) + 360) % 360)}°. Reset to north and flat`} onClick={() => map?.easeTo({ bearing: 0, pitch: 0 })}>
            <Navigation className="size-4" style={{ transform: `rotate(${-bearing}deg)` }} aria-hidden="true" />
          </ControlButton>
        </Group>

        <Group label="View">
          <ControlButton label="Show my location" onClick={() => locate().catch(() => {})}>
            <LocateFixed className={cn("size-4", me && "text-primary")} />
          </ControlButton>
          <ControlButton label={following ? "Stop following my location" : "Follow my location (live)"} pressed={following} onClick={() => setFollowing((f) => !f)}>
            <Radio className="size-4" />
          </ControlButton>
          <ControlButton label={pitched ? "Flat view" : "Tilt for 3D"} pressed={pitched} onClick={() => map?.easeTo({ pitch: pitched ? 0 : 60, duration: 600 })}>
            <Box className="size-4" />
          </ControlButton>
          <ControlButton label={globe ? "Flat map" : "Globe view"} pressed={globe} onClick={() => setGlobe((g) => !g)}>
            <Globe className="size-4" />
          </ControlButton>
        </Group>

        <Group label="Frame">
          <ControlButton label="Fit to results" onClick={fitResults}>
            <Scan className="size-4" />
          </ControlButton>
          <ControlButton label="Reset view to New York" onClick={() => map?.easeTo({ center: [HOME.lng, HOME.lat], zoom: HOME.zoom, bearing: 0, pitch: 0, duration: 800 })}>
            <Home className="size-4" />
          </ControlButton>
          <ControlButton label={fullscreen ? "Exit fullscreen" : "Fullscreen"} pressed={fullscreen} onClick={toggleFullscreen}>
            {fullscreen ? <Shrink className="size-4" /> : <Expand className="size-4" />}
          </ControlButton>
        </Group>
      </div>

      {me?.live && (
        <p className="absolute top-3 left-3 z-[2] flex items-center gap-1.5 rounded-full bg-background px-2.5 py-1 text-xs font-medium shadow-md" role="status">
          <span className="size-2 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" aria-hidden="true" />
          Live: following your device · ±{Math.round(me.accuracy)} m
        </p>
      )}
    </>
  )
}
