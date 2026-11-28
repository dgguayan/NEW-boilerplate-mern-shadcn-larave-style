import { useEffect, useRef, useState } from "react"
import { DateTime } from "luxon"
import { ArrowDown, ArrowUp, ArrowUpDown, Bike, Car, Crosshair, Download, ExternalLink, Footprints, Link2, LoaderCircle, LocateFixed, Mountain, Plus, Save, TrainFront, X } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { fieldClass } from "@/components/admin/shared"
import { formatCoords, formatDistance, formatDuration } from "../lib/geo"
import { elevationProfile, TERRAIN_ATTRIBUTION } from "../lib/elevation"
import { downloadText, toGpx } from "../lib/formats"
import { ElevationChart } from "../ElevationChart"
import { PlaceInput } from "../PlaceInput"
import { useMapWorkspace } from "../MapContext"

const MODES = [
  { id: "car", label: "Driving", icon: Car, google: "driving", apple: "d", osm: "fossgis_osrm_car" },
  { id: "bike", label: "Cycling", icon: Bike, google: "bicycling", apple: "w", osm: "fossgis_osrm_bike" },
  { id: "foot", label: "Walking", icon: Footprints, google: "walking", apple: "w", osm: "fossgis_osrm_foot" },
]
const letter = (i) => String.fromCharCode(65 + i)

