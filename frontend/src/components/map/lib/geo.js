import {
  area as turfArea,
  booleanPointInPolygon,
  circle as turfCircle,
  distance as turfDistance,
  featureCollection,
  intersect,
  length as turfLength,
  lineString,
  point as turfPoint,
  polygon as turfPolygon,
} from "@turf/turf"

/* ── Units ────────────────────────────────────────────── */

export const UNITS = { metric: "metric", imperial: "imperial" }

/** "850 m", "12.4 km" / "0.5 mi", "120 ft". */
export function formatDistance(metres, units = "metric") {
  if (!Number.isFinite(metres)) return "—"
  if (units === "imperial") {
    const feet = metres * 3.28084
    if (feet < 1000) return `${Math.round(feet)} ft`
    const miles = metres / 1609.344
    return `${miles < 10 ? miles.toFixed(2) : miles.toFixed(1)} mi`
  }
  if (metres < 1000) return `${Math.round(metres)} m`
  const km = metres / 1000
  return `${km < 10 ? km.toFixed(2) : km.toFixed(1)} km`
}

/** "3,200 m²", "1.25 km²" / "4.2 acres", "1.10 mi²". */
export function formatArea(squareMetres, units = "metric") {
  if (!Number.isFinite(squareMetres)) return "—"
  const n = (v, d) => v.toLocaleString(undefined, { maximumFractionDigits: d })
  if (units === "imperial") {
    const acres = squareMetres / 4046.8564224
    if (acres < 640) {
      const text = n(acres, acres < 10 ? 2 : 1)
      return `${text} ${text === "1" ? "acre" : "acres"}`
    }
    return `${n(squareMetres / 2_589_988.110336, 2)} mi²`
  }
  if (squareMetres < 100_000) return `${n(squareMetres, 0)} m²`
  return `${n(squareMetres / 1_000_000, 2)} km²`
}

/** "45 min", "2 h 10 min". */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "—"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${Math.max(1, minutes)} min`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h} h ${m} min` : `${h} h`
}

/** "40.74840, -73.98570" — latitude first, as most people read coordinates. */
export const formatCoords = (lng, lat, digits = 5) => `${lat.toFixed(digits)}, ${lng.toFixed(digits)}`

/* ── Parsing coordinates typed into search ────────────── */

const DMS = /^\s*(\d{1,3})[°\s]+(\d{1,2})['′\s]+(\d{1,2}(?:\.\d+)?)["″]?\s*([NSEW])\s*$/i

function parseDms(part) {
  const m = part.match(DMS)
  if (!m) return null
  const value = Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600
  return { value: /[SW]/i.test(m[4]) ? -value : value, axis: /[NS]/i.test(m[4]) ? "lat" : "lng" }
}

/**
 * Reads "40.7484, -73.9857", "40.7484 -73.9857" (latitude first) or degrees-minutes-seconds
 * ("40°44'54.2\"N 73°59'08.5\"W"). Returns { lng, lat } or null.
 */
export function parseCoordinates(text) {
  const s = String(text || "").trim()
  const decimal = s.match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/)
  if (decimal) {
    const lat = Number(decimal[1])
    const lng = Number(decimal[2])
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lng, lat }
    return null
  }
  const parts = s.split(/(?<=[NSEW])\s*[, ]\s*/i).filter(Boolean)
  if (parts.length === 2) {
    const a = parseDms(parts[0])
    const b = parseDms(parts[1])
    if (a && b && a.axis !== b.axis) {
      const lat = a.axis === "lat" ? a.value : b.value
      const lng = a.axis === "lng" ? a.value : b.value
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lng, lat }
    }
  }
  return null
}

/* ── Measuring and analysis ───────────────────────────── */

export const distanceBetween = (a, b) => turfDistance(turfPoint([a.lng, a.lat]), turfPoint([b.lng, b.lat]), { units: "meters" })

/** Length of a path of [lng, lat] positions, in metres. */
export const pathLength = (coords) => (coords.length < 2 ? 0 : turfLength(lineString(coords), { units: "meters" }))

/** Area of a closed ring of [lng, lat] positions (the first position is repeated at the end), m². */
export const ringArea = (ring) => (ring.length < 4 ? 0 : turfArea(turfPolygon([ring])))

export const closeRing = (coords) => (coords.length && (coords[0][0] !== coords.at(-1)[0] || coords[0][1] !== coords.at(-1)[1]) ? [...coords, coords[0]] : coords)

/** A circle as a polygon geometry. */
export const circleGeometry = (center, radiusM, steps = 64) => turfCircle([center.lng, center.lat], radiusM / 1000, { steps, units: "kilometers" }).geometry

/** Rectangle polygon from two opposite corners. */
export function rectangleGeometry(a, b) {
  const [w, e] = [Math.min(a.lng, b.lng), Math.max(a.lng, b.lng)]
  const [s, n] = [Math.min(a.lat, b.lat), Math.max(a.lat, b.lat)]
  return { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }
}

/** Measurements of a drawn geometry: length for lines, area and perimeter for polygons. */
export function measureGeometry(geometry) {
  if (!geometry) return {}
  if (geometry.type === "LineString") return { length: pathLength(geometry.coordinates) }
  if (geometry.type === "Polygon") return { area: turfArea(geometry), perimeter: pathLength(geometry.coordinates[0]) }
  return {}
}

/** Places (with lng/lat) that fall inside a polygon (or multi-part polygon) geometry. */
export function placesInside(places, polygon) {
  if (polygon?.type !== "Polygon" && polygon?.type !== "MultiPolygon") return []
  return places.filter((p) => booleanPointInPolygon(turfPoint([p.lng, p.lat]), polygon))
}

/** Places within `radiusM` of a point, nearest first, each with its distance. */
export function placesWithin(places, center, radiusM) {
  return places
    .map((p) => ({ ...p, distance: distanceBetween(center, p) }))
    .filter((p) => p.distance <= radiusM)
    .sort((a, b) => a.distance - b.distance)
}

/** How two polygons overlap: the shared shape, its area, and the share of each polygon it covers. */
export function overlap(a, b) {
  if (a?.type !== "Polygon" || b?.type !== "Polygon") return null
  const shared = intersect(featureCollection([turfPolygon(a.coordinates), turfPolygon(b.coordinates)]))
  if (!shared) return { area: 0, shareOfA: 0, shareOfB: 0, geometry: null }
  const area = turfArea(shared)
  return { area, shareOfA: area / turfArea(a), shareOfB: area / turfArea(b), geometry: shared.geometry }
}

/** [west, south, east, north] around a list of points (or null). */
export function boundsOf(points) {
  if (!points.length) return null
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const p of points) {
    w = Math.min(w, p.lng)
    e = Math.max(e, p.lng)
    s = Math.min(s, p.lat)
    n = Math.max(n, p.lat)
  }
  return [w, s, e, n]
}

/** All [lng, lat] positions of a geometry. */
export function positionsOf(geometry) {
  if (!geometry) return []
  if (geometry.type === "Point") return [geometry.coordinates]
  if (geometry.type === "LineString") return geometry.coordinates
  if (geometry.type === "Polygon") return geometry.coordinates.flat()
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat(2)
  return []
}

/** The largest part of a MultiPolygon as a Polygon (a Polygon is returned as it is). */
export function largestPolygon(geometry) {
  if (geometry?.type === "Polygon") return geometry
  if (geometry?.type !== "MultiPolygon" || !geometry.coordinates.length) return null
  const parts = geometry.coordinates.map((coordinates) => ({ type: "Polygon", coordinates }))
  return parts.reduce((best, p) => (turfArea(p) > turfArea(best) ? p : best))
}
