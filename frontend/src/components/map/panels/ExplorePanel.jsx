import { useEffect, useRef, useState } from "react"
import { LocateFixed, MapPin, SearchX, X } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { fieldClass } from "@/components/admin/shared"
import { CATEGORIES, categoryColor, categoryOf } from "../lib/categories"
import { formatDistance } from "../lib/geo"
import { useMapWorkspace } from "../MapContext"

const DISTANCES = [0.5, 1, 2, 5, 10, 25]
const PAGE = 100

function Row({ place, units, dark, selected, onSelect, onHover }) {
  const cat = categoryOf(place.category)
  return (
    <li>
      <button
        type="button"
        data-id={place.id}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        onMouseEnter={() => onHover(place.id)}
        onMouseLeave={() => onHover(null)}
        onFocus={() => onHover(place.id)}
        onBlur={() => onHover(null)}
        className={cn(
          "flex w-full items-start gap-3 px-3 py-2.5 text-left outline-none hover:bg-accent focus-visible:bg-accent",
          selected && "bg-primary/10 hover:bg-primary/15"
        )}
      >
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full" style={{ background: categoryColor(place.category, dark) }} aria-hidden="true">
          <cat.icon className="size-4 text-white" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm font-medium break-words">{place.name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {cat.label}
            {place.distance != null && ` · ${formatDistance(place.distance, units)}`}
            {place.address && ` · ${place.address}`}
          </span>
          {place.fictional && <span className="text-[0.7rem] text-muted-foreground">Fictional demo place</span>}
        </span>
      </button>
    </li>
  )
}

