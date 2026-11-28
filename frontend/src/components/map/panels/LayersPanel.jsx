import { useState } from "react"
import { ArrowDown, ArrowUp, CloudSun, Info, Star } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { BASEMAPS } from "../lib/basemaps"
import { CATEGORIES, categoryColor } from "../lib/categories"
import { DATA_LAYERS, MAP_LAYERS, UNAVAILABLE_LAYERS } from "../lib/overlays"
import { useMapWorkspace } from "../MapContext"
import { WeatherReadout } from "../Weather"

function Switch({ id, checked, onChange, disabled, label }) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative h-5 w-9 shrink-0 rounded-full border outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40", checked ? "border-primary bg-primary" : "bg-muted")}
    >
      <span className={cn("absolute top-0.5 size-3.5 rounded-full bg-background shadow transition-[left]", checked ? "left-[1.15rem]" : "left-0.5")} />
    </button>
  )
}

function Legend({ kind, dark }) {
  if (kind === "category")
    return (
      <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        {Object.entries(CATEGORIES).map(([key, c]) => (
          <li key={key} className="flex items-center gap-1.5">
            <span className="flex size-4 items-center justify-center rounded-full" style={{ background: categoryColor(key, dark) }} aria-hidden="true">
              <c.icon className="size-2.5 text-white" />
            </span>
            {c.label}
          </li>
        ))}
        <li className="col-span-2 flex items-center gap-1.5 text-muted-foreground">
          <span className="flex size-4 items-center justify-center rounded-full bg-[#257de0] text-[0.55rem] dark:bg-[#338ced] font-bold text-white" aria-hidden="true">
            5
          </span>
          Numbered circle: a group of nearby places (click to zoom in)
        </li>
      </ul>
    )
  if (kind === "heat")
    return (
      <div className="text-xs">
        <div className="h-2 rounded-full" style={{ background: "linear-gradient(to right, #b6d5f8, #6aabf1, #2370cd, #0e3d7e)" }} aria-hidden="true" />
        <div className="mt-0.5 flex justify-between text-muted-foreground">
          <span>Fewer places</span>
          <span>More places</span>
        </div>
      </div>
    )
  if (kind === "coverage")
    return (
      <div className="flex items-center gap-1 text-xs" aria-label="0, 3, 8, 15 and 25 or more places inside">
        {[["#cce3fd", "0"], ["#84b9f3", "3"], ["#338ced", "8"], ["#1b64be", "15"], ["#0e3d7e", "25+"]].map(([c, label]) => (
          <span key={label} className="flex flex-1 flex-col items-center gap-0.5">
            <span className="h-2.5 w-full rounded-sm" style={{ background: c }} aria-hidden="true" />
            <span className="text-muted-foreground">{label}</span>
          </span>
        ))}
      </div>
    )
  if (kind === "saved")
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Star className="size-3.5 fill-amber-500 text-amber-500" aria-hidden="true" />
        Star beside a place: it's in one of your collections
      </p>
    )
  if (kind === "routes") return <p className="text-xs text-muted-foreground">Dashed line in the route's color, joining its stops in order.</p>
  if (kind === "areas") return <p className="text-xs text-muted-foreground">Each drawing in its own color; your private and shared ones.</p>
  return null
}

