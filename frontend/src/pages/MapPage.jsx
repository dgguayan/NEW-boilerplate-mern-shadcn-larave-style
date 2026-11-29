import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { useTheme } from "next-themes"
import maplibregl from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { cn } from "@/lib/utils"
import { MapContext, loadPrefs, savePrefs } from "@/components/map/MapContext"
import { basemapById } from "@/components/map/lib/basemaps"
import { categoryOf, markerImageId } from "@/components/map/lib/categories"
import { EMPTY, installLayers, prepareMarkerImages, setBoundaries, setBuildings3d, setData, setTerrain3d, setVisible, syncOverlays } from "@/components/map/lib/engine"
import { boundsOf, circleGeometry, distanceBetween, formatDistance, placesInside, positionsOf } from "@/components/map/lib/geo"
import { DATA_LAYERS, MAP_LAYERS } from "@/components/map/lib/overlays"
import { readMapUrl, writeMapUrl } from "@/components/map/lib/url-state"
import { installOfflineProtocol, loadAreas, transformRequest, useOnline } from "@/components/map/lib/offline"
import { useLiveSharing } from "@/components/map/useLiveSharing"
import { LiveBanner } from "@/components/map/LiveBanner"
import { PrintSheet } from "@/components/map/PrintSheet"
import { MapSidebar } from "@/components/map/MapSidebar"
import { MapControls } from "@/components/map/MapControls"
import { DetailsCard } from "@/components/map/DetailsCard"
import { ContextMenu } from "@/components/map/ContextMenu"
import { LocationForm } from "@/components/map/LocationForm"

const NYC = { lng: -73.98, lat: 40.735, zoom: 11 }

const defaultLayers = () =>
  Object.fromEntries([
    ...DATA_LAYERS.map((l) => [l.id, { on: Boolean(l.defaultOn), opacity: 1 }]),
    ...MAP_LAYERS.map((l) => [l.id, { on: l.id === "boundaries", opacity: l.defaultOpacity ?? 1 }]),
  ])

const safeDecode = (text) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** A shared route link: ?trip=mode|roundTrip|lng,lat,name;lng,lat,name… */
function readTrip(value) {
  if (!value) return {}
  const [mode, round, list] = value.split("|")
  const stops = (list || "")
    .split(";")
    .map((s) => s.split(","))
    .map(([lng, lat, ...name]) => ({ lng: Number(lng), lat: Number(lat), name: safeDecode(name.join(",")) || "Stop" }))
    .filter((s) => Number.isFinite(s.lng) && Number.isFinite(s.lat) && Math.abs(s.lat) <= 90 && Math.abs(s.lng) <= 180)
    .slice(0, 25)
  if (stops.length < 2 || !["car", "bike", "foot"].includes(mode)) return {}
  return { mode, roundTrip: round === "1", stops }
}

const toPoint = (lng, lat, props) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties: props })

/** Coordinates under the pointer; keeps its own state so moving the mouse doesn't re-render the page. */
function CursorReadout({ map }) {
  const [cursor, setCursor] = useState(null)
  useEffect(() => {
    if (!map) return
    const move = (e) => setCursor({ lng: e.lngLat.lng, lat: e.lngLat.lat })
    const out = () => setCursor(null)
    map.on("mousemove", move)
    map.on("mouseout", out)
    return () => {
      map.off("mousemove", move)
      map.off("mouseout", out)
    }
  }, [map])
  if (!cursor) return null
  return (
    <p className="pointer-events-none absolute bottom-1 left-28 z-[1] hidden rounded bg-background/80 px-1.5 py-0.5 text-[0.7rem] tabular-nums text-muted-foreground sm:block" aria-hidden="true">
      {cursor.lat.toFixed(5)}, {cursor.lng.toFixed(5)}
    </p>
  )
}