/** Workspace locations as a filterable, sortable list that stays in step with the map. */
export function ExplorePanel() {
  const ws = useMapWorkspace()
  const { locations, filtered, filters, setFilters, units, dark, selected, select, setHoverId, reference, origin, setOrigin, me, locate, appliedBounds, setAppliedBounds, drawings, results, setResults, loadError, fitTo } = ws
  const [limit, setLimit] = useState(PAGE)
  const listRef = useRef(null)
  const selectedId = selected?.type === "location" ? selected.id : null

  // A marker picked on the map scrolls its row into view.
  useEffect(() => {
    if (!selectedId) return
    listRef.current?.querySelector(`[data-id="${selectedId}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" })
  }, [selectedId])
  useEffect(() => setLimit(PAGE), [filters])

  const toggleCategory = (key) =>
    setFilters((f) => ({ ...f, categories: f.categories.includes(key) ? f.categories.filter((c) => c !== key) : [...f.categories, key] }))
  const active = filters.q || filters.categories.length || filters.maxKm || filters.area !== "any" || appliedBounds
  const clearAll = () => {
    setFilters((f) => ({ ...f, q: "", categories: [], maxKm: null, area: "any" }))
    setAppliedBounds(null)
    setOrigin(null)
  }
  const areas = drawings.filter((d) => d.drawing.geometry.type === "Polygon")
  const unitLabel = units === "imperial" ? "mi" : "km"
  const toKm = (v) => (units === "imperial" ? v * 1.609344 : v)

  return (
    <div className="flex flex-col">
      <section aria-label="Filters" className="space-y-3 border-b p-3">
        <div role="group" aria-label="Categories" className="flex flex-wrap gap-1.5">
          {Object.entries(CATEGORIES).map(([key, cat]) => {
            const on = filters.categories.includes(key)
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => toggleCategory(key)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
                  on && "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
                )}
              >
                <cat.icon className="size-3.5" aria-hidden="true" style={on ? undefined : { color: categoryColor(key, dark) }} />
                {cat.label}
              </button>
            )
          })}
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label htmlFor="ex-distance" className="mb-0.5 block text-xs text-muted-foreground">
              Distance
            </label>
            <select
              id="ex-distance"
              className={fieldClass}
              value={filters.maxKm ?? ""}
              onChange={(e) => setFilters((f) => ({ ...f, maxKm: e.target.value ? Number(e.target.value) : null }))}
            >
              <option value="">Any</option>
              {DISTANCES.map((d) => (
                <option key={d} value={toKm(d)}>
                  Within {d} {unitLabel}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ex-area" className="mb-0.5 block text-xs text-muted-foreground">
              Area
            </label>
            <select id="ex-area" className={fieldClass} value={filters.area} onChange={(e) => setFilters((f) => ({ ...f, area: e.target.value }))}>
              <option value="any">Anywhere</option>
              {areas.map((d) => (
                <option key={d.id} value={`drawing:${d.id}`}>
                  Inside {d.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ex-sort" className="mb-0.5 block text-xs text-muted-foreground">
              Sort
            </label>
            <select id="ex-sort" className={fieldClass} value={filters.sort} onChange={(e) => setFilters((f) => ({ ...f, sort: e.target.value }))}>
              <option value="name">Name</option>
              <option value="distance">Distance</option>
              <option value="category">Category</option>
              <option value="recent">Recently updated</option>
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>Distances from {reference.label}.</span>
          {!me && (
            <button type="button" className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline" onClick={() => locate().catch(() => {})}>
              <LocateFixed className="size-3.5" aria-hidden="true" />
              Use my location
            </button>
          )}
          {origin && (
            <button type="button" className="font-medium text-foreground underline-offset-4 hover:underline" onClick={() => setOrigin(null)}>
              Clear chosen point
            </button>
          )}
          {appliedBounds && <span className="rounded bg-muted px-1.5 py-0.5 text-foreground">Only this map area</span>}
        </div>
      </section>

      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {locations ? `${filtered.length} of ${locations.length} workspace places` : "Loading places…"}
        </p>
        <div className="flex gap-1">
          {filtered.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => fitTo(filtered)}>
              Show all on map
            </Button>
          )}
          {active && (
            <Button variant="ghost" size="sm" onClick={clearAll}>
              <X data-icon="inline-start" />
              Clear filters
            </Button>
          )}
        </div>
      </div>

      {loadError && <p role="alert" className="mx-3 mb-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{loadError}</p>}

      {results.length > 0 && (
        <section aria-labelledby="map-results" className="border-y">
          <div className="flex items-center justify-between px-3 pt-2">
            <h3 id="map-results" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Map results · OpenStreetMap
            </h3>
            <Button variant="ghost" size="sm" onClick={() => setResults([])}>
              Clear
            </Button>
          </div>
          <ul className="divide-y">
            {results.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => select({ type: "result", ...r }, { fly: true })}
                  className={cn("flex w-full items-start gap-3 px-3 py-2 text-left outline-none hover:bg-accent focus-visible:bg-accent", selected?.id === r.id && "bg-primary/10")}
                >
                  <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{r.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{r.address || r.kind}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!locations && (
        <div className="space-y-2 p-3" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      )}

      {locations && locations.length === 0 && !loadError && (
        <div className="flex flex-col items-center gap-1 px-6 py-10 text-center">
          <MapPin className="size-6 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium">No workspace places yet</p>
          <p className="text-sm text-muted-foreground">Search the map, drop a pin, or import a file in Import & export. Developers can load the New York sample with npm run seed:map.</p>
        </div>
      )}

      {locations && locations.length > 0 && filtered.length === 0 && (
        <div className="flex flex-col items-center gap-1 px-6 py-10 text-center">
          <SearchX className="size-6 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium">No places match</p>
          <p className="text-sm text-muted-foreground">Try fewer categories, a larger distance, or another area.</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={clearAll}>
            Clear filters
          </Button>
        </div>
      )}

      <ul ref={listRef} className="divide-y" aria-label="Workspace places">
        {filtered.slice(0, limit).map((place) => (
          <Row key={place.id} place={place} units={units} dark={dark} selected={place.id === selectedId} onSelect={() => select({ type: "location", ...place }, { fly: true })} onHover={setHoverId} />
        ))}
      </ul>
      {filtered.length > limit && (
        <Button variant="ghost" className="m-2" onClick={() => setLimit((l) => l + PAGE)}>
          Show {Math.min(PAGE, filtered.length - limit)} more
        </Button>
      )}
    </div>
  )
}
