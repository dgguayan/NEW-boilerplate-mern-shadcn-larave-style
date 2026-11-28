/*
 * Base maps. All free and keyless:
 *   OpenFreeMap vector styles (OpenStreetMap data) — street, light, dark, bright
 *   OpenTopoMap raster — terrain with contours
 *   Esri World Imagery raster — satellite (free with attribution; Esri's terms apply to
 *   production and commercial use, so check them before relying on it)
 * Vector styles share the "openmaptiles" source, which the app's own 3D-building and boundary
 * layers use. Raster styles have no such data, so those options are unavailable on them.
 */

export const GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf"
export const FONT = ["Noto Sans Regular"]
export const FONT_BOLD = ["Noto Sans Bold"]

const OSM = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'

function rasterStyle(id, tiles, attribution, maxzoom = 19) {
  return {
    version: 8,
    glyphs: GLYPHS,
    sources: { [id]: { type: "raster", tiles, tileSize: 256, attribution, maxzoom } },
    layers: [{ id: `${id}-base`, type: "raster", source: id }],
  }
}

export const BASEMAPS = [
  { id: "streets", label: "Streets", vector: true, style: "https://tiles.openfreemap.org/styles/liberty", theme: "light", note: "OpenFreeMap · OpenStreetMap data" },
  { id: "light", label: "Light", vector: true, style: "https://tiles.openfreemap.org/styles/positron", theme: "light", note: "Quiet background for your data" },
  { id: "dark", label: "Dark", vector: true, style: "https://tiles.openfreemap.org/styles/dark", theme: "dark", note: "For dark mode and night use" },
  { id: "bright", label: "Bright", vector: true, style: "https://tiles.openfreemap.org/styles/bright", theme: "light", note: "Colourful, detailed labels" },
  {
    id: "terrain",
    label: "Terrain",
    vector: false,
    theme: "light",
    note: "OpenTopoMap: contours and relief",
    style: rasterStyle(
      "opentopomap",
      ["a", "b", "c"].map((s) => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`),
      `Map: © <a href="https://opentopomap.org" target="_blank" rel="noopener">OpenTopoMap</a> (CC-BY-SA) · ${OSM} · SRTM`,
      17
    ),
  },
  {
    id: "satellite",
    label: "Satellite",
    vector: false,
    theme: "dark",
    note: "Esri World Imagery — check Esri's terms before production use",
    style: rasterStyle(
      "esri-imagery",
      ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      19
    ),
  },
]

export const basemapById = (id) => BASEMAPS.find((b) => b.id === id) || BASEMAPS[0]
