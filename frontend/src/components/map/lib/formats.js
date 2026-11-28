import { gpx as gpxToGeoJson, kml as kmlToGeoJson } from "@tmcw/togeojson"
import { csvCell } from "@/lib/csv"

/*
 * Import: CSV, GeoJSON, KML and GPX → a preview of points, lines and areas with problems listed
 * row by row. Export: points, routes and areas → GeoJSON, CSV, KML or GPX.
 */

export const IMPORT_FORMATS = {
  csv: "CSV (with latitude and longitude columns)",
  geojson: "GeoJSON",
  kml: "KML (Google Earth)",
  gpx: "GPX (GPS tracks and waypoints)",
}

export function detectFormat(fileName, text) {
  const ext = fileName.toLowerCase().split(".").pop()
  if (["csv", "geojson", "kml", "gpx"].includes(ext)) return ext
  if (ext === "json") return "geojson"
  const head = text.trimStart().slice(0, 200)
  if (head.startsWith("{")) return "geojson"
  if (/<kml[\s>]/i.test(head)) return "kml"
  if (/<gpx[\s>]/i.test(head)) return "gpx"
  return "csv"
}

const LAT = ["lat", "latitude", "y"]
const LNG = ["lng", "lon", "long", "longitude", "x"]

/** CSV text → rows of cells (quoted fields, escaped quotes, commas and newlines inside quotes). */
export function parseCsvText(text) {
  const rows = []
  let row = []
  let cell = ""
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ",") {
      row.push(cell)
      cell = ""
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
    } else cell += c
  }
  if (cell || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((r) => r.some((c) => c.trim()))
}

const validPoint = (lng, lat) => Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180

/** One preview row: { kind: 'point'|'line'|'area', name, category?, description?, geometry, problem? } */
function fromFeature(feature, index) {
  const props = feature.properties || {}
  const name = String(props.name || props.title || props.Name || "").trim() || `Item ${index + 1}`
  const description = String(props.description || props.desc || props.notes || "").trim()
  const g = feature.geometry
  if (!g) return { name, kind: "unknown", problem: "No geometry" }
  if (g.type === "Point") {
    const [lng, lat] = g.coordinates
    if (!validPoint(lng, lat)) return { name, kind: "point", problem: "Coordinates are outside the world" }
    return { name, kind: "point", lng, lat, description, category: props.category || null, geometry: { type: "Point", coordinates: [lng, lat] } }
  }
  if (g.type === "LineString") {
    if (g.coordinates.length < 2) return { name, kind: "line", problem: "A line needs at least two points" }
    return { name, kind: "line", description, geometry: { type: "LineString", coordinates: g.coordinates.map(([x, y]) => [x, y]) } }
  }
  if (g.type === "MultiLineString") {
    const longest = [...g.coordinates].sort((a, b) => b.length - a.length)[0]
    return { name, kind: "line", description, geometry: { type: "LineString", coordinates: longest.map(([x, y]) => [x, y]) }, note: g.coordinates.length > 1 ? "Joined track: only its longest part is kept" : undefined }
  }
  if (g.type === "Polygon") {
    return { name, kind: "area", description, geometry: { type: "Polygon", coordinates: g.coordinates.map((ring) => ring.map(([x, y]) => [x, y])) } }
  }
  return { name, kind: "unknown", problem: `${g.type} isn't supported` }
}

/**
 * Reads a file's text into preview rows. Throws an Error with a readable message when the file
 * itself can't be read; problems with single rows are reported on the row.
 */