/** /map — a workspace for exploring, searching, routing, drawing, measuring and saving places. */
export default function MapPage() {
  const { resolvedTheme } = useTheme()
  const dark = resolvedTheme === "dark"
  const [searchParams, setSearchParams] = useSearchParams()
  const [initial] = useState(() => ({ url: readMapUrl(searchParams), prefs: loadPrefs() }))

  /* ── Preferences ─────────────────────────────────────── */
  const [units, setUnits] = useState(initial.prefs.units === "imperial" ? "imperial" : "metric")
  const [basemap, setBasemap] = useState(initial.url.style || initial.prefs.basemap || (dark ? "dark" : "streets"))
  const [globe, setGlobe] = useState(false)
  const [terrain3d, setTerrain3dOn] = useState(false)
  const [layers, setLayers] = useState(() => {
    const base = defaultLayers()
    if (initial.url.layers) for (const id of Object.keys(base)) base[id].on = initial.url.layers.includes(id)
    return base
  })
  const [layerOrder, setLayerOrder] = useState(MAP_LAYERS.filter((l) => l.kind !== "style").map((l) => l.id))
  const [panel, setPanel] = useState(initial.url.panel || "explore")
  const [sidebarOpen, setSidebarOpen] = useState(initial.prefs.sidebarOpen !== false)
  useEffect(() => savePrefs({ units, basemap, sidebarOpen }), [units, basemap, sidebarOpen])

  /* ── Data ────────────────────────────────────────────── */
  const [locations, setLocations] = useState(null)
  const [canManage, setCanManage] = useState(false)
  const [collections, setCollections] = useState([])
  const [routes, setRoutes] = useState([])
  const [drawings, setDrawings] = useState([])
  const [loadError, setLoadError] = useState(null)

  const loadLocations = useCallback(async () => {
    try {
      const res = await mapApi.getLocations()
      setLocations(res.data.data.locations)
      setCanManage(res.data.data.canManage)
      setLoadError(null)
    } catch (err) {
      setLoadError(mapApi.errorMessage(err, "Couldn't load workspace locations."))
      setLocations((prev) => prev || [])
    }
  }, [])
  const loadItems = useCallback(async (kind) => {
    const setters = { collections: setCollections, routes: setRoutes, drawings: setDrawings }
    try {
      const res = await mapApi.listItems(kind)
      setters[kind](res.data.data.items)
    } catch (err) {
      toast.error(mapApi.errorMessage(err, `Couldn't load your ${kind}.`))
    }
  }, [])
  useEffect(() => {
    loadLocations()
    for (const kind of ["collections", "routes", "drawings"]) loadItems(kind)
  }, [loadLocations, loadItems])

  /* ── Selection, search results, pins ─────────────────── */
  const [selected, setSelected] = useState(null) // { type: 'location'|'result'|'pin'|'saved'|'drawing', id, ... }
  const [results, setResults] = useState([]) // external search results shown as pins
  const [pins, setPins] = useState([]) // dropped pins not saved yet
  const [hoverId, setHoverId] = useState(null)

  /* ── Explore filters (shared by the list and the map) ─ */
  const [filters, setFilters] = useState({ q: "", categories: initial.url.cat || [], maxKm: null, area: "any", sort: "name" })
  const [appliedBounds, setAppliedBounds] = useState(null) // [w, s, e, n] after "Search this area"
  const [viewMoved, setViewMoved] = useState(false)
  const [center, setCenter] = useState(initial.url.view || NYC)

  /* ── Directions, tools, analysis, location ───────────── */
  const [directions, setDirections] = useState(() => ({
    stops: [null, null],
    mode: "car",
    roundTrip: false,
    optimize: false,
    alternatives: true,
    result: null,
    active: 0,
    loading: false,
    error: null,
    savedId: null,
    ...readTrip(searchParams.get("trip")),
  }))
  const directionsRef = useRef(directions)
  directionsRef.current = directions
  const [tool, setTool] = useState(null) // { id, onClick, onMove?, cursor }
  const [sketch, setSketch] = useState(EMPTY)
  const [analysis, setAnalysis] = useState(EMPTY)
  const [me, setMe] = useState(null) // { lng, lat, accuracy, at, live }
  const liveSharing = useLiveSharing({
    onPosition: (pos) => setMe({ lng: pos.coords.longitude, lat: pos.coords.latitude, accuracy: pos.coords.accuracy, at: new Date(pos.timestamp), live: true }),
  })
  const [origin, setOrigin] = useState(null) // a point chosen for "near here", instead of you or the map centre
  const [editLocation, setEditLocation] = useState(null) // { location } to edit, { prefill } to add
  const [pendingTool, setPendingTool] = useState(null) // a tool to start when its panel opens
  const [contextMenu, setContextMenu] = useState(null) // { x, y, lng, lat }
  const [hiddenCollections, setHiddenCollections] = useState(() => new Set())
  const [hiddenDrawings, setHiddenDrawings] = useState(() => new Set())
  const [travel, setTravel] = useState(null) // travel-time areas: { mode, center, areas: [{ minutes, geometry }] }
  const [offlineAreas, setOfflineAreas] = useState(loadAreas)
  const [printing, setPrinting] = useState(null) // print options while the print sheet is up
  const online = useOnline()

  /* ── The map ─────────────────────────────────────────── */
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const [styleVersion, setStyleVersion] = useState(0)
  const [styleBusy, setStyleBusy] = useState(false) // a base-map switch is loading
  const [mapError, setMapError] = useState(null)
  const scaleRef = useRef(null)
  const toolRef = useRef(tool)
  toolRef.current = tool
  const darkRef = useRef(dark)
  darkRef.current = dark

  useEffect(() => {
    let disposed = false
    let map
    const start = initial.url.view || NYC
    prepareMarkerImages()
      .catch(() => {})
      .then(() => {
        if (disposed) return
        try {
          installOfflineProtocol()
          map = new maplibregl.Map({
            container: containerRef.current,
            transformRequest, // street-style base maps can draw saved offline areas
            style: basemapById(basemap).style,
            center: [start.lng, start.lat],
            zoom: start.zoom,
            bearing: start.bearing || 0,
            pitch: start.pitch || 0,
            maxPitch: 85,
            attributionControl: { compact: true },
            canvasContextAttributes: { preserveDrawingBuffer: true }, // allows "Save map image"
            cooperativeGestures: false,
          })
        } catch (err) {
          setMapError(err?.message?.includes("WebGL") ? "This browser can't show the map (WebGL is off or unsupported)." : "The map couldn't start.")
          return
        }
        mapRef.current = map
        scaleRef.current = new maplibregl.ScaleControl({ unit: units })
        map.addControl(scaleRef.current, "bottom-left")
        map.on("style.load", () => {
          setStyleBusy(false)
          installLayers(map, { dark: darkRef.current })
          setStyleVersion((v) => v + 1)
        })
        map.on("error", (e) => {
          // Tile hiccups are routine; only a failed style means the map can't show.
          if (e?.sourceId || e?.tile) return
          if (String(e?.error?.message || "").includes("style")) setMapError("The base map couldn't load. Check your connection, or pick another base map.")
        })
        map.on("mousemove", (e) => toolRef.current?.onMove?.(e))
        map.on("moveend", () => {
          const c = map.getCenter()
          setCenter({ lng: c.lng, lat: c.lat, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() })
          setViewMoved(true)
        })
        map.on("contextmenu", (e) => {
          e.preventDefault()
          setContextMenu({ x: e.point.x, y: e.point.y, lng: e.lngLat.lng, lat: e.lngLat.lat })
        })
        map.on("click", (e) => handleClickRef.current(e))
        map.on("dblclick", (e) => {
          if (toolRef.current?.onDoubleClick) {
            e.preventDefault()
            toolRef.current.onDoubleClick(e)
          }
        })
        for (const layer of ["loc-points", "clusters", "results", "areas-fill", "areas-line", "areas-point", "people-dot"]) {
          map.on("mouseenter", layer, () => !toolRef.current && (map.getCanvas().style.cursor = "pointer"))
          map.on("mouseleave", layer, () => !toolRef.current && (map.getCanvas().style.cursor = ""))
        }
        map.on("mousemove", "loc-points", (e) => setHoverId(e.features?.[0]?.properties?.id ?? null))
        map.on("mouseleave", "loc-points", () => setHoverId(null))
      })
    return () => {
      disposed = true
      map?.remove()
      mapRef.current = null
    }
    // The map is created once; later changes go through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => scaleRef.current?.setUnit(units), [units])

  // Base-map switch (and dark mode, which changes marker colours and halos).
  // The style the map was created with or last switched to (the map is created asynchronously,
  // so "first run" can't be used to tell a real switch apart).
  const appliedStyle = useRef(basemap)
  useEffect(() => {
    const map = mapRef.current
    if (!map || appliedStyle.current === basemap) return
    appliedStyle.current = basemap
    setStyleBusy(true)
    map.setStyle(basemapById(basemap).style, { diff: false })
  }, [basemap, styleVersion])
  useEffect(() => {
    const map = mapRef.current
    // Mid-switch the new style installs with the current theme itself (style.load reads darkRef).
    if (!map || !styleVersion || !map.isStyleLoaded()) return
    // Re-install with the new halos and marker set when the app's theme flips.
    for (const id of map.getStyle().layers.map((l) => l.id).filter((id) => /^(areas|travel|coverage|heatmap|saved|route|analysis|sketch|results|clusters|cluster|loc|me|people)/.test(id))) map.removeLayer(id)
    installLayers(map, { dark })
    setStyleVersion((v) => v + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dark])

  const map = mapRef.current
  const ready = Boolean(map && styleVersion && !styleBusy)
  const vector = basemapById(basemap).vector

  // Projection and 3D terrain.
  useEffect(() => {
    if (!ready) return
    map.setProjection({ type: globe ? "globe" : "mercator" })
  }, [ready, map, globe, styleVersion])
  useEffect(() => {
    if (!ready) return
    setTerrain3d(map, terrain3d)
  }, [ready, map, terrain3d, styleVersion])

  // Optional layers.
  useEffect(() => {
    if (!ready) return
    syncOverlays(map, layers, layerOrder)
    setBuildings3d(map, layers.buildings3d.on, dark)
    setBoundaries(map, layers.boundaries.on)
    setVisible(map, ["loc-points", "clusters", "cluster-count", "loc-selected"], layers.locations.on)
    setVisible(map, "heatmap", layers.heatmap.on)
    if (map.getLayer("heatmap")) map.setPaintProperty("heatmap", "heatmap-opacity", 0.8 * layers.heatmap.opacity)
    setVisible(map, ["areas-fill", "areas-line", "areas-point", "areas-label"], layers.areas.on)
    setVisible(map, "coverage-fill", layers.coverage.on)
    if (map.getLayer("areas-fill")) map.setPaintProperty("areas-fill", "fill-opacity", ["*", ["get", "fillOpacity"], layers.areas.opacity])
    setVisible(map, "saved", layers.saved.on)
    setVisible(map, "saved-routes", layers.routes.on)
    setVisible(map, ["people-accuracy", "people-dot", "people-label", "people-name"], layers.people.on)
  }, [ready, map, layers, layerOrder, dark, styleVersion])

  /* ── Explore: filter and sort workspace locations ───── */
  const reference = origin
    ? { lng: origin.lng, lat: origin.lat, label: "the chosen point" }
    : me
      ? { lng: me.lng, lat: me.lat, label: "you" }
      : { lng: center.lng, lat: center.lat, label: "the map center" }
  const drawingsById = useMemo(() => new Map(drawings.map((d) => [d.id, d])), [drawings])

  const filtered = useMemo(() => {
    if (!locations) return []
    const terms = filters.q.toLocaleLowerCase().split(/\s+/).filter(Boolean)
    const cats = new Set(filters.categories)
    const areaGeometry = filters.area.startsWith("drawing:") ? drawingsById.get(filters.area.slice(8))?.drawing?.geometry : null
    let list = locations
      .map((l) => ({ ...l, distance: distanceBetween(reference, l) }))
      .filter((l) => {
        if (cats.size && !cats.has(l.category)) return false
        if (filters.maxKm && l.distance > filters.maxKm * 1000) return false
        if (appliedBounds) {
          const [w, s, e, n] = appliedBounds
          if (l.lng < w || l.lng > e || l.lat < s || l.lat > n) return false
        }
        if (!terms.length) return true
        const text = `${l.name} ${l.address} ${l.description} ${(l.tags || []).join(" ")} ${categoryOf(l.category).label}`.toLocaleLowerCase()
        return terms.every((t) => text.includes(t))
      })
    if (areaGeometry) {
      const inside = new Set(placesInside(list, areaGeometry).map((l) => l.id))
      list = list.filter((l) => inside.has(l.id))
    }
    const by = {
      name: (a, b) => a.name.localeCompare(b.name),
      distance: (a, b) => a.distance - b.distance,
      category: (a, b) => categoryOf(a.category).label.localeCompare(categoryOf(b.category).label) || a.name.localeCompare(b.name),
      recent: (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt),
    }
    return [...list].sort(by[filters.sort] || by.name)
    // reference changes on every pan; distance sort follows it
  }, [locations, filters, appliedBounds, drawingsById, reference.lng, reference.lat]) // eslint-disable-line react-hooks/exhaustive-deps

  const selectedLocationId = selected?.type === "location" ? selected.id : null

  /* ── Keep the map's data in step ────────────────────── */
  useEffect(() => {
    if (!ready) return
    const features = filtered.map((l) =>
      toPoint(l.lng, l.lat, { id: l.id, name: l.name, category: l.category, icon: markerImageId(l.category, dark), selected: l.id === selectedLocationId })
    )
    setData(map, "locations", { type: "FeatureCollection", features })
    setData(map, "heat", { type: "FeatureCollection", features })
  }, [ready, map, filtered, selectedLocationId, dark, styleVersion])
  useEffect(() => {
    if (!ready || hoverId == null) return
    const target = { source: "locations", id: hoverId }
    map.setFeatureState(target, { hover: true })
    return () => map.getSource("locations") && map.setFeatureState(target, { hover: false })
  }, [ready, map, hoverId, styleVersion])

  useEffect(() => {
    if (!ready) return
    const selectedDrawing = selected?.type === "drawing" ? selected.id : null
    const features = drawings
      .filter((d) => !d.drawing.hidden && !hiddenDrawings.has(d.id))
      .map((d) => ({
        type: "Feature",
        geometry: d.drawing.geometry,
        properties: {
          id: d.id,
          label: d.name,
          color: d.color,
          fillOpacity: d.drawing.fillOpacity ?? 0.2,
          selected: d.id === selectedDrawing,
          count: d.drawing.geometry.type === "Polygon" && locations ? placesInside(locations, d.drawing.geometry).length : 0,
        },
      }))
    setData(map, "areas", { type: "FeatureCollection", features })
  }, [ready, map, drawings, hiddenDrawings, locations, selected, styleVersion])

  useEffect(() => {
    if (!ready) return
    const shown = collections.filter((c) => !hiddenCollections.has(c.id))
    setData(map, "saved", {
      type: "FeatureCollection",
      features: shown.flatMap((c) => (c.places || []).map((p) => toPoint(p.lng, p.lat, { id: `${c.id}:${p.id}`, name: p.name, color: c.color }))),
    })
    setData(map, "saved-routes", {
      type: "FeatureCollection",
      features: routes.map((r) => ({
        type: "Feature",
        geometry: { type: "LineString", coordinates: [...r.route.stops, ...(r.route.roundTrip ? [r.route.stops[0]] : [])].map((s) => [s.point.lng, s.point.lat]) },
        properties: { id: r.id, color: r.color },
      })),
    })
  }, [ready, map, collections, hiddenCollections, routes, styleVersion])

  useEffect(() => {
    if (!ready) return
    setData(map, "results", {
      type: "FeatureCollection",
      features: [
        ...results.map((r) => toPoint(r.lng, r.lat, { id: r.id, name: r.name })),
        ...pins.map((p) => toPoint(p.lng, p.lat, { id: p.id, name: p.name })),
      ],
    })
  }, [ready, map, results, pins, styleVersion])

  useEffect(() => {
    if (!ready) return
    const { result, active, stops } = directions
    const routesFc = result
      ? result.routes.map((r, i) => ({ type: "Feature", geometry: r.geometry, properties: { id: `r${i}`, index: i, role: i === active ? "main" : "alt" } }))
      : []
    // The chosen route is drawn last so it sits on top of the alternatives.
    routesFc.sort((a, b) => (a.properties.role === "main") - (b.properties.role === "main"))
    setData(map, "route", { type: "FeatureCollection", features: routesFc })
    setData(map, "route-stops", {
      type: "FeatureCollection",
      features: stops.flatMap((s, i) => (s ? [toPoint(s.lng, s.lat, { id: `stop${i}`, label: String.fromCharCode(65 + i) })] : [])),
    })
  }, [ready, map, directions, styleVersion])

  useEffect(() => {
    if (!ready) return
    setData(map, "sketch", sketch)
    setData(map, "analysis", analysis)
  }, [ready, map, sketch, analysis, styleVersion])

  useEffect(() => {
    if (!ready) return
    setData(map, "me", {
      type: "FeatureCollection",
      features: me
        ? [{ type: "Feature", geometry: circleGeometry(me, Math.max(me.accuracy || 0, 5)), properties: { id: "acc" } }, toPoint(me.lng, me.lat, { id: "me" })]
        : [],
    })
  }, [ready, map, me, styleVersion])

  useEffect(() => {
    if (!ready) return
    const people = liveSharing.live?.people || []
    setData(map, "people", {
      type: "FeatureCollection",
      features: people.flatMap((p) => {
        const initials = (p.name || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()
        const label = p.lastSeen ? `${p.name} · last seen` : p.name
        return [
          ...(p.accuracy && p.accuracy < 2000 ? [{ type: "Feature", geometry: circleGeometry(p, p.accuracy), properties: { id: `acc-${p.userId}` } }] : []),
          toPoint(p.lng, p.lat, { id: p.userId, initials, label, lastSeen: p.lastSeen }),
        ]
      }),
    })
  }, [ready, map, liveSharing.live, styleVersion])

  useEffect(() => {
    if (!ready) return
    const areas = travel?.areas || []
    // Largest first, so the nearer (darker) bands sit on top.
    setData(map, "travel", {
      type: "FeatureCollection",
      features: areas.map((a, band) => ({ type: "Feature", geometry: a.geometry, properties: { band, minutes: a.minutes } })).reverse(),
    })
  }, [ready, map, travel, styleVersion])

  // Tool cursor.
  useEffect(() => {
    if (map) map.getCanvas().style.cursor = tool ? tool.cursor || "crosshair" : ""
  }, [map, tool])

  /* ── Clicks ──────────────────────────────────────────── */
  const select = useCallback((item, { fly = false } = {}) => {
    setSelected(item)
    if (item && fly && mapRef.current && Number.isFinite(item.lng)) {
      mapRef.current.easeTo({ center: [item.lng, item.lat], zoom: Math.max(mapRef.current.getZoom(), 15), duration: 600 })
    }
  }, [])

  const unitsRef = useRef(units)
  unitsRef.current = units
  const liveSharingRef = useRef(liveSharing)
  liveSharingRef.current = liveSharing
  const handleClickRef = useRef(() => {})
  handleClickRef.current = (e) => {
    setContextMenu(null)
    if (toolRef.current) return toolRef.current.onClick?.(e)
    const m = mapRef.current
    const at = (layer) => (m.getLayer(layer) ? m.queryRenderedFeatures(e.point, { layers: [layer] }) : [])
    const person = at("people-dot")[0]
    if (person) {
      const p = liveSharingRef.current.live?.people.find((x) => x.userId === person.properties.id)
      if (p) return select({ type: "result", id: `person-${p.userId}`, lng: p.lng, lat: p.lat, name: p.name, address: `Sharing their live location · ±${formatDistance(p.accuracy || 0, unitsRef.current)}`, person: p })
    }
    const cluster = at("clusters")[0]
    if (cluster) {
      m.getSource("locations")
        .getClusterExpansionZoom(cluster.properties.cluster_id)
        .then((zoom) => m.easeTo({ center: cluster.geometry.coordinates, zoom: zoom + 0.5 }))
      return
    }
    const loc = at("loc-points")[0]
    if (loc) {
      const found = locations?.find((l) => l.id === loc.properties.id)
      if (found) return select({ type: "location", ...found })
    }
    const res = at("results")[0]
    if (res) {
      const r = results.find((x) => x.id === res.properties.id) || pins.find((x) => x.id === res.properties.id)
      if (r) return select({ type: r.pin ? "pin" : "result", ...r })
    }
    const area = at("areas-fill")[0] || at("areas-line")[0] || at("areas-point")[0]
    if (area) {
      const d = drawings.find((x) => x.id === area.properties.id)
      if (d) return select({ type: "drawing", ...d })
    }
    setSelected(null)
  }

  /* ── Actions shared by panels ────────────────────────── */
  const flyTo = useCallback((p, zoom) => mapRef.current?.easeTo({ center: [p.lng, p.lat], zoom: zoom ?? Math.max(mapRef.current.getZoom(), 14), duration: 700 }), [])
  const fitTo = useCallback((points, maxZoom = 15) => {
    const b = boundsOf(points)
    if (!b || !mapRef.current) return
    if (b[0] === b[2] && b[1] === b[3]) return flyTo({ lng: b[0], lat: b[1] }, maxZoom)
    mapRef.current.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 60, maxZoom, duration: 700 })
  }, [flyTo])
  const fitGeometry = useCallback((geometry) => fitTo(positionsOf(geometry).map(([lng, lat]) => ({ lng, lat }))), [fitTo])

  const searchThisArea = useCallback(() => {
    const b = mapRef.current?.getBounds()
    if (!b) return
    setAppliedBounds([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()])
    setViewMoved(false)
  }, [])

  const setStop = useCallback((index, stop) => setDirections((d) => {
    const stops = [...d.stops]
    stops[index] = stop
    return { ...d, stops, result: null }
  }), [])
  const directionsTo = useCallback((place) => {
    setDirections((d) => ({ ...d, stops: [me ? { lng: me.lng, lat: me.lat, name: "My location" } : d.stops[0], { lng: place.lng, lat: place.lat, name: place.name, locationId: place.type === "location" ? place.id : null }], result: null, savedId: null }))
    setPanel("directions")
    setSidebarOpen(true)
  }, [me])
  const directionsFrom = useCallback((place) => {
    setDirections((d) => ({ ...d, stops: [{ lng: place.lng, lat: place.lat, name: place.name }, d.stops.at(-1)], result: null, savedId: null }))
    setPanel("directions")
    setSidebarOpen(true)
  }, [])
  const addToRoute = useCallback((place) => {
    if (directionsRef.current.stops.every(Boolean) && directionsRef.current.stops.length >= 25) {
      toast.error("A route can have at most 25 stops.")
      return
    }
    const stop = { lng: place.lng, lat: place.lat, name: place.name, locationId: place.type === "location" ? place.id : null }
    setDirections((d) => {
      if (d.stops.every(Boolean) && d.stops.length >= 25) return d
      const next = d.stops.every(Boolean) ? [...d.stops, stop] : d.stops.map((s, i) => (!s && i === d.stops.findIndex((x) => !x) ? stop : s))
      return { ...d, stops: next, result: null }
    })
    toast.success(`Added “${place.name}” to the route`)
  }, [])

  const dropPin = useCallback((lng, lat, name = "Dropped pin") => {
    const pin = { id: `pin-${Date.now()}`, lng, lat, name, pin: true }
    setPins((p) => [...p, pin])
    select({ type: "pin", ...pin })
    // Name it from its address when one is known (never blocks the pin).
    mapApi
      .reverse(lat, lng)
      .then((res) => {
        const place = res.data.data.place
        if (!place) return
        const named = { ...pin, name: place.name, address: place.address }
        setPins((list) => list.map((x) => (x.id === pin.id ? named : x)))
        setSelected((s) => (s?.id === pin.id ? { ...s, ...named } : s))
      })
      .catch(() => {})
    return pin
  }, [select])

  const locate = useCallback(
    (options = {}) =>
      new Promise((resolve, reject) => {
        if (!("geolocation" in navigator)) {
          toast.error("This browser can't share its location. Search for a place instead.")
          return reject(new Error("unavailable"))
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const here = { lng: pos.coords.longitude, lat: pos.coords.latitude, accuracy: pos.coords.accuracy, at: new Date(pos.timestamp), live: false }
            setMe(here)
            if (options.fly !== false) flyTo(here, 15)
            resolve(here)
          },
          (err) => {
            toast.error(
              err.code === err.PERMISSION_DENIED
                ? "Location permission was denied. You can still search, or right-click the map to pick a point."
                : "Your location couldn't be found. Try again, or search for a place."
            )
            reject(err)
          },
          { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
        )
      }),
    [flyTo]
  )

  /* ── Shareable link: the URL follows the view ───────── */
  useEffect(() => {
    const t = setTimeout(() => {
      const params = writeMapUrl({
        view: center,
        style: basemap,
        layers: Object.entries(layers).filter(([, s]) => s.on).map(([id]) => id),
        place: selectedLocationId || undefined,
        cat: filters.categories,
        panel: panel !== "explore" ? panel : undefined,
      })
      setSearchParams(params, { replace: true })
    }, 400)
    return () => clearTimeout(t)
  }, [center, basemap, layers, selectedLocationId, filters.categories, panel, setSearchParams])

  // Open the place named in a link once locations are loaded.
  const openedFromLink = useRef(false)
  useEffect(() => {
    if (openedFromLink.current || !locations || !initial.url.place) return
    openedFromLink.current = true
    const found = locations.find((l) => l.id === initial.url.place)
    if (found) select({ type: "location", ...found }, { fly: !initial.url.view })
  }, [locations, initial.url.place, initial.url.view, select])

  const value = {
    map: ready ? map : null,
    mapRef,
    styleVersion,
    dark,
    units,
    setUnits,
    basemap,
    setBasemap,
    vector,
    globe,
    setGlobe,
    terrain3d,
    setTerrain3d: setTerrain3dOn,
    layers,
    setLayers,
    layerOrder,
    setLayerOrder,
    panel,
    setPanel,
    sidebarOpen,
    setSidebarOpen,
    locations,
    loadLocations,
    canManage,
    collections,
    routes,
    drawings,
    loadItems,
    loadError,
    selected,
    select,
    setSelected,
    hoverId,
    setHoverId,
    results,
    setResults,
    pins,
    setPins,
    dropPin,
    filters,
    setFilters,
    filtered,
    reference,
    appliedBounds,
    setAppliedBounds,
    viewMoved,
    searchThisArea,
    center,
    directions,
    setDirections,
    setStop,
    directionsTo,
    directionsFrom,
    addToRoute,
    tool,
    setTool,
    sketch,
    setSketch,
    analysis,
    setAnalysis,
    me,
    setMe,
    origin,
    setOrigin,
    editLocation,
    setEditLocation,
    openAddLocation: (prefill) => setEditLocation({ prefill }),
    pendingTool,
    setPendingTool,
    startMeasureFrom: (point) => setPendingTool({ id: "measure-distance", start: point }),
    locate,
    flyTo,
    fitTo,
    fitGeometry,
    contextMenu,
    setContextMenu,
    hiddenCollections,
    setHiddenCollections,
    hiddenDrawings,
    setHiddenDrawings,
    liveSharing,
    travel,
    setTravel,
    online,
    offlineAreas,
    setOfflineAreas,
    printing,
    setPrinting,
    drawingsById,
  }

  return (
    <MapContext.Provider value={value}>
      <div className="map-page relative flex h-[calc(100svh-4rem)] min-h-140 w-full min-w-0 overflow-hidden">
        <MapSidebar />
        <main className="relative min-w-0 flex-1" aria-label="Map">
          {/* Inline position: MapLibre's stylesheet sets its container to position: relative. */}
          <div ref={containerRef} style={{ position: "absolute", inset: 0 }} />
          {mapError && (
            <div role="alert" className="absolute inset-0 z-10 flex items-center justify-center bg-background/90 p-6 text-center">
              <div className="max-w-sm space-y-2">
                <p className="font-medium">The map can't be shown</p>
                <p className="text-sm text-muted-foreground">{mapError}</p>
              </div>
            </div>
          )}
          {!ready && !mapError && (
            <div role="status" className="absolute inset-0 animate-pulse bg-muted motion-reduce:animate-none">
              <span className="sr-only">Loading the map…</span>
            </div>
          )}
          <MapControls />
          <DetailsCard />
          <ContextMenu />
          <LocationForm open={Boolean(editLocation)} onOpenChange={() => setEditLocation(null)} location={editLocation?.location} prefill={editLocation?.prefill} />
          <CursorReadout map={ready ? map : null} />
          <LiveBanner />
        </main>
      </div>
      {printing && <PrintSheet />}
    </MapContext.Provider>
  )
}
