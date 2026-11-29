import { useEffect, useId, useMemo, useRef, useState } from "react"
import { Clock, Crosshair, LoaderCircle, MapPin, Search, X } from "lucide-react"

import * as mapApi from "@/api/map.api"
import { cn } from "@/lib/utils"
import { CATEGORIES, categoryOf } from "./lib/categories"
import { formatCoords, parseCoordinates } from "./lib/geo"
import { clearRecent, loadRecent, pushRecent, useMapWorkspace } from "./MapContext"

/**
 * One search field for workspace places, addresses, landmarks, businesses, categories and
 * coordinates. Suggestions: a typed position, matching workspace locations, categories, then
 * OpenStreetMap results near the map. Empty field: recent searches.
 */
export function SearchBox() {
  const ws = useMapWorkspace()
  const { locations, center, select, flyTo, fitTo, setResults, setFilters, setPanel, setSidebarOpen, setAppliedBounds } = ws
  const [text, setText] = useState("")
  const [open, setOpen] = useState(false)
  const [remote, setRemote] = useState({ q: "", items: [], loading: false, error: null })
  const [active, setActive] = useState(-1)
  const [recent, setRecent] = useState(loadRecent)
  const listId = useId()
  const inputRef = useRef(null)

  const q = text.trim()
  const coords = parseCoordinates(q)

  // OpenStreetMap suggestions, after a short pause in typing.
  useEffect(() => {
    if (q.length < 3 || coords) {
      setRemote({ q: "", items: [], loading: false, error: null })
      return
    }
    const controller = new AbortController()
    setRemote((r) => ({ ...r, loading: true }))
    const timer = setTimeout(() => {
      mapApi
        .search({ q, lat: center.lat.toFixed(4), lng: center.lng.toFixed(4), limit: 6 }, controller.signal)
        .then((res) => setRemote({ q, items: res.data.data.results, loading: false, error: null }))
        .catch((err) => !controller.signal.aborted && setRemote({ q, items: [], loading: false, error: mapApi.errorMessage(err, "Search is unavailable right now.") }))
    }, 350)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
    // center is read when the request starts; panning alone doesn't search again
  }, [q]) // eslint-disable-line react-hooks/exhaustive-deps

  const options = useMemo(() => {
    if (!q) return recent.map((r) => ({ key: `recent-${r.label}`, kind: "recent", label: r.label, detail: r.detail, entry: r }))
    const list = []
    if (coords) list.push({ key: "coords", kind: "coords", label: `Go to ${formatCoords(coords.lng, coords.lat)}`, detail: "Coordinates", point: coords })
    const lower = q.toLocaleLowerCase()
    for (const [key, cat] of Object.entries(CATEGORIES)) {
      if (cat.label.toLocaleLowerCase().startsWith(lower)) list.push({ key: `cat-${key}`, kind: "category", label: `All ${cat.label.toLowerCase()} places`, detail: "Category", category: key })
    }
    for (const l of (locations || []).filter((l) => `${l.name} ${l.address}`.toLocaleLowerCase().includes(lower)).slice(0, 5)) {
      list.push({ key: `loc-${l.id}`, kind: "location", label: l.name, detail: `${categoryOf(l.category).label} · workspace`, location: l })
    }
    for (const r of remote.q === q ? remote.items : []) list.push({ key: r.id, kind: "result", label: r.name, detail: r.address || r.kind, result: r })
    return list
  }, [q, coords, locations, remote, recent])

  useEffect(() => setActive(-1), [q])

  const remember = (label, detail, entry) => {
    pushRecent({ label, detail, ...entry })
    setRecent(loadRecent())
  }

  const choose = (option) => {
    setOpen(false)
    if (!option) return
    if (option.kind === "recent") {
      setText(option.entry.label)
      if (option.entry.point) {
        flyTo(option.entry.point, option.entry.zoom || 15)
        if (option.entry.location) select({ type: "location", ...option.entry.location })
      }
      return
    }
    if (option.kind === "coords") {
      flyTo(option.point, 16)
      ws.dropPin(option.point.lng, option.point.lat, formatCoords(option.point.lng, option.point.lat))
      remember(option.label.replace("Go to ", ""), "Coordinates", { point: option.point })
      return
    }
    if (option.kind === "category") {
      setFilters((f) => ({ ...f, categories: [option.category], q: "" }))
      setAppliedBounds(null)
      setPanel("explore")
      setSidebarOpen(true)
      setText("")
      return
    }
    if (option.kind === "location") {
      select({ type: "location", ...option.location }, { fly: true })
      remember(option.location.name, "Workspace location", { point: { lng: option.location.lng, lat: option.location.lat }, location: option.location })
      setText(option.location.name)
      return
    }
    if (option.kind === "result") {
      setResults([option.result])
      select({ type: "result", ...option.result }, { fly: true })
      remember(option.result.name, option.result.address, { point: { lng: option.result.lng, lat: option.result.lat } })
      setText(option.result.name)
    }
  }

  /** Enter without picking: show every match on the map and in the list. */
  const searchAll = () => {
    setOpen(false)
    if (!q) return
    if (coords) return choose(options[0])
    setFilters((f) => ({ ...f, q }))
    setPanel("explore")
    setSidebarOpen(true)
    const external = remote.q === q ? remote.items : []
    setResults(external)
    const matches = (locations || []).filter((l) => `${l.name} ${l.address} ${l.description} ${(l.tags || []).join(" ")}`.toLocaleLowerCase().includes(q.toLocaleLowerCase()))
    const points = [...matches, ...external]
    if (points.length) fitTo(points)
    remember(q, `${matches.length} workspace · ${external.length} map results`, {})
  }

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setOpen(true)
      setActive((i) => Math.min(options.length - 1, i + 1))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActive((i) => Math.max(-1, i - 1))
    } else if (e.key === "Enter") {
      e.preventDefault()
      if (active >= 0) choose(options[active])
      else searchAll()
    } else if (e.key === "Escape") {
      setOpen(false)
    }
  }

  const clear = () => {
    setText("")
    setResults([])
    setFilters((f) => ({ ...f, q: "" }))
    inputRef.current?.focus()
  }

  const iconFor = (o) => (o.kind === "recent" ? Clock : o.kind === "coords" ? Crosshair : o.kind === "location" ? categoryOf(o.location.category).icon : o.kind === "category" ? categoryOf(o.category).icon : MapPin)

  return (
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-expanded={open && options.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        aria-label="Search places, addresses or coordinates"
        placeholder="Search places, addresses or coordinates"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={onKeyDown}
        className="h-10 w-full rounded-lg border border-input bg-background pr-9 pl-9 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-search-cancel-button]:hidden"
      />
      {remote.loading ? (
        <LoaderCircle className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-label="Searching" />
      ) : (
        text && (
          <button type="button" onClick={clear} className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Clear search">
            <X className="size-4" />
          </button>
        )
      )}

      {open && (options.length > 0 || remote.error || (q.length >= 3 && !remote.loading && !coords)) && (
        <div className="absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg">
          <ul id={listId} role="listbox" aria-label="Suggestions" className="max-h-80 overflow-y-auto py-1">
            {options.map((o, i) => {
              const Icon = iconFor(o)
              return (
                <li
                  key={o.key}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(o)}
                  onMouseEnter={() => setActive(i)}
                  className={cn("flex cursor-pointer items-start gap-2 px-3 py-2 text-sm", i === active && "bg-accent")}
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{o.label}</span>
                    {o.detail && <span className="block truncate text-xs text-muted-foreground">{o.detail}</span>}
                  </span>
                </li>
              )
            })}
          </ul>
          {remote.error && <p role="alert" className="border-t px-3 py-2 text-xs text-destructive">{remote.error}</p>}
          {!q && recent.length > 0 && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                clearRecent()
                setRecent([])
              }}
              className="w-full border-t px-3 py-2 text-left text-xs text-muted-foreground hover:bg-accent"
            >
              Clear recent searches
            </button>
          )}
          {q.length >= 3 && !remote.loading && !coords && options.length === 0 && !remote.error && (
            <p className="px-3 py-3 text-sm text-muted-foreground">No places match “{q}”.</p>
          )}
          {q && (
            <p className="border-t px-3 py-1.5 text-[0.7rem] text-muted-foreground">
              Press Enter to show all matches · Map results: OpenStreetMap via Photon
            </p>
          )}
        </div>
      )}
    </div>
  )
}
