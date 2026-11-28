import { useEffect, useMemo, useRef, useState } from "react"
import { Circle, Copy, Eye, EyeOff, Globe2, LoaderCircle, Lock, MapPin, Pencil, Pentagon, RectangleHorizontal, Ruler, Scan, Spline, SquareDashed, Target, Trash2, Undo2, X } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { fieldClass } from "@/components/admin/shared"
import { EMPTY } from "../lib/engine"
import { circleGeometry, closeRing, distanceBetween, formatArea, formatDistance, measureGeometry, overlap, pathLength, placesInside, placesWithin, rectangleGeometry, ringArea } from "../lib/geo"
import { useMapWorkspace } from "../MapContext"
import { useConfirm } from "../ConfirmDialog"

const DRAW_TOOLS = [
  { id: "point", label: "Point", icon: MapPin },
  { id: "line", label: "Line", icon: Spline },
  { id: "polygon", label: "Polygon", icon: Pentagon },
  { id: "rectangle", label: "Rectangle", icon: RectangleHorizontal },
  { id: "circle", label: "Circle", icon: Circle },
]
const MEASURE_TOOLS = [
  { id: "measure-distance", label: "Distance", icon: Ruler },
  { id: "measure-area", label: "Area", icon: SquareDashed },
  { id: "radius", label: "Radius search", icon: Target },
]
const COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]

const pt = (lng, lat) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties: {} })
const fc = (features) => ({ type: "FeatureCollection", features })

/** The in-progress shape as map features: the shape, plus its corners as handles. */
function sketchFeatures(kind, vertices, hover) {
  const pts = hover ? [...vertices, hover] : vertices
  const handles = vertices.map(([x, y], i) => ({ ...pt(x, y), properties: { index: i } }))
  if (!pts.length) return EMPTY
  if (kind === "rectangle" && pts.length >= 2) {
    const g = rectangleGeometry({ lng: pts[0][0], lat: pts[0][1] }, { lng: pts[1][0], lat: pts[1][1] })
    return fc([{ type: "Feature", geometry: g, properties: {} }, ...handles])
  }
  if ((kind === "circle" || kind === "radius") && pts.length >= 2) {
    const r = distanceBetween({ lng: pts[0][0], lat: pts[0][1] }, { lng: pts[1][0], lat: pts[1][1] })
    return fc([{ type: "Feature", geometry: circleGeometry({ lng: pts[0][0], lat: pts[0][1] }, r), properties: {} }, { type: "Feature", geometry: { type: "LineString", coordinates: [pts[0], pts[1]] }, properties: {} }, ...handles])
  }
  const area = kind === "polygon" || kind === "measure-area"
  const shapes = []
  if (pts.length >= 2) shapes.push({ type: "Feature", geometry: { type: "LineString", coordinates: area && pts.length >= 3 ? closeRing(pts) : pts }, properties: {} })
  if (area && pts.length >= 3) shapes.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [closeRing(pts)] }, properties: {} })
  return fc([...shapes, ...handles])
}

/** The finished geometry for a tool and its vertices. */
function finish(kind, v) {
  if (kind === "point") return { shape: "point", geometry: { type: "Point", coordinates: v[0] } }
  if (kind === "line" || kind === "measure-distance") return v.length >= 2 ? { shape: "line", geometry: { type: "LineString", coordinates: v } } : null
  if (kind === "polygon" || kind === "measure-area") return v.length >= 3 ? { shape: "polygon", geometry: { type: "Polygon", coordinates: [closeRing(v)] } } : null
  if (kind === "rectangle") return v.length >= 2 ? { shape: "rectangle", geometry: rectangleGeometry({ lng: v[0][0], lat: v[0][1] }, { lng: v[1][0], lat: v[1][1] }) } : null
  if (kind === "circle" || kind === "radius") {
    if (v.length < 2) return null
    const center = { lng: v[0][0], lat: v[0][1] }
    const radius = distanceBetween(center, { lng: v[1][0], lat: v[1][1] })
    return { shape: "circle", radius, center, geometry: circleGeometry(center, radius) }
  }
  return null
}