/** Base maps, 3D, data overlays, reference layers, weather — and what isn't available and why. */
export function LayersPanel() {
  const ws = useMapWorkspace()
  const { basemap, setBasemap, vector, globe, setGlobe, terrain3d, setTerrain3d, layers, setLayers, layerOrder, setLayerOrder, dark, center } = ws
  const [weatherAt, setWeatherAt] = useState(null)
  const setLayer = (id, patch) => setLayers((l) => ({ ...l, [id]: { ...l[id], ...patch } }))
  const move = (id, by) =>
    setLayerOrder((order) => {
      const i = order.indexOf(id)
      const j = i + by
      if (j < 0 || j >= order.length) return order
      const next = [...order]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })

  const orderedMapLayers = [...MAP_LAYERS].sort((a, b) => {
    const ia = layerOrder.indexOf(a.id)
    const ib = layerOrder.indexOf(b.id)
    return (ib < 0 ? -1 : ib) - (ia < 0 ? -1 : ia) // top of the stack first
  })

  return (
    <div className="space-y-5 p-3">
      <section aria-labelledby="layers-base" className="space-y-2">
        <h3 id="layers-base" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Base map
        </h3>
        <div role="radiogroup" aria-label="Base map" className="grid grid-cols-2 gap-1.5">
          {BASEMAPS.map((b) => (
            <button
              key={b.id}
              type="button"
              role="radio"
              aria-checked={basemap === b.id}
              onClick={() => setBasemap(b.id)}
              className={cn("rounded-lg border px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50", basemap === b.id && "border-primary bg-primary/10")}
            >
              <span className="block text-sm font-medium">{b.label}</span>
              <span className="block text-[0.7rem] leading-tight text-muted-foreground">{b.note}</span>
            </button>
          ))}
        </div>
        <div className="space-y-2 rounded-lg border p-2 text-sm">
          <label className="flex items-center justify-between gap-2" htmlFor="sw-globe">
            <span>
              Globe view <span className="block text-xs text-muted-foreground">Shows the Earth's curve when zoomed out</span>
            </span>
            <Switch id="sw-globe" checked={globe} onChange={setGlobe} label="Globe view" />
          </label>
          <label className="flex items-center justify-between gap-2" htmlFor="sw-terrain">
            <span>
              3D terrain <span className="block text-xs text-muted-foreground">Raises hills and valleys; tilt the map to see it</span>
            </span>
            <Switch id="sw-terrain" checked={terrain3d} onChange={setTerrain3d} label="3D terrain" />
          </label>
        </div>
      </section>

      <section aria-labelledby="layers-data" className="space-y-2">
        <h3 id="layers-data" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Your data
        </h3>
        <ul className="divide-y rounded-lg border">
          {DATA_LAYERS.map((l) => (
            <li key={l.id} className="space-y-1.5 p-2">
              <label className="flex items-start justify-between gap-2" htmlFor={`sw-${l.id}`}>
                <span className="text-sm">
                  {l.label}
                  <span className="block text-xs text-muted-foreground">{l.description}</span>
                </span>
                <Switch id={`sw-${l.id}`} checked={layers[l.id].on} onChange={(on) => setLayer(l.id, { on })} label={l.label} />
              </label>
              {layers[l.id].on && (
                <>
                  {["heatmap", "areas"].includes(l.id) && (
                    <div className="flex items-center gap-2 text-xs">
                      <label htmlFor={`op-${l.id}`} className="w-16 text-muted-foreground">
                        Opacity
                      </label>
                      <input id={`op-${l.id}`} type="range" min="0.1" max="1" step="0.05" value={layers[l.id].opacity} onChange={(e) => setLayer(l.id, { opacity: Number(e.target.value) })} className="flex-1" />
                      <span className="w-9 text-right tabular-nums">{Math.round(layers[l.id].opacity * 100)}%</span>
                    </div>
                  )}
                  <Legend kind={l.legend} dark={dark} />
                </>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="layers-map" className="space-y-2">
        <h3 id="layers-map" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Map layers <span className="font-normal normal-case">(top of the list draws on top)</span>
        </h3>
        <ul className="divide-y rounded-lg border">
          {orderedMapLayers.map((l) => {
            const unavailable = l.needsVector && !vector
            const ordered = layerOrder.includes(l.id)
            return (
              <li key={l.id} className="space-y-1.5 p-2">
                <label className="flex items-start justify-between gap-2" htmlFor={`sw-${l.id}`}>
                  <span className="text-sm">
                    {l.label}
                    <span className="block text-xs text-muted-foreground">{unavailable ? "Not available on the Terrain and Satellite base maps." : l.description}</span>
                  </span>
                  <Switch id={`sw-${l.id}`} checked={layers[l.id].on && !unavailable} disabled={unavailable} onChange={(on) => setLayer(l.id, { on })} label={l.label} />
                </label>
                {layers[l.id].on && !unavailable && ordered && (
                  <div className="flex items-center gap-2 text-xs">
                    <label htmlFor={`op-${l.id}`} className="w-16 text-muted-foreground">
                      {l.kind === "hillshade" ? "Strength" : "Opacity"}
                    </label>
                    <input id={`op-${l.id}`} type="range" min="0.1" max="1" step="0.05" value={layers[l.id].opacity} onChange={(e) => setLayer(l.id, { opacity: Number(e.target.value) })} className="flex-1" />
                    <Button variant="ghost" size="icon-sm" aria-label={`Move ${l.label} up`} onClick={() => move(l.id, 1)}>
                      <ArrowUp />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Move ${l.label} down`} onClick={() => move(l.id, -1)}>
                      <ArrowDown />
                    </Button>
                  </div>
                )}
                {layers[l.id].on && !unavailable && l.attribution && <p className="text-[0.7rem] text-muted-foreground" dangerouslySetInnerHTML={{ __html: l.attribution }} />}
              </li>
            )
          })}
        </ul>
      </section>

      <section aria-labelledby="layers-weather" className="space-y-2">
        <h3 id="layers-weather" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Weather
        </h3>
        {weatherAt ? (
          <div className="space-y-2 rounded-lg border p-2">
            <WeatherReadout lng={weatherAt.lng} lat={weatherAt.lat} label="Map center" />
            <Button variant="ghost" size="sm" onClick={() => setWeatherAt({ lng: center.lng, lat: center.lat })}>
              Check again here
            </Button>
          </div>
        ) : (
          <Button variant="outline" size="sm" onClick={() => setWeatherAt({ lng: center.lng, lat: center.lat })}>
            <CloudSun data-icon="inline-start" />
            Current weather at the map center
          </Button>
        )}
      </section>

      <section aria-labelledby="layers-unavailable" className="space-y-2">
        <h3 id="layers-unavailable" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Not set up
        </h3>
        <ul className="space-y-1.5 text-sm">
          {UNAVAILABLE_LAYERS.map((l) => (
            <li key={l.id} className="flex gap-2">
              <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>
                {l.label}
                <span className="block text-xs text-muted-foreground">{l.reason}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