/** Route planning: stops, travel modes, alternatives, steps, timing, elevation, saving and sharing. */
export function DirectionsPanel() {
  const ws = useMapWorkspace()
  const { directions: d, setDirections, setStop, setTool, tool, me, locate, units, fitGeometry, flyTo, loadItems, routes } = ws
  const [timing, setTiming] = useState({ kind: "leave", at: "" }) // leave at / arrive by
  const [profile, setProfile] = useState(null) // { loading } | { samples } | { error }
  const [saveName, setSaveName] = useState("")
  const [saving, setSaving] = useState(false)
  const stops = d.stops
  const ready = stops.length >= 2 && stops.every(Boolean)
  const key = JSON.stringify([stops.map((s) => s && [s.lng.toFixed(5), s.lat.toFixed(5)]), d.mode, d.roundTrip, d.optimize, d.alternatives])

  // Calculate whenever the stops or options change.
  useEffect(() => {
    if (!ready) return
    // Re-opening the panel with a route already worked out for these stops: keep it.
    if (d.result && d.resultKey === key) return
    const controller = new AbortController()
    setDirections((x) => ({ ...x, loading: true, error: null }))
    setProfile(null)
    const timer = setTimeout(() => {
      mapApi
        .route(
          {
            mode: d.mode,
            points: stops.map((s) => ({ lng: s.lng, lat: s.lat })),
            alternatives: d.alternatives && stops.length === 2 && !d.roundTrip,
            roundTrip: d.roundTrip,
            optimize: d.optimize && stops.length >= 3,
          },
          controller.signal
        )
        .then((res) => {
          setDirections((x) => ({ ...x, result: res.data.data, resultKey: key, active: 0, loading: false }))
          fitGeometry(res.data.data.routes[0].geometry)
        })
        .catch((err) => !controller.signal.aborted && setDirections((x) => ({ ...x, result: null, loading: false, error: mapApi.errorMessage(err, "The route couldn't be calculated.") })))
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
      setDirections((x) => (x.loading ? { ...x, loading: false } : x))
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the panel ends "pick on the map".
  const toolRef = useRef(tool)
  toolRef.current = tool
  useEffect(() => () => toolRef.current?.id?.startsWith("pick-") && setTool(null), []) // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch) => setDirections((x) => ({ ...x, ...patch, result: null }))
  const move = (i, by) => {
    const next = [...stops]
    ;[next[i], next[i + by]] = [next[i + by], next[i]]
    update({ stops: next })
  }
  const removeStop = (i) => update({ stops: stops.length > 2 ? stops.filter((_, j) => j !== i) : stops.map((s, j) => (j === i ? null : s)) })
  const pickOnMap = (i) =>
    setTool({
      id: `pick-${i}`,
      cursor: "crosshair",
      onClick: (e) => {
        const p = { lng: e.lngLat.lng, lat: e.lngLat.lat, name: formatCoords(e.lngLat.lng, e.lngLat.lat) }
        setStop(i, p)
        setTool(null)
        mapApi
          .reverse(p.lat, p.lng)
          .then((res) => res.data.data.place && setStop(i, { ...p, name: res.data.data.place.name }))
          .catch(() => {})
      },
    })
  const useMe = async (i) => {
    try {
      const here = me || (await locate({ fly: false }))
      setStop(i, { lng: here.lng, lat: here.lat, name: "My location" })
    } catch {
      /* the toast explained */
    }
  }

  const route = d.result?.routes[d.active]
  const fastest = d.result ? Math.min(...d.result.routes.map((r) => r.duration)) : null
  const mode = MODES.find((m) => m.id === d.mode)

  // Leave at → arrive about; arrive by → leave about. Typical speeds only.
  let timingText = null
  if (route) {
    const base = timing.at ? DateTime.fromISO(timing.at) : DateTime.now()
    if (base.isValid) {
      timingText =
        timing.kind === "leave"
          ? `${timing.at ? "Leave" : "Leave now"} ${base.toFormat("t")} → arrive about ${base.plus({ seconds: route.duration }).toFormat("t")}`
          : `Arrive by ${base.toFormat("t")} → leave about ${base.minus({ seconds: route.duration }).toFormat("t")}`
    }
  }

  const coordsText = stops.filter(Boolean).map((s) => `${s.lat},${s.lng}`)
  const externalLinks = ready && [
    {
      label: "Google Maps",
      href: `https://www.google.com/maps/dir/?api=1&origin=${coordsText[0]}&destination=${d.roundTrip ? coordsText[0] : coordsText.at(-1)}&travelmode=${mode.google}${
        coordsText.length > 2 || d.roundTrip ? `&waypoints=${encodeURIComponent((d.roundTrip ? coordsText.slice(1) : coordsText.slice(1, -1)).join("|"))}` : ""
      }`,
    },
    { label: "Apple Maps", href: `https://maps.apple.com/?saddr=${coordsText[0]}&daddr=${coordsText.slice(1).join("+to:")}&dirflg=${mode.apple}` },
    { label: "OpenStreetMap", href: `https://www.openstreetmap.org/directions?engine=${mode.osm}&route=${encodeURIComponent(coordsText.join(";"))}` },
  ]

  const share = async () => {
    const trip = `${d.mode}|${d.roundTrip ? 1 : 0}|${stops.map((s) => `${s.lng.toFixed(5)},${s.lat.toFixed(5)},${encodeURIComponent(s.name || "")}`).join(";")}`
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/map?panel=directions&trip=${encodeURIComponent(trip)}`)
      toast.success("Route link copied")
    } catch {
      toast.error("Couldn't copy the link.")
    }
  }

  const save = async (e) => {
    e.preventDefault()
    if (!saveName.trim()) return
    setSaving(true)
    try {
      const body = {
        name: saveName.trim(),
        route: {
          mode: d.mode,
          roundTrip: d.roundTrip,
          stops: stops.map((s) => ({ name: s.name || "", point: { lng: s.lng, lat: s.lat }, locationId: s.locationId || null })),
          ...(route && { distance: route.distance, duration: route.duration }),
        },
      }
      const res = d.savedId ? await mapApi.updateItem("routes", d.savedId, body) : await mapApi.createItem("routes", body)
      setDirections((x) => ({ ...x, savedId: res.data.data.item.id }))
      toast.success(d.savedId ? "Route updated" : "Route saved (private)")
      loadItems("routes")
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "Couldn't save the route."))
    } finally {
      setSaving(false)
    }
  }

  const loadProfile = async () => {
    setProfile({ loading: true })
    try {
      setProfile({ samples: await elevationProfile(route.geometry.coordinates) })
    } catch (err) {
      setProfile({ error: err.message?.includes("too long") ? err.message : "Elevation data couldn't be loaded." })
    }
  }

  const exportGpx = () =>
    downloadText(
      "route.gpx",
      toGpx(
        [
          ...stops.map((s, i) => ({ name: `${letter(i)}: ${s.name || formatCoords(s.lng, s.lat)}`, geometry: { type: "Point", coordinates: [s.lng, s.lat] } })),
          { name: saveName || "Route", geometry: route.geometry },
        ],
        saveName || "Route"
      ),
      "application/gpx+xml"
    )

  const currentSaved = routes.find((r) => r.id === d.savedId)
  useEffect(() => setSaveName(currentSaved?.name || ""), [currentSaved?.name])

  return (
    <div className="space-y-4 p-3">
      <div role="group" aria-label="Travel mode" className="grid grid-cols-4 gap-1">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={d.mode === m.id}
            onClick={() => update({ mode: m.id })}
            className={cn(
              "flex flex-col items-center gap-0.5 rounded-lg border px-1 py-1.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
              d.mode === m.id && "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
            )}
          >
            <m.icon className="size-4" aria-hidden="true" />
            {m.label}
          </button>
        ))}
        <button type="button" aria-disabled="true" aria-describedby="transit-why" title="Transit directions need a transit routing provider" onClick={() => toast.info("Transit directions need a transit routing provider, which isn't set up.")} className="flex cursor-not-allowed flex-col items-center gap-0.5 rounded-lg border px-1 py-1.5 text-xs text-muted-foreground opacity-60">
          <TrainFront className="size-4" aria-hidden="true" />
          Transit
          <span id="transit-why" className="sr-only">Not available: needs a transit routing provider.</span>
        </button>
      </div>

      <ol className="space-y-2" aria-label="Stops">
        {stops.map((s, i) => (
          <li key={i} className="flex items-center gap-1.5">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground" aria-hidden="true">
              {letter(i)}
            </span>
            <PlaceInput
              id={`stop-${i}`}
              label={i === 0 ? "Start" : i === stops.length - 1 ? "Destination" : `Stop ${letter(i)}`}
              placeholder={i === 0 ? "Start" : i === stops.length - 1 ? "Destination" : "Stop"}
              value={s}
              onPick={(p) => setStop(i, p)}
            />
            <Button variant="ghost" size="icon-sm" aria-label={`Pick ${letter(i)} on the map`} aria-pressed={tool?.id === `pick-${i}`} onClick={() => (tool?.id === `pick-${i}` ? setTool(null) : pickOnMap(i))}>
              <Crosshair />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={`Use my location for ${letter(i)}`} onClick={() => useMe(i)}>
              <LocateFixed />
            </Button>
            <div className="flex flex-col">
              <button type="button" className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" disabled={i === 0} aria-label={`Move ${letter(i)} up`} onClick={() => move(i, -1)}>
                <ArrowUp className="size-3" />
              </button>
              <button type="button" className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" disabled={i === stops.length - 1} aria-label={`Move ${letter(i)} down`} onClick={() => move(i, 1)}>
                <ArrowDown className="size-3" />
              </button>
            </div>
            <Button variant="ghost" size="icon-sm" aria-label={`Remove ${letter(i)}`} onClick={() => removeStop(i)}>
              <X />
            </Button>
          </li>
        ))}
      </ol>
      {tool?.id?.startsWith("pick-") && <p className="text-xs text-primary" role="status">Click the map to place stop {letter(Number(tool.id.slice(5)))}.</p>}

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={stops.length >= 25} onClick={() => update({ stops: [...stops, null] })}>
          <Plus data-icon="inline-start" />
          Add stop
        </Button>
        {stops.length === 2 && (
          <Button variant="outline" size="sm" onClick={() => update({ stops: [stops[1], stops[0]] })}>
            <ArrowUpDown data-icon="inline-start" />
            Swap
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => update({ stops: [null, null], roundTrip: false })}>
          Clear
        </Button>
      </div>

      <fieldset className="space-y-1.5 text-sm">
        <legend className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Options</legend>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={d.roundTrip} onChange={(e) => update({ roundTrip: e.target.checked })} />
          Round trip (back to the start)
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={d.optimize} disabled={stops.length < 3} onChange={(e) => update({ optimize: e.target.checked })} />
          Find the best order for the stops {stops.length < 3 && <span className="text-xs text-muted-foreground">(3+ stops)</span>}
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={d.alternatives} disabled={stops.length !== 2 || d.roundTrip} onChange={(e) => update({ alternatives: e.target.checked })} />
          Show alternative routes {stops.length !== 2 && <span className="text-xs text-muted-foreground">(two stops)</span>}
        </label>
        <p className="text-xs text-muted-foreground">Avoiding tolls, highways or ferries isn't offered by the free routing service.</p>
      </fieldset>

      {d.loading && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-busy="true">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          Finding a route…
        </p>
      )}
      {d.error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{d.error}</p>}
      {!ready && !d.result && <p className="text-sm text-muted-foreground">Choose a start and a destination. You can also right-click the map, or use “Directions” on any place.</p>}

      {d.result && route && route.distance < 1 && <p className="text-sm text-muted-foreground">The start and destination are the same place.</p>}
      {d.result && route && route.distance >= 1 && (
        <section aria-label="Route" className="space-y-3">
          <div role="radiogroup" aria-label="Routes" className="space-y-1.5">
            {d.result.routes.map((r, i) => (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={i === d.active}
                onClick={() => {
                  setDirections((x) => ({ ...x, active: i }))
                  setProfile(null)
                }}
                className={cn("flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50", i === d.active && "border-primary bg-primary/10")}
              >
                <span>
                  <span className="block text-sm font-semibold">{formatDuration(r.duration)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {formatDistance(r.distance, units)}
                    {r.duration === fastest && d.result.routes.length > 1 ? " · fastest" : ""}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground">{i === 0 ? "Suggested" : `Alternative ${i}`}</span>
              </button>
            ))}
          </div>

          {d.result.order && d.optimize && d.result.order.some((v, i) => v !== i) && (
            <div className="rounded-lg border bg-muted/50 p-2 text-sm">
              <p>Best order: {d.result.order.map(letter).join(" → ")}</p>
              <Button variant="link" size="sm" className="h-auto p-0" onClick={() => update({ stops: d.result.order.map((i) => stops[i]), optimize: false })}>
                Use this order
              </Button>
            </div>
          )}

          <div className="space-y-1 rounded-lg border p-2">
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label htmlFor="timing-kind" className="mb-0.5 block text-xs text-muted-foreground">
                  Timing
                </label>
                <select id="timing-kind" className={cn(fieldClass, "w-28")} value={timing.kind} onChange={(e) => setTiming((t) => ({ ...t, kind: e.target.value }))}>
                  <option value="leave">Leave at</option>
                  <option value="arrive">Arrive by</option>
                </select>
              </div>
              <div className="flex-1">
                <label htmlFor="timing-at" className="mb-0.5 block text-xs text-muted-foreground">
                  Date and time {timing.kind === "leave" && "(empty = now)"}
                </label>
                <input id="timing-at" type="datetime-local" className={fieldClass} value={timing.at} onChange={(e) => setTiming((t) => ({ ...t, at: e.target.value }))} />
              </div>
            </div>
            {timingText && <p className="text-sm font-medium">{timingText}</p>}
            <p className="text-[0.7rem] text-muted-foreground">Estimate from typical {mode.label.toLowerCase()} speeds — no live traffic.</p>
          </div>

          <details className="rounded-lg border">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Turn-by-turn ({route.legs.reduce((n, l) => n + l.steps.length, 0)} steps)</summary>
            <ol className="divide-y border-t text-sm">
              {route.legs.flatMap((leg, li) =>
                leg.steps.map((s, si) => (
                  <li key={`${li}-${si}`}>
                    <button type="button" onClick={() => flyTo(s, 17)} className="flex w-full justify-between gap-2 px-3 py-1.5 text-left hover:bg-accent">
                      <span>{s.text}</span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{s.distance ? formatDistance(s.distance, units) : ""}</span>
                    </button>
                  </li>
                ))
              )}
            </ol>
          </details>

          <div className="space-y-2">
            {!profile && route.distance >= 50 && (
              <Button variant="outline" size="sm" onClick={loadProfile}>
                <Mountain data-icon="inline-start" />
                Elevation profile
              </Button>
            )}
            {profile?.loading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                Reading elevation…
              </p>
            )}
            {profile?.error && <p className="text-sm text-muted-foreground">{profile.error}</p>}
            {profile?.samples && (
              <>
                <ElevationChart samples={profile.samples} units={units} />
                <p className="text-[0.7rem] text-muted-foreground">{TERRAIN_ATTRIBUTION}</p>
              </>
            )}
          </div>

          <form onSubmit={save} className="flex gap-2">
            <label htmlFor="route-name" className="sr-only">
              Route name
            </label>
            <input id="route-name" className={fieldClass} placeholder="Name this route" value={saveName} maxLength={120} onChange={(e) => setSaveName(e.target.value)} />
            <Button type="submit" size="sm" disabled={!saveName.trim() || saving}>
              {saving ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <Save data-icon="inline-start" />}
              {d.savedId ? "Update" : "Save"}
            </Button>
          </form>

          <div className="flex flex-wrap gap-1">
            <Button variant="ghost" size="sm" onClick={share}>
              <Link2 data-icon="inline-start" />
              Copy link
            </Button>
            <Button variant="ghost" size="sm" onClick={exportGpx}>
              <Download data-icon="inline-start" />
              GPX
            </Button>
            {externalLinks.map((l) => (
              <Button key={l.label} variant="ghost" size="sm" asChild>
                <a href={l.href} target="_blank" rel="noopener noreferrer">
                  <ExternalLink data-icon="inline-start" />
                  {l.label}
                </a>
              </Button>
            ))}
          </div>
          <p className="text-[0.7rem] text-muted-foreground">Routes: {d.result.source} · © OpenStreetMap contributors</p>
        </section>
      )}
    </div>
  )
}