export function parseImport(format, text) {
  if (format === "csv") {
    const rows = parseCsvText(text)
    if (rows.length < 2) throw new Error("The CSV file needs a header row and at least one place.")
    const header = rows[0].map((h) => h.trim().toLowerCase())
    const latIdx = header.findIndex((h) => LAT.includes(h))
    const lngIdx = header.findIndex((h) => LNG.includes(h))
    if (latIdx < 0 || lngIdx < 0) throw new Error('The CSV file needs "latitude" and "longitude" columns (or "lat" and "lng").')
    const col = (names) => header.findIndex((h) => names.includes(h))
    const nameIdx = col(["name", "title", "place"])
    const catIdx = col(["category", "type"])
    const descIdx = col(["description", "notes", "note"])
    const addrIdx = col(["address"])
    return rows.slice(1).map((r, i) => {
      const lat = Number(String(r[latIdx] ?? "").trim())
      const lng = Number(String(r[lngIdx] ?? "").trim())
      const name = (r[nameIdx] ?? "").trim() || `Place ${i + 1}`
      if (!String(r[latIdx] ?? "").trim() || !String(r[lngIdx] ?? "").trim()) return { name, kind: "point", problem: `Row ${i + 2}: missing latitude or longitude` }
      if (!validPoint(lng, lat)) return { name, kind: "point", problem: `Row ${i + 2}: "${r[latIdx]}, ${r[lngIdx]}" isn't a valid position` }
      return {
        name,
        kind: "point",
        lng,
        lat,
        category: catIdx >= 0 ? r[catIdx].trim().toLowerCase() || null : null,
        description: descIdx >= 0 ? r[descIdx].trim() : "",
        address: addrIdx >= 0 ? r[addrIdx].trim() : "",
        geometry: { type: "Point", coordinates: [lng, lat] },
      }
    })
  }

  let collection
  if (format === "geojson") {
    let json
    try {
      json = JSON.parse(text)
    } catch {
      throw new Error("This isn't valid GeoJSON (the JSON couldn't be read).")
    }
    if (json.type === "FeatureCollection") collection = json
    else if (json.type === "Feature") collection = { features: [json] }
    else if (json.type && json.coordinates) collection = { features: [{ type: "Feature", properties: {}, geometry: json }] }
    else throw new Error("The GeoJSON has no features.")
  } else {
    const doc = new DOMParser().parseFromString(text, "text/xml")
    if (doc.getElementsByTagName("parsererror").length) throw new Error(`This isn't a valid ${format.toUpperCase()} file.`)
    collection = format === "kml" ? kmlToGeoJson(doc) : gpxToGeoJson(doc)
  }
  const features = collection.features || []
  if (!features.length) throw new Error("The file has no places, lines or areas in it.")
  if (features.length > 1000) throw new Error(`The file has ${features.length} items; import at most 1,000 at a time.`)
  return features.map(fromFeature)
}

/* ── Export ───────────────────────────────────────────── */

const xml = (s) => String(s ?? "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c])

/**
 * @param {{ name: string, description?: string, category?: string, geometry: object }[]} items
 */
export function toGeoJson(items) {
  return JSON.stringify(
    {
      type: "FeatureCollection",
      features: items.map(({ geometry, ...props }) => ({ type: "Feature", properties: Object.fromEntries(Object.entries(props).filter(([, v]) => v != null && v !== "")), geometry })),
    },
    null,
    2
  )
}

/** Points only: name, category, latitude, longitude, address, description, note. */
export function toCsv(items) {
  const rows = [["name", "category", "latitude", "longitude", "address", "description", "note"]]
  for (const i of items.filter((x) => x.geometry?.type === "Point")) {
    const [lng, lat] = i.geometry.coordinates
    rows.push([i.name, i.category || "", lat, lng, i.address || "", i.description || "", i.note || ""])
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\n")
}

const kmlCoords = (coords) => coords.map(([x, y]) => `${x},${y},0`).join(" ")

export function toKml(items, title = "Map export") {
  const placemarks = items.map((i) => {
    const g = i.geometry
    const shape =
      g.type === "Point"
        ? `<Point><coordinates>${g.coordinates[0]},${g.coordinates[1]},0</coordinates></Point>`
        : g.type === "LineString"
          ? `<LineString><coordinates>${kmlCoords(g.coordinates)}</coordinates></LineString>`
          : `<Polygon><outerBoundaryIs><LinearRing><coordinates>${kmlCoords(g.coordinates[0])}</coordinates></LinearRing></outerBoundaryIs></Polygon>`
    return `    <Placemark><name>${xml(i.name)}</name>${i.description ? `<description>${xml(i.description)}</description>` : ""}${shape}</Placemark>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>${xml(title)}</name>\n${placemarks.join("\n")}\n  </Document>\n</kml>\n`
}

/** Points become waypoints, lines become tracks; areas are left out (GPX has no areas). */
export function toGpx(items, title = "Map export") {
  const wpts = items
    .filter((i) => i.geometry.type === "Point")
    .map((i) => `  <wpt lat="${i.geometry.coordinates[1]}" lon="${i.geometry.coordinates[0]}"><name>${xml(i.name)}</name>${i.description ? `<desc>${xml(i.description)}</desc>` : ""}</wpt>`)
  const trks = items
    .filter((i) => i.geometry.type === "LineString")
    .map((i) => `  <trk><name>${xml(i.name)}</name><trkseg>${i.geometry.coordinates.map(([x, y]) => `<trkpt lat="${y}" lon="${x}"/>`).join("")}</trkseg></trk>`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="MERN Multitenant Map" xmlns="http://www.topografix.com/GPX/1/1">\n  <metadata><name>${xml(title)}</name></metadata>\n${[...wpts, ...trks].join("\n")}\n</gpx>\n`
}

export const EXPORTERS = {
  geojson: { label: "GeoJSON", ext: "geojson", type: "application/geo+json", build: toGeoJson },
  csv: { label: "CSV (points)", ext: "csv", type: "text/csv", build: toCsv },
  kml: { label: "KML", ext: "kml", type: "application/vnd.google-earth.kml+xml", build: toKml },
  gpx: { label: "GPX (points and lines)", ext: "gpx", type: "application/gpx+xml", build: toGpx },
}

export function downloadText(fileName, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }))
  const link = document.createElement("a")
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
