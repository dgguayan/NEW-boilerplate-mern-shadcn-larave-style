import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { DateTime } from "luxon"
import { toast } from "sonner"

import { categoryColor, categoryOf } from "./lib/categories"
import { formatDistance, formatDuration } from "./lib/geo"
import { useMapWorkspace } from "./MapContext"

const NICE = [1, 2, 5]
/** A round distance close to `metres`: 1, 2, 5, 10, 20, 50… */
function niceDistance(metres) {
  const p = 10 ** Math.floor(Math.log10(metres))
  return NICE.map((n) => n * p).reduce((best, v) => (v <= metres ? v : best), p)
}
const FEET = 0.3048

/**
 * The printable page: a snapshot of the map with title, notes, north arrow, scale bar, legend,
 * the places in view and the route's steps, and the map's attribution. It shows only in print
 * (the browser's "Save as PDF" makes a PDF of it) and closes itself when printing ends.
 */
export function PrintSheet() {
  const { printing: opts, setPrinting, mapRef, filtered, directions, units } = useMapWorkspace()
  const [snapshot, setSnapshot] = useState(null) // { image, bearing, metresPerPx, width, bounds, attribution }

  // Capture the map once, as it is now.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return setPrinting(null)
    let done = false
    const capture = () => {
      if (done) return
      done = true
      try {
        const canvas = map.getCanvas()
        const c = map.getCenter()
        const b = map.getBounds()
        setSnapshot({
          image: canvas.toDataURL("image/png"),
          bearing: map.getBearing(),
          // metres per CSS pixel at the center (web mercator, 512 px tiles)
          metresPerPx: (40075016.686 * Math.cos((c.lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom()),
          width: canvas.clientWidth,
          bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
          pitched: map.getPitch() > 5,
          attribution: document.querySelector(".maplibregl-ctrl-attrib-inner")?.innerText?.replace(/\s+/g, " ").trim() || "© OpenStreetMap contributors",
        })
      } catch {
        toast.error("The map couldn't be captured for printing (a map layer doesn't allow it).")
        setPrinting(null)
      }
    }
    map.once("render", capture)
    map.triggerRepaint()
    const fallback = setTimeout(capture, 1500) // a map that's idle may not render again
    return () => clearTimeout(fallback)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Print once the image is in the page; close when the dialog closes.
  useEffect(() => {
    if (!snapshot) return
    document.body.classList.add("map-printing")
    const style = document.createElement("style")
    style.textContent = `@page { size: ${opts.paper} ${opts.orientation}; margin: 12mm; }`
    document.head.appendChild(style)
    const end = () => setPrinting(null)
    window.addEventListener("afterprint", end)
    // Browsers that never send "afterprint": close on the next click or key press after the dialog.
    const nudge = () => setTimeout(() => {
      window.addEventListener("pointerdown", end, { once: true })
      window.addEventListener("keydown", end, { once: true })
    }, 500)
    const timer = setTimeout(() => {
      window.print()
      nudge()
    }, 300)
    return () => {
      clearTimeout(timer)
      window.removeEventListener("afterprint", end)
      window.removeEventListener("pointerdown", end)
      window.removeEventListener("keydown", end)
      document.body.classList.remove("map-printing")
      style.remove()
    }
  }, [snapshot]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!snapshot) return null

  // Scale bar: a round distance about a fifth of the map's width (approximate when tilted).
  const mapWidthM = snapshot.metresPerPx * snapshot.width
  const imperial = units === "imperial"
  const target = mapWidthM / 5
  const barM = imperial ? (target > 1609 ? niceDistance(target / 1609.344) * 1609.344 : niceDistance(target / FEET) * FEET) : niceDistance(target)
  const barPct = (barM / mapWidthM) * 100

  const [w, s, e, n] = snapshot.bounds
  const visible = filtered.filter((l) => l.lng >= w && l.lng <= e && l.lat >= s && l.lat <= n)
  const inView = opts.places ? visible.slice(0, 60) : []
  const categories = [...new Set(visible.map((l) => l.category))]
  const route = opts.route && directions.result?.routes[directions.active]
  const steps = route ? route.legs.flatMap((l) => l.steps).slice(0, 80) : []

  return createPortal(
    <div className="map-print-sheet" aria-hidden="true">
      <header className="mps-head">
        <div>
          <h1>{opts.title || "Map"}</h1>
          {opts.notes && <p className="mps-notes">{opts.notes}</p>}
        </div>
        <p className="mps-date">{DateTime.now().toFormat("DDD, t")}</p>
      </header>
      <figure className="mps-figure">
        <img src={snapshot.image} alt="" />
        <div className="mps-north" style={{ transform: `rotate(${-snapshot.bearing}deg)` }}>
          <svg viewBox="0 0 24 32" width="22" height="30">
            <path d="M12 2 L20 28 L12 22 L4 28 Z" fill="#111" />
            <text x="12" y="31" textAnchor="middle" fontSize="7" fontWeight="700" fill="#111">N</text>
          </svg>
        </div>
        <div className="mps-scale">
          <div className="mps-bar" style={{ width: `${barPct}%` }} />
          <span>
            {formatDistance(barM, units)}
            {snapshot.pitched && " (at the center; the view is tilted)"}
          </span>
        </div>
      </figure>
      <p className="mps-attrib">{snapshot.attribution}</p>

      {(opts.legend && categories.length > 0) || inView.length > 0 || steps.length > 0 ? (
        <div className="mps-columns">
          {opts.legend && categories.length > 0 && (
            <section>
              <h2>Legend</h2>
              <ul className="mps-legend">
                {categories.map((c) => (
                  <li key={c}>
                    <span style={{ background: categoryColor(c) }} />
                    {categoryOf(c).label}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {inView.length > 0 && (
            <section>
              <h2>Places in view ({inView.length}{inView.length === 60 ? "+" : ""})</h2>
              <ol className="mps-list">
                {inView.map((l) => (
                  <li key={l.id}>
                    <strong>{l.name}</strong>
                    {l.address && ` · ${l.address}`}
                    <span className="mps-muted"> · {categoryOf(l.category).label}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {steps.length > 0 && (
            <section>
              <h2>
                Route · {formatDistance(route.distance, units)} · about {formatDuration(route.duration)} (typical speeds, no live traffic)
              </h2>
              <ol className="mps-list">
                {steps.map((st, i) => (
                  <li key={i}>
                    {st.text}
                    {st.distance > 0 && <span className="mps-muted"> · {formatDistance(st.distance, units)}</span>}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      ) : null}
    </div>,
    document.body
  )
}