const summary = (item, units) => {
  const m = measureGeometry(item.drawing.geometry)
  if (item.drawing.shape === "circle" && item.drawing.radius) return `Radius ${formatDistance(item.drawing.radius, units)} · ${formatArea(m.area, units)}`
  if (m.area != null) return formatArea(m.area, units)
  if (m.length != null) return formatDistance(m.length, units)
  return "Point"
}

/** Draw shapes, measure, and ask geographic questions of them. */
export function DrawPanel() {
  const ws = useMapWorkspace()
  const { map, setTool, setSketch, setAnalysis, units, setUnits, drawings, loadItems, locations, fitGeometry, hiddenDrawings, setHiddenDrawings, select, pendingTool, setPendingTool, setFilters, setOrigin, setPanel } = ws
  const [kind, setKind] = useState(null)
  const [vertices, setVertices] = useState([])
  const [hover, setHover] = useState(null)
  const [done, setDone] = useState(null) // finished shape awaiting save: { shape, geometry, radius?, center?, measureOnly }
  const [form, setForm] = useState({ name: "", color: COLORS[0], fillOpacity: 0.2 })
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(null) // { item, geometry }
  const [overlapPick, setOverlapPick] = useState(null) // { a: item, b?: item, result }
  const [confirm, confirmDialog] = useConfirm()
  const vRef = useRef(vertices)
  vRef.current = vertices

  const cancel = () => {
    setKind(null)
    setVertices([])
    setHover(null)
    setTool(null)
    setSketch(EMPTY)
  }

  const complete = (k = kind, v = vRef.current) => {
    // A double-click to finish also lands two clicks on the same spot: drop repeated corners.
    const corners = v.filter((p, i) => i === 0 || Math.abs(p[0] - v[i - 1][0]) > 1e-7 || Math.abs(p[1] - v[i - 1][1]) > 1e-7)
    const result = finish(k, corners)
    if (!result) return toast.info(k.includes("area") || k === "polygon" ? "An area needs at least three corners." : "Add another point first.")
    setTool(null)
    setKind(null)
    setHover(null)
    setDone({ ...result, measureOnly: k.startsWith("measure") || k === "radius", tool: k })
    setForm((f) => ({ ...f, name: "" }))
  }

  const start = (k, first = null) => {
    setDone(null)
    setEditing(null)
    setAnalysis(EMPTY)
    setKind(k)
    const initial = first ? [first] : []
    setVertices(initial)
    setTool({
      id: `draw-${k}`,
      cursor: "crosshair",
      onClick: (e) => {
        const p = [e.lngLat.lng, e.lngLat.lat]
        const next = [...vRef.current, p]
        setVertices(next)
        if (k === "point") complete(k, next)
        else if (["rectangle", "circle", "radius"].includes(k) && next.length === 2) complete(k, next)
      },
      onMove: (e) => setHover([e.lngLat.lng, e.lngLat.lat]),
      onDoubleClick: () => ["line", "polygon", "measure-distance", "measure-area"].includes(k) && complete(k, vRef.current),
    })
  }

  // "Measure from here" in the right-click menu.
  useEffect(() => {
    if (pendingTool?.id === "measure-distance") {
      start("measure-distance", [pendingTool.start.lng, pendingTool.start.lat])
      setPendingTool(null)
    }
  }, [pendingTool]) // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard: Enter finishes, Backspace removes the last corner, Escape cancels.
  useEffect(() => {
    if (!kind) return
    const onKey = (e) => {
      if (e.target.closest?.("input, textarea, select")) return
      if (e.key === "Escape") cancel()
      else if (e.key === "Enter") complete()
      else if (e.key === "Backspace") setVertices((v) => v.slice(0, -1))
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }) // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the panel ends any drawing in progress.
  useEffect(() => () => {
    setTool(null)
    setSketch(EMPTY)
    setAnalysis(EMPTY)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Show the sketch (in progress, finished, or being edited).
  useEffect(() => {
    if (kind) setSketch(sketchFeatures(kind, vertices, hover))
    else if (done) setSketch(fc([{ type: "Feature", geometry: done.geometry, properties: {} }]))
    else if (editing) setSketch(fc([{ type: "Feature", geometry: editing.geometry, properties: {} }, ...editableCorners(editing.geometry).map(([x, y], i) => ({ ...pt(x, y), properties: { index: i } }))]))
    else setSketch(EMPTY)
  }, [kind, vertices, hover, done, editing, setSketch])

  // Dragging corners while editing a saved line or polygon.
  useEffect(() => {
    if (!map || !editing) return
    let dragging = null
    const down = (e) => {
      const f = map.queryRenderedFeatures(e.point, { layers: ["sketch-vertex"] })[0]
      if (!f) return
      e.preventDefault()
      dragging = f.properties.index
      map.dragPan.disable()
    }
    const moveCorner = (e) => {
      if (dragging == null) return
      setEditing((ed) => ({ ...ed, geometry: moveVertex(ed.geometry, dragging, [e.lngLat.lng, e.lngLat.lat]) }))
    }
    const up = () => {
      if (dragging == null) return
      dragging = null
      map.dragPan.enable()
    }
    map.on("mousedown", "sketch-vertex", down)
    map.on("touchstart", "sketch-vertex", down)
    map.on("mousemove", moveCorner)
    map.on("touchmove", moveCorner)
    map.on("mouseup", up)
    map.on("touchend", up)
    return () => {
      map.off("mousedown", "sketch-vertex", down)
      map.off("touchstart", "sketch-vertex", down)
      map.off("mousemove", moveCorner)
      map.off("touchmove", moveCorner)
      map.off("mouseup", up)
      map.off("touchend", up)
      map.dragPan.enable()
    }
  }, [map, editing?.item?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Live measurement of the sketch.
  const live = useMemo(() => {
    const pts = hover && kind ? [...vertices, hover] : vertices
    if (!kind || pts.length < 2) return null
    if (kind === "line" || kind === "measure-distance") return `Length ${formatDistance(pathLength(pts), units)}`
    if (kind === "polygon" || kind === "measure-area") return pts.length >= 3 ? `Area ${formatArea(ringArea(closeRing(pts)), units)} · perimeter ${formatDistance(pathLength(closeRing(pts)), units)}` : `Length ${formatDistance(pathLength(pts), units)}`
    if (kind === "rectangle") return `Area ${formatArea(measureGeometry(rectangleGeometry({ lng: pts[0][0], lat: pts[0][1] }, { lng: pts[1][0], lat: pts[1][1] })).area, units)}`
    const r = distanceBetween({ lng: pts[0][0], lat: pts[0][1] }, { lng: pts[1][0], lat: pts[1][1] })
    return `Radius ${formatDistance(r, units)}`
  }, [kind, vertices, hover, units])

  const radiusHits = done?.tool === "radius" && locations ? placesWithin(locations, done.center, done.radius) : null
  const insideHits = done && done.geometry.type === "Polygon" && done.tool !== "radius" && locations ? placesInside(locations, done.geometry) : null

  const saveDone = async (e) => {
    e.preventDefault()
    if (!form.name.trim()) return
    setSaving(true)
    try {
      await mapApi.createItem("drawings", {
        name: form.name.trim(),
        color: form.color,
        drawing: { shape: done.shape, geometry: done.geometry, ...(done.radius && { radius: Math.round(done.radius) }), fillOpacity: form.fillOpacity },
      })
      toast.success("Drawing saved (private)")
      setDone(null)
      loadItems("drawings")
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "Couldn't save the drawing."))
    } finally {
      setSaving(false)
    }
  }

  const act = async (fn, ok) => {
    try {
      await fn()
      if (ok) toast.success(ok)
      loadItems("drawings")
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "That didn't work."))
    }
  }

  const toggleHidden = (item) => {
    if (item.isMine) return act(() => mapApi.updateItem("drawings", item.id, { drawing: { ...item.drawing, hidden: !item.drawing.hidden } }))
    setHiddenDrawings((set) => {
      const next = new Set(set)
      if (next.has(item.id)) next.delete(item.id)
      else next.add(item.id)
      return next
    })
  }

  const runOverlap = (a, b) => {
    const result = overlap(a.drawing.geometry, b.drawing.geometry)
    setOverlapPick({ a, b, result })
    setAnalysis(result?.geometry ? fc([{ type: "Feature", geometry: result.geometry, properties: {} }]) : EMPTY)
    if (result?.geometry) fitGeometry(result.geometry)
  }

  const polygons = drawings.filter((d) => d.drawing.geometry.type === "Polygon")

  return (
    <div className="space-y-4 p-3">
      <section aria-labelledby="draw-tools" className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 id="draw-tools" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Draw
          </h3>
          <div role="group" aria-label="Units" className="flex overflow-hidden rounded-md border text-xs">
            {["metric", "imperial"].map((u) => (
              <button key={u} type="button" aria-pressed={units === u} onClick={() => setUnits(u)} className={cn("px-2 py-0.5", units === u ? "bg-primary text-primary-foreground" : "hover:bg-accent")}>
                {u === "metric" ? "km · m" : "mi · ft"}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-5 gap-1">
          {DRAW_TOOLS.map((t) => (
            <ToolButton key={t.id} tool={t} active={kind === t.id} onClick={() => (kind === t.id ? cancel() : start(t.id))} />
          ))}
        </div>
        <h3 className="pt-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Measure and search</h3>
        <div className="grid grid-cols-3 gap-1">
          {MEASURE_TOOLS.map((t) => (
            <ToolButton key={t.id} tool={t} active={kind === t.id} onClick={() => (kind === t.id ? cancel() : start(t.id))} />
          ))}
        </div>
      </section>

      {kind && (
        <div role="status" className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
          <p>
            {kind === "point" && "Click the map to place the point."}
            {["line", "polygon", "measure-distance", "measure-area"].includes(kind) && "Click to add corners. Double-click or press Enter to finish; Backspace removes the last corner."}
            {kind === "rectangle" && "Click one corner, then the opposite corner."}
            {(kind === "circle" || kind === "radius") && "Click the centre, then click again to set the radius."}
          </p>
          {live && <p className="font-medium tabular-nums">{live}</p>}
          <div className="flex gap-2">
            {["line", "polygon", "measure-distance", "measure-area"].includes(kind) && (
              <Button size="sm" onClick={() => complete()} disabled={vertices.length < 2}>
                Finish
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setVertices((v) => v.slice(0, -1))} disabled={!vertices.length}>
              <Undo2 data-icon="inline-start" />
              Undo corner
            </Button>
            <Button size="sm" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {done && (
        <section aria-label="Result" className="space-y-3 rounded-lg border p-3">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
            {(() => {
              const m = measureGeometry(done.geometry)
              return (
                <>
                  {done.radius != null && (<><dt className="text-muted-foreground">Radius</dt><dd>{formatDistance(done.radius, units)}</dd></>)}
                  {m.length != null && (<><dt className="text-muted-foreground">Length</dt><dd>{formatDistance(m.length, units)}</dd></>)}
                  {m.area != null && (<><dt className="text-muted-foreground">Area</dt><dd>{formatArea(m.area, units)}</dd></>)}
                  {m.perimeter != null && done.shape !== "circle" && (<><dt className="text-muted-foreground">Perimeter</dt><dd>{formatDistance(m.perimeter, units)}</dd></>)}
                </>
              )
            })()}
          </dl>

          {radiusHits && (
            <div className="text-sm">
              <p className="font-medium">{radiusHits.length} workspace place{radiusHits.length === 1 ? "" : "s"} within {formatDistance(done.radius, units)}</p>
              <ul className="mt-1 max-h-40 divide-y overflow-y-auto rounded border">
                {radiusHits.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="flex w-full justify-between gap-2 px-2 py-1 text-left hover:bg-accent" onClick={() => select({ type: "location", ...p }, { fly: true })}>
                      <span className="truncate">{p.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatDistance(p.distance, units)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => {
                  setOrigin(done.center)
                  setFilters((f) => ({ ...f, maxKm: done.radius / 1000, sort: "distance" }))
                  setPanel("explore")
                }}
              >
                Show them in Explore
              </Button>
            </div>
          )}
          {insideHits && (
            <p className="text-sm">
              {insideHits.length} workspace place{insideHits.length === 1 ? "" : "s"} inside this shape.
            </p>
          )}

          <form onSubmit={saveDone} className="space-y-2">
            <div>
              <label htmlFor="drawing-name" className="mb-1 block text-sm font-medium">
                Save as a drawing
              </label>
              <input id="drawing-name" className={fieldClass} placeholder="Name" maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <ColorPicker value={form.color} onChange={(color) => setForm({ ...form, color })} />
            {done.geometry.type === "Polygon" && (
              <div>
                <label htmlFor="drawing-opacity" className="mb-1 block text-xs text-muted-foreground">
                  Fill {Math.round(form.fillOpacity * 100)}%
                </label>
                <input id="drawing-opacity" type="range" min="0" max="0.8" step="0.05" value={form.fillOpacity} onChange={(e) => setForm({ ...form, fillOpacity: Number(e.target.value) })} className="w-full" />
              </div>
            )}
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={!form.name.trim() || saving}>
                {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
                Save
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDone(null)}>
                {done.measureOnly ? "Close" : "Discard"}
              </Button>
            </div>
          </form>
        </section>
      )}

      {editing && (
        <div role="status" className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
          <p>Drag the corners of “{editing.item.name}” on the map.</p>
          <p className="font-medium tabular-nums">{summary({ drawing: { ...editing.item.drawing, geometry: editing.geometry } }, units)}</p>
          <div className="flex gap-2">
            <Button
              size="sm"
              onClick={() =>
                act(() => mapApi.updateItem("drawings", editing.item.id, { drawing: { ...editing.item.drawing, geometry: editing.geometry } }), "Shape saved").then(() => setEditing(null))
              }
            >
              Save shape
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {overlapPick && (
        <div className="space-y-1 rounded-lg border p-3 text-sm">
          <div className="flex items-start justify-between gap-2">
            <p className="font-medium">Overlap: {overlapPick.a.name}</p>
            <Button variant="ghost" size="icon-sm" aria-label="Close overlap" onClick={() => { setOverlapPick(null); setAnalysis(EMPTY) }}>
              <X />
            </Button>
          </div>
          {!overlapPick.b ? (
            <>
              <label htmlFor="overlap-with" className="block text-xs text-muted-foreground">
                Compare with
              </label>
              <select id="overlap-with" className={fieldClass} defaultValue="" onChange={(e) => runOverlap(overlapPick.a, polygons.find((p) => p.id === e.target.value))}>
                <option value="" disabled>
                  Choose an area…
                </option>
                {polygons.filter((p) => p.id !== overlapPick.a.id).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </>
          ) : overlapPick.result?.area ? (
            <p>
              {overlapPick.b.name}: they share {formatArea(overlapPick.result.area, units)} — {Math.round(overlapPick.result.shareOfA * 100)}% of the first, {Math.round(overlapPick.result.shareOfB * 100)}% of the second (red on the map).
            </p>
          ) : (
            <p>
              {overlapPick.a.name} and {overlapPick.b.name} don't overlap.
            </p>
          )}
        </div>
      )}

      <section aria-labelledby="drawings-list" className="space-y-2">
        <h3 id="drawings-list" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Drawings ({drawings.length})
        </h3>
        {drawings.length === 0 && <p className="text-sm text-muted-foreground">Nothing drawn yet. Pick a tool above.</p>}
        <ul className="divide-y rounded-lg border">
          {drawings.map((item) => {
            const hidden = item.drawing.hidden || hiddenDrawings.has(item.id)
            const inside = item.drawing.geometry.type === "Polygon" && locations ? placesInside(locations, item.drawing.geometry).length : null
            return (
              <li key={item.id} className="space-y-1 p-2">
                <div className="flex items-start gap-2">
                  <span className="mt-1 size-3 shrink-0 rounded-sm" style={{ background: item.color }} aria-hidden="true" />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { fitGeometry(item.drawing.geometry); select({ type: "drawing", ...item }) }}>
                    <span className={cn("block truncate text-sm font-medium", hidden && "text-muted-foreground")}>{item.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {item.drawing.shape} · {summary(item, units)}
                      {inside != null && ` · ${inside} place${inside === 1 ? "" : "s"} inside`}
                      {!item.isMine && ` · by ${item.owner?.name || "someone"}`}
                    </span>
                  </button>
                  {item.visibility === "workspace" ? <Globe2 className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-label="Shared with the workspace" /> : <Lock className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-label="Private" />}
                </div>
                <div className="flex flex-wrap gap-0.5">
                  <IconAction label={hidden ? "Show" : "Hide"} icon={hidden ? EyeOff : Eye} onClick={() => toggleHidden(item)} />
                  <IconAction label="Zoom to" icon={Scan} onClick={() => fitGeometry(item.drawing.geometry)} />
                  <IconAction label="Duplicate" icon={Copy} onClick={() => act(() => mapApi.copyItem("drawings", item.id), "Copy saved")} />
                  {item.drawing.geometry.type === "Polygon" && <IconAction label="Overlap with…" icon={SquareDashed} onClick={() => setOverlapPick({ a: item })} />}
                  {item.isMine && (
                    <>
                      {["line", "polygon"].includes(item.drawing.shape) && <IconAction label="Edit shape" icon={Pencil} onClick={() => { setEditing({ item, geometry: item.drawing.geometry }); fitGeometry(item.drawing.geometry) }} />}
                      <StyleEditor item={item} onSave={(patch) => act(() => mapApi.updateItem("drawings", item.id, patch), "Drawing updated")} />
                      <IconAction
                        label={item.visibility === "workspace" ? "Make private" : "Share with workspace"}
                        icon={item.visibility === "workspace" ? Lock : Globe2}
                        onClick={() => act(() => mapApi.updateItem("drawings", item.id, { visibility: item.visibility === "workspace" ? "private" : "workspace" }), item.visibility === "workspace" ? "Now private" : "Shared with the workspace")}
                      />
                      <IconAction label="Delete" icon={Trash2} danger onClick={async () => (await confirm({ title: `Delete “${item.name}”?`, description: item.visibility === "workspace" ? "It's shared, so it disappears for everyone in the workspace too." : "This can't be undone." })) && act(() => mapApi.deleteItem("drawings", item.id), "Drawing deleted")} />
                    </>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      </section>
      {confirmDialog}
    </div>
  )
}

/** Corners that can be dragged: a line's points, a polygon's ring without its repeated last point. */
function editableCorners(g) {
  if (g.type === "LineString") return g.coordinates
  if (g.type === "Polygon") return g.coordinates[0].slice(0, -1)
  return []
}

function moveVertex(g, index, p) {
  if (g.type === "LineString") return { ...g, coordinates: g.coordinates.map((c, i) => (i === index ? p : c)) }
  const ring = g.coordinates[0].slice(0, -1).map((c, i) => (i === index ? p : c))
  return { ...g, coordinates: [closeRing(ring)] }
}

function ToolButton({ tool, active, onClick }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex flex-col items-center gap-0.5 rounded-lg border px-1 py-1.5 text-[0.7rem] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
        active && "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
      )}
    >
      <tool.icon className="size-4" aria-hidden="true" />
      {tool.label}
    </button>
  )
}

function IconAction({ label, icon: Icon, onClick, danger }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={onClick} className={danger ? "text-destructive" : undefined}>
      <Icon />
    </Button>
  )
}

function ColorPicker({ value, onChange }) {
  return (
    <div role="radiogroup" aria-label="Colour" className="flex gap-1.5">
      {COLORS.map((c, i) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={`Colour ${i + 1}`}
          onClick={() => onChange(c)}
          className={cn("size-6 rounded-full border-2 border-background outline-none ring-offset-1 focus-visible:ring-2 focus-visible:ring-ring", value === c && "ring-2 ring-foreground")}
          style={{ background: c }}
        />
      ))}
    </div>
  )
}

function StyleEditor({ item, onSave }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(item.name)
  const [color, setColor] = useState(item.color)
  const [fill, setFill] = useState(item.drawing.fillOpacity ?? 0.2)
  if (!open) return <IconAction label="Rename and style" icon={Pencil} onClick={() => setOpen(true)} />
  return (
    <form
      className="w-full space-y-2 rounded-md border p-2"
      onSubmit={(e) => {
        e.preventDefault()
        onSave({ name: name.trim() || item.name, color, drawing: { ...item.drawing, fillOpacity: fill } })
        setOpen(false)
      }}
    >
      <label htmlFor={`name-${item.id}`} className="sr-only">
        Name
      </label>
      <input id={`name-${item.id}`} className={fieldClass} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      <ColorPicker value={color} onChange={setColor} />
      {item.drawing.geometry.type === "Polygon" && (
        <div>
          <label htmlFor={`fill-${item.id}`} className="block text-xs text-muted-foreground">
            Fill {Math.round(fill * 100)}%
          </label>
          <input id={`fill-${item.id}`} type="range" min="0" max="0.8" step="0.05" value={fill} onChange={(e) => setFill(Number(e.target.value))} className="w-full" />
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm">
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
