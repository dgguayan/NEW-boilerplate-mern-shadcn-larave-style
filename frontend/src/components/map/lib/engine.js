import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MapPin, Star } from "lucide-react"
import { CATEGORIES, categoryColor, markerImageId } from "./categories"
import { FONT, FONT_BOLD } from "./basemaps"
import { MAP_LAYERS, PEOPLE_COLOR } from "./overlays"

/*
 * The map's own sources and layers, installed on top of whichever base map is showing.
 * A base-map switch replaces the whole style, so `installLayers` runs again after every switch
 * and the page re-sends its data.
 */

export const EMPTY = { type: "FeatureCollection", features: [] }
const SOURCES = ["areas", "travel", "heat", "saved-routes", "route", "analysis", "sketch", "saved", "results", "route-stops", "locations", "me", "people"]

/* ── Marker images ────────────────────────────────────── */

const PX = 2 // device-pixel ratio the images are drawn at
const images = new Map() // id -> ImageData, drawn once

async function drawMarker(color, Icon, size = 30) {
  const svg = renderToStaticMarkup(createElement(Icon, { size: 16, color: "#ffffff", strokeWidth: 2.25 }))
  const img = new Image()
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await img.decode()
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = size * PX
  const ctx = canvas.getContext("2d")
  ctx.scale(PX, PX)
  const r = size / 2
  // 2px surface ring keeps markers legible where they overlap (dataviz: surface ring).
  ctx.beginPath()
  ctx.arc(r, r, r - 1, 0, Math.PI * 2)
  ctx.fillStyle = "#ffffff"
  ctx.fill()
  ctx.beginPath()
  ctx.arc(r, r, r - 3, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  ctx.drawImage(img, r - 8, r - 8, 16, 16)
  return ctx.getImageData(0, 0, size * PX, size * PX)
}

/** Draws every marker image once (both colour modes). */
export async function prepareMarkerImages() {
  if (images.size) return
  const jobs = []
  for (const [key, cat] of Object.entries(CATEGORIES)) {
    for (const dark of [false, true]) jobs.push(drawMarker(categoryColor(key, dark), cat.icon).then((data) => images.set(markerImageId(key, dark), data)))
  }
  jobs.push(drawMarker("#111827", MapPin, 32).then((d) => images.set("pin", d)))
  jobs.push(drawMarker("#f59e0b", Star, 24).then((d) => images.set("saved-star", d)))
  await Promise.all(jobs)
}

function addImages(map) {
  for (const [id, data] of images) if (!map.hasImage(id)) map.addImage(id, data, { pixelRatio: PX })
}

/* ── Layers ───────────────────────────────────────────── */

const text = (field, size = 11, extra = {}) => ({
  "text-field": ["get", field],
  "text-font": FONT,
  "text-size": size,
  "text-offset": [0, 1.4],
  "text-anchor": "top",
  "text-max-width": 10,
  "text-optional": true,
  ...extra,
})

/** Adds the app's sources and layers to the current style (safe to call again). */
export function installLayers(map, { dark }) {
  addImages(map)
  for (const id of SOURCES) {
    if (map.getSource(id)) continue
    map.addSource(id, id === "locations" ? { type: "geojson", data: EMPTY, cluster: true, clusterRadius: 48, clusterMaxZoom: 15, promoteId: "id" } : { type: "geojson", data: EMPTY, promoteId: "id" })
  }
  const halo = dark ? "#0b0b0b" : "#ffffff"
  const ink = dark ? "#efefef" : "#191919"
  const add = (layer) => !map.getLayer(layer.id) && map.addLayer(layer)

  // Drawn areas (fill below everything else of ours)
  add({ id: "areas-fill", type: "fill", source: "areas", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": ["get", "color"], "fill-opacity": ["get", "fillOpacity"] } })
  add({
    id: "coverage-fill",
    type: "fill",
    source: "areas",
    filter: ["==", ["geometry-type"], "Polygon"],
    layout: { visibility: "none" },
    // Sequential single-hue ramp: more locations inside → darker.
    paint: { "fill-color": ["interpolate", ["linear"], ["get", "count"], 0, "#cce3fd", 3, "#84b9f3", 8, "#338ced", 15, "#1b64be", 25, "#0e3d7e"], "fill-opacity": 0.55 },
  })
  add({
    id: "heatmap",
    type: "heatmap",
    source: "heat",
    layout: { visibility: "none" },
    paint: {
      "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 9, 18, 14, 40],
      "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 9, 0.8, 14, 1.6],
      "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(37,125,224,0)", 0.2, "#b6d5f8", 0.45, "#6aabf1", 0.7, "#2370cd", 1, "#0e3d7e"],
      "heatmap-opacity": 0.8,
    },
  })
  add({ id: "saved-routes", type: "line", source: "saved-routes", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 2, "line-dasharray": [2, 2] } })
  add({ id: "route-alt", type: "line", source: "route", filter: ["==", ["get", "role"], "alt"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": dark ? "#6b7280" : "#9ca3af", "line-width": 5 } })
  add({ id: "route-casing", type: "line", source: "route", filter: ["==", ["get", "role"], "main"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": halo, "line-width": 8 } })
  add({ id: "route-main", type: "line", source: "route", filter: ["==", ["get", "role"], "main"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#257de0", "line-width": 5 } })
  add({ id: "areas-line", type: "line", source: "areas", filter: ["!=", ["geometry-type"], "Point"], paint: { "line-color": ["get", "color"], "line-width": ["case", ["boolean", ["get", "selected"], false], 4, 2] } })
  add({ id: "areas-point", type: "circle", source: "areas", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-color": ["get", "color"], "circle-radius": 6, "circle-stroke-width": 2, "circle-stroke-color": halo } })
  add({ id: "areas-label", type: "symbol", source: "areas", minzoom: 11, layout: { "text-field": ["get", "label"], "text-font": FONT_BOLD, "text-size": 11, "symbol-placement": "point", "text-max-width": 12 }, paint: { "text-color": ink, "text-halo-color": halo, "text-halo-width": 1.5 } })
  // Travel-time areas: one sequential hue, nearer = darker; drawn largest first so bands nest.
  add({ id: "travel-fill", type: "fill", source: "travel", paint: { "fill-color": ["match", ["get", "band"], 0, "#1b64be", 1, "#338ced", "#84b9f3"], "fill-opacity": 0.3 } })
  add({ id: "travel-line", type: "line", source: "travel", paint: { "line-color": ["match", ["get", "band"], 0, "#0e3d7e", 1, "#1b64be", "#1b64be"], "line-width": 2 } })
  // Minutes along each edge, so the bands don't rely on shade alone.
  add({
    id: "travel-label",
    type: "symbol",
    source: "travel",
    layout: { "symbol-placement": "line", "symbol-spacing": 260, "text-field": ["concat", ["to-string", ["get", "minutes"]], " min"], "text-font": FONT_BOLD, "text-size": 11 },
    paint: { "text-color": dark ? "#cce3fd" : "#0e3d7e", "text-halo-color": halo, "text-halo-width": 1.5 },
  })
  add({ id: "analysis-fill", type: "fill", source: "analysis", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#ec4647", "fill-opacity": 0.25 } })
  add({ id: "analysis-line", type: "line", source: "analysis", paint: { "line-color": "#ec4647", "line-width": 2, "line-dasharray": [3, 2] } })
  add({ id: "sketch-fill", type: "fill", source: "sketch", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#257de0", "fill-opacity": 0.15 } })
  add({ id: "sketch-line", type: "line", source: "sketch", filter: ["!=", ["geometry-type"], "Point"], paint: { "line-color": "#257de0", "line-width": 2, "line-dasharray": [2, 1] } })
  add({ id: "sketch-vertex", type: "circle", source: "sketch", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-color": halo, "circle-radius": 5, "circle-stroke-color": "#257de0", "circle-stroke-width": 2 } })
  add({ id: "saved", type: "symbol", source: "saved", layout: { "icon-image": "saved-star", "icon-allow-overlap": true, "icon-offset": [10, -10] } })
  add({ id: "results", type: "symbol", source: "results", layout: { "icon-image": "pin", "icon-allow-overlap": true, "icon-anchor": "bottom", ...text("name", 11, { "text-offset": [0, 0.4] }) }, paint: { "text-color": ink, "text-halo-color": halo, "text-halo-width": 1.5 } })
  add({ id: "route-stops", type: "circle", source: "route-stops", paint: { "circle-radius": 11, "circle-color": "#257de0", "circle-stroke-color": halo, "circle-stroke-width": 2 } })
  add({ id: "route-stops-label", type: "symbol", source: "route-stops", layout: { "text-field": ["get", "label"], "text-font": FONT_BOLD, "text-size": 11, "text-allow-overlap": true }, paint: { "text-color": "#ffffff" } })

  // Workspace locations: clusters, then category markers with labels at close zoom.
  add({
    id: "clusters",
    type: "circle",
    source: "locations",
    filter: ["has", "point_count"],
    paint: {
      "circle-color": dark ? "#338ced" : "#257de0",
      "circle-radius": ["step", ["get", "point_count"], 16, 5, 20, 15, 26],
      "circle-stroke-width": 2,
      "circle-stroke-color": halo,
    },
  })
  add({ id: "cluster-count", type: "symbol", source: "locations", filter: ["has", "point_count"], layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": FONT_BOLD, "text-size": 12, "text-allow-overlap": true }, paint: { "text-color": "#ffffff" } })
  add({
    id: "loc-selected",
    type: "circle",
    source: "locations",
    filter: ["!", ["has", "point_count"]],
    // Selected (in the data) or hovered (feature state, so hovering doesn't rebuild the data).
    paint: {
      "circle-radius": 22,
      "circle-color": "#257de0",
      "circle-opacity": ["case", ["any", ["boolean", ["get", "selected"], false], ["boolean", ["feature-state", "hover"], false]], 0.2, 0],
      "circle-stroke-color": "#257de0",
      "circle-stroke-width": 2,
      "circle-stroke-opacity": ["case", ["any", ["boolean", ["get", "selected"], false], ["boolean", ["feature-state", "hover"], false]], 1, 0],
    },
  })
  add({
    id: "loc-points",
    type: "symbol",
    source: "locations",
    filter: ["!", ["has", "point_count"]],
    layout: {
      "icon-image": ["get", "icon"],
      "icon-allow-overlap": true,
      "icon-size": ["case", ["boolean", ["get", "selected"], false], 1.25, 1],
      "symbol-sort-key": ["case", ["boolean", ["get", "selected"], false], 1, 0],
      ...text("name"),
    },
    paint: { "text-color": ink, "text-halo-color": halo, "text-halo-width": 1.5, "text-opacity": ["step", ["zoom"], 0, 13.5, 1] },
  })
  add({ id: "me-accuracy", type: "fill", source: "me", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#257de0", "fill-opacity": 0.12 } })
  // People sharing their live location: a ring for accuracy, a dot with initials, the name below.
  add({ id: "people-accuracy", type: "fill", source: "people", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": PEOPLE_COLOR, "fill-opacity": 0.1 } })
  add({
    id: "people-dot",
    type: "circle",
    source: "people",
    filter: ["==", ["geometry-type"], "Point"],
    paint: { "circle-radius": 11, "circle-color": PEOPLE_COLOR, "circle-opacity": ["case", ["boolean", ["get", "lastSeen"], false], 0.45, 1], "circle-stroke-color": "#ffffff", "circle-stroke-width": 2.5 },
  })
  add({
    id: "people-label",
    type: "symbol",
    source: "people",
    filter: ["==", ["geometry-type"], "Point"],
    layout: { "text-field": ["get", "initials"], "text-font": FONT_BOLD, "text-size": 10, "text-allow-overlap": true },
    paint: { "text-color": "#ffffff" },
  })
  add({
    id: "people-name",
    type: "symbol",
    source: "people",
    filter: ["==", ["geometry-type"], "Point"],
    layout: { ...text("label", 11, { "text-offset": [0, 1.3] }), "text-optional": false },
    paint: { "text-color": ink, "text-halo-color": halo, "text-halo-width": 1.5 },
  })
  add({ id: "me-dot", type: "circle", source: "me", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 7, "circle-color": "#257de0", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 } })
}

export function setData(map, id, data) {
  map.getSource(id)?.setData(data || EMPTY)
}

export function setVisible(map, layerIds, visible) {
  for (const id of [layerIds].flat()) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none")
}

/* ── Base-map features: 3D buildings and boundaries (vector styles only) ── */

export function setBuildings3d(map, on, dark) {
  // Streets ships its own 3D layer; other vector styles get ours, built from the same data.
  for (const layer of map.getStyle().layers.filter((l) => l.type === "fill-extrusion" && l.id !== "app-buildings-3d")) {
    map.setLayoutProperty(layer.id, "visibility", "none")
  }
  if (!map.getSource("openmaptiles")) return false
  const color = dark ? "#3a3f47" : "#d8d4cc"
  if (map.getLayer("app-buildings-3d")) map.setPaintProperty("app-buildings-3d", "fill-extrusion-color", color)
  else {
    const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol" && !l.id.startsWith("loc") && !l.id.startsWith("cluster"))?.id
    map.addLayer(
      {
        id: "app-buildings-3d",
        type: "fill-extrusion",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: 14,
        paint: {
          "fill-extrusion-color": color,
          "fill-extrusion-height": ["coalesce", ["get", "render_height"], 6],
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
          "fill-extrusion-opacity": 0.85,
        },
      },
      firstSymbol
    )
  }
  map.setLayoutProperty("app-buildings-3d", "visibility", on ? "visible" : "none")
  return true
}

export function setBoundaries(map, on) {
  const ids = map.getStyle().layers.filter((l) => /boundary/.test(l.id)).map((l) => l.id)
  for (const id of ids) map.setLayoutProperty(id, "visibility", on ? "visible" : "none")
  return ids.length > 0
}

/* ── Raster overlays and 3D terrain ───────────────────── */

const firstAppLayer = (map) => ["areas-fill", "coverage-fill", "heatmap"].find((id) => map.getLayer(id))

/**
 * Shows the optional map layers in `order` (bottom first) with their opacity; hides the rest.
 * @param {{ [id]: { on: boolean, opacity: number } }} state
 */
export function syncOverlays(map, state, order) {
  for (const def of MAP_LAYERS.filter((l) => l.kind === "raster" || l.kind === "hillshade")) {
    const s = state[def.id]
    const layerId = `ov-${def.id}`
    if (!s?.on) {
      if (map.getLayer(layerId)) map.setLayoutProperty(layerId, "visibility", "none")
      continue
    }
    if (!map.getSource(layerId)) {
      map.addSource(
        layerId,
        def.kind === "hillshade"
          ? { type: "raster-dem", tiles: def.tiles, tileSize: 256, encoding: "terrarium", maxzoom: 14, attribution: def.attribution }
          : { type: "raster", tiles: def.tiles, tileSize: 256, attribution: def.attribution, maxzoom: 17 }
      )
    }
    if (!map.getLayer(layerId)) {
      map.addLayer(
        def.kind === "hillshade"
          ? { id: layerId, type: "hillshade", source: layerId, paint: { "hillshade-exaggeration": 0.5 } }
          : { id: layerId, type: "raster", source: layerId, paint: { "raster-opacity": s.opacity } },
        firstAppLayer(map)
      )
    }
    map.setLayoutProperty(layerId, "visibility", "visible")
    if (def.kind === "raster") map.setPaintProperty(layerId, "raster-opacity", s.opacity)
    else map.setPaintProperty(layerId, "hillshade-exaggeration", Math.max(0.05, s.opacity))
  }
  // Order: each overlay goes just below the next one up; the top one sits under the app's layers.
  const visible = order.filter((id) => map.getLayer(`ov-${id}`) && state[id]?.on)
  let above = firstAppLayer(map)
  for (const id of [...visible].reverse()) {
    map.moveLayer(`ov-${id}`, above)
    above = `ov-${id}`
  }
}

export function setTerrain3d(map, on) {
  if (on) {
    if (!map.getSource("terrain-dem")) {
      map.addSource("terrain-dem", {
        type: "raster-dem",
        tiles: MAP_LAYERS.find((l) => l.id === "hillshade").tiles,
        tileSize: 256,
        encoding: "terrarium",
        maxzoom: 14,
      })
    }
    map.setTerrain({ source: "terrain-dem", exaggeration: 1.4 })
  } else if (map.getTerrain()) {
    map.setTerrain(null)
  }
}
