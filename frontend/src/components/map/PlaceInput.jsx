import { useEffect, useId, useMemo, useState } from "react"
import { MapPin } from "lucide-react"

import * as mapApi from "@/api/map.api"
import { cn } from "@/lib/utils"
import { categoryOf } from "./lib/categories"
import { formatCoords, parseCoordinates } from "./lib/geo"
import { useMapWorkspace } from "./MapContext"

/**
 * A text field that picks a place: workspace locations first, then OpenStreetMap results,
 * or typed coordinates. Calls onPick({ lng, lat, name, locationId? }).
 */
export function PlaceInput({ id, label, value, onPick, placeholder }) {
  const { locations, center } = useMapWorkspace()
  const [text, setText] = useState(value?.name || "")
  const [open, setOpen] = useState(false)
  const [remote, setRemote] = useState([])
  const [active, setActive] = useState(-1)
  const listId = useId()

  useEffect(() => setText(value?.name || ""), [value?.name, value?.lng, value?.lat])

  const q = text.trim()
  const coords = parseCoordinates(q)
  useEffect(() => {
    if (!open || q.length < 3 || coords || q === value?.name) return setRemote([])
    const controller = new AbortController()
    const timer = setTimeout(() => {
      mapApi
        .search({ q, lat: center.lat.toFixed(4), lng: center.lng.toFixed(4), limit: 5 }, controller.signal)
        .then((res) => setRemote(res.data.data.results))
        .catch(() => {})
    }, 350)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [q, open]) // eslint-disable-line react-hooks/exhaustive-deps

  const options = useMemo(() => {
    if (!q || q === value?.name) return []
    const lower = q.toLocaleLowerCase()
    const list = []
    if (coords) list.push({ key: "c", label: formatCoords(coords.lng, coords.lat), detail: "Coordinates", place: { ...coords, name: formatCoords(coords.lng, coords.lat) } })
    for (const l of (locations || []).filter((l) => l.name.toLocaleLowerCase().includes(lower)).slice(0, 4)) {
      list.push({ key: l.id, label: l.name, detail: categoryOf(l.category).label, place: { lng: l.lng, lat: l.lat, name: l.name, locationId: l.id } })
    }
    for (const r of remote) list.push({ key: r.id, label: r.name, detail: r.address, place: { lng: r.lng, lat: r.lat, name: r.name } })
    return list
  }, [q, coords, locations, remote, value?.name])

  const pick = (o) => {
    setOpen(false)
    setText(o.place.name)
    onPick(o.place)
  }

  return (
    <div className="relative min-w-0 flex-1">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        id={id}
        role="combobox"
        aria-expanded={open && options.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        placeholder={placeholder}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setOpen(true)
          setActive(-1)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault()
            setActive((i) => Math.min(options.length - 1, i + 1))
          } else if (e.key === "ArrowUp") {
            e.preventDefault()
            setActive((i) => Math.max(-1, i - 1))
          } else if (e.key === "Enter" && options.length) {
            e.preventDefault()
            pick(options[Math.max(0, active)])
          } else if (e.key === "Escape") setOpen(false)
        }}
        className="h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
      />
      {open && options.length > 0 && (
        <ul id={listId} role="listbox" className="absolute top-full right-0 left-0 z-30 mt-1 max-h-64 overflow-y-auto rounded-lg border bg-popover py-1 text-popover-foreground shadow-lg">
          {options.map((o, i) => (
            <li
              key={o.key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(o)}
              className={cn("flex cursor-pointer items-start gap-2 px-2.5 py-1.5 text-sm", i === active && "bg-accent")}
            >
              <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate">{o.label}</span>
                {o.detail && <span className="block truncate text-xs text-muted-foreground">{o.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
