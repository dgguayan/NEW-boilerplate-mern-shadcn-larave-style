/* Web-mercator tile maths for offline areas (no browser APIs, so it's unit-tested). */

export const TILE_MAX_ZOOM = 14 // OpenFreeMap's vector tiles stop here; closer views reuse them

const tileX = (lng, z) => Math.min(2 ** z - 1, Math.max(0, Math.floor(((lng + 180) / 360) * 2 ** z)))
const tileY = (lat, z) => {
  const r = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
  return Math.min(2 ** z - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z)))
}

/** [z, x, y] of every tile covering bounds [west, south, east, north] from zoom 0 to maxZoom. */
export function tilesFor([w, s, e, n], maxZoom = TILE_MAX_ZOOM) {
  const out = []
  for (let z = 0; z <= maxZoom; z++) {
    for (let x = tileX(w, z); x <= tileX(e, z); x++) for (let y = tileY(n, z); y <= tileY(s, z); y++) out.push([z, x, y])
  }
  return out
}

export function countTiles([w, s, e, n], maxZoom = TILE_MAX_ZOOM) {
  let count = 0
  for (let z = 0; z <= maxZoom; z++) count += (tileX(e, z) - tileX(w, z) + 1) * (tileY(s, z) - tileY(n, z) + 1)
  return count
}

export const tileUrl = (template, [z, x, y]) => template.replace("{z}", z).replace("{x}", x).replace("{y}", y)

