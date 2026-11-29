import { useEffect, useRef, useState } from "react"
import { Bike, Car, Crosshair, Footprints, LoaderCircle, LocateFixed, MapPin, Save, Timer, X } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { fieldClass } from "@/components/admin/shared"
import { formatCoords, largestPolygon, placesInside } from "./lib/geo"
import { useMapWorkspace } from "./MapContext"

const MODES = [
  { id: "car", label: "Driving", icon: Car },
  { id: "bike", label: "Cycling", icon: Bike },
  { id: "foot", label: "Walking", icon: Footprints },
]
const PRESETS = [
  { id: "short", label: "5 · 10 · 15 min", minutes: [5, 10, 15] },
  { id: "medium", label: "10 · 20 · 30 min", minutes: [10, 20, 30] },
  { id: "long", label: "15 · 30 · 45 min", minutes: [15, 30, 45] },
  { id: "hour", label: "20 · 40 · 60 min", minutes: [20, 40, 60] },
]
// Nearer = darker; the same steps the map uses (one sequential hue).
export const BAND_COLORS = ["#1b64be", "#338ced", "#84b9f3"]

/** Areas reachable within a few travel times from a point, with the workspace places in each. */
export function TravelTime() {
  const { travel, setTravel, tool, setTool, me, locate, center, locations, loadItems, fitGeometry, online } = useMapWorkspace()
  const [origin, setOrigin] = useState(null) // { lng, lat, name }
  const [mode, setMode] = useState("foot")
  const [preset, setPreset] = useState("short")
  const [state, setState] = useState({}) // { loading } | { error }
  const [saving, setSaving] = useState(false)
  const abortRef = useRef(null)
  const picking = tool?.id === "travel-origin"

  useEffect(() => () => abortRef.current?.abort(), [])

  const calculate = async (from = origin, m = mode, p = preset) => {
    if (!from) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setState({ loading: true })
    try {
      const minutes = PRESETS.find((x) => x.id === p).minutes
      const res = await mapApi.isochrone({ mode: m, lng: from.lng, lat: from.lat, minutes }, controller.signal)
      const data = res.data.data
      if (!data.areas.length) throw new Error("No area came back for that point.")
      setTravel({ ...data, origin: from })
      setState({})
      fitGeometry(data.areas.at(-1).geometry)
    } catch (err) {
      if (controller.signal.aborted) return
      setState({ error: mapApi.errorMessage(err, err.message || "The travel-time area couldn't be calculated.") })
    }
  }

  const choose = (point) => {
    setOrigin(point)
    calculate(point)
  }
  const pick = () =>
    setTool(
      picking
        ? null
        : {
            id: "travel-origin",
            cursor: "crosshair",
            onClick: (e) => {
              setTool(null)
              choose({ lng: e.lngLat.lng, lat: e.lngLat.lat, name: formatCoords(e.lngLat.lng, e.lngLat.lat) })
            },
          }
    )
  const fromMe = async () => {
    try {
      const here = me || (await locate({ fly: false }))
      choose({ lng: here.lng, lat: here.lat, name: "My location" })
    } catch {
      /* the toast explained */
    }
  }

  const saveBand = async (area, index) => {
    const geometry = largestPolygon(area.geometry)
    const parts = area.geometry.type === "MultiPolygon" ? area.geometry.coordinates.length : 1
    if (!geometry) return
    setSaving(true)
    try {
      const modeLabel = MODES.find((x) => x.id === travel.mode).label.toLowerCase()
      await mapApi.createItem("drawings", {
        name: `${area.minutes} min ${modeLabel} from ${travel.origin.name}`.slice(0, 120),
        description: `Reachable in about ${area.minutes} minutes ${modeLabel}, at typical speeds without live traffic. ${travel.source}.`,
        color: BAND_COLORS[Math.min(index, 2)],
        drawing: { shape: "polygon", geometry, fillOpacity: 0.2 },
      })
      toast.success(parts > 1 ? `Saved as a drawing (private). Only its largest part was kept; ${parts - 1} smaller part${parts === 2 ? " was" : "s were"} left out.` : "Saved as a drawing (private)")
      loadItems("drawings")
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "Couldn't save the area."))
    } finally {
      setSaving(false)
    }
  }

  // Places in each band, counted once (in the nearest band that holds them).
  let counted = new Set()
  const bands = (travel?.areas || []).map((a) => {
    const inside = placesInside(locations || [], a.geometry).filter((p) => !counted.has(p.id))
    counted = new Set([...counted, ...inside.map((p) => p.id)])
    return { ...a, places: inside }
  })

  return (
    <section aria-labelledby="draw-travel" className="space-y-2">
      <h3 id="draw-travel" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Travel time
      </h3>
      <p className="text-xs text-muted-foreground">How far you can get from a point in a given time. Typical speeds, no live traffic.</p>

      <div role="group" aria-label="Travel mode" className="grid grid-cols-3 gap-1">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={mode === m.id}
            onClick={() => {
              setMode(m.id)
              if (origin) calculate(origin, m.id)
            }}
            className={cn(
              "flex flex-col items-center gap-0.5 rounded-lg border px-1 py-1.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
              mode === m.id && "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
            )}
          >
            <m.icon className="size-4" aria-hidden="true" />
            {m.label}
          </button>
        ))}
      </div>
      <div>
        <label htmlFor="travel-times" className="mb-1 block text-sm font-medium">
          Times
        </label>
        <select
          id="travel-times"
          className={fieldClass}
          value={preset}
          onChange={(e) => {
            setPreset(e.target.value)
            if (origin) calculate(origin, mode, e.target.value)
          }}
        >
          {PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant={picking ? "default" : "outline"} aria-pressed={picking} onClick={pick} disabled={!online}>
          <MapPin data-icon="inline-start" />
          Pick a point
        </Button>
        <Button size="sm" variant="outline" onClick={fromMe} disabled={!online}>
          <LocateFixed data-icon="inline-start" />
          From me
        </Button>
        <Button size="sm" variant="outline" onClick={() => choose({ lng: center.lng, lat: center.lat, name: "the map center" })} disabled={!online}>
          <Crosshair data-icon="inline-start" />
          From map center
        </Button>
      </div>
      {picking && <p className="text-xs text-primary" role="status">Click the map where the trip starts.</p>}
      {!online && <p className="text-xs text-muted-foreground">You're offline. Travel times need a connection.</p>}
      {state.loading && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          Working out the travel times…
        </p>
      )}
      {state.error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{state.error}</p>}

      {travel && !state.loading && (
        <div className="space-y-2 rounded-lg border p-3 text-sm">
          <div className="flex items-start justify-between gap-2">
            <p className="flex items-center gap-1.5 font-medium">
              <Timer className="size-4 text-muted-foreground" aria-hidden="true" />
              {MODES.find((x) => x.id === travel.mode).label} from {travel.origin.name}
            </p>
            <Button variant="ghost" size="icon-sm" aria-label="Clear travel times" title="Clear" onClick={() => setTravel(null)}>
              <X />
            </Button>
          </div>
          <table className="w-full text-sm">
            <caption className="sr-only">Workspace places reachable in each travel time</caption>
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="font-normal">Within</th>
                <th className="font-normal">Places</th>
                <th className="sr-only">Save</th>
              </tr>
            </thead>
            <tbody>
              {bands.map((b, i) => (
                <tr key={b.minutes} className="border-t">
                  <td className="py-1">
                    <span className="mr-1.5 inline-block size-3 rounded-sm align-[-2px]" style={{ background: BAND_COLORS[Math.min(i, 2)] }} aria-hidden="true" />
                    {b.minutes} min
                  </td>
                  <td className="py-1 tabular-nums">{i === 0 ? b.places.length : `+${b.places.length}`}</td>
                  <td className="py-1 text-right">
                    <Button variant="ghost" size="xs" onClick={() => saveBand(b, i)} disabled={saving} aria-label={`Save the ${b.minutes}-minute area as a drawing`}>
                      <Save data-icon="inline-start" />
                      Save
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {bands.some((b) => b.places.length) && (
            <details className="rounded-md border">
              <summary className="cursor-pointer px-2 py-1.5 text-sm">Places by travel time</summary>
              <ul className="space-y-1 border-t px-2 py-1.5 text-xs">
                {bands.map((b) =>
                  b.places.map((p) => (
                    <li key={p.id} className="flex justify-between gap-2">
                      <span className="truncate">{p.name}</span>
                      <span className="shrink-0 text-muted-foreground">within {b.minutes} min</span>
                    </li>
                  ))
                )}
              </ul>
            </details>
          )}
          <p className="text-[0.7rem] text-muted-foreground">Darker is nearer; each edge is labeled with its minutes on the map. {travel.source}.</p>
        </div>
      )}
    </section>
  )
}
