import { along, length as turfLength, lineString } from "@turf/turf"

/*
 * Elevation along a line, read from Mapzen/Tilezen terrain tiles (AWS Open Data, "terrarium"
 * encoding: elevation = R·256 + G + B/256 − 32768 metres). Free to use with attribution.
 */

export const TERRAIN_TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
export const TERRAIN_ATTRIBUTION = "Terrain: Mapzen terrain tiles on AWS Open Data (SRTM, GMTED and others)"
const ZOOM = 12
const SIZE = 256

function tileOf(lng, lat) {
  const n = 2 ** ZOOM
  const x = ((lng + 180) / 360) * n
  const r = (lat * Math.PI) / 180
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n
  return { x: Math.floor(x), y: Math.floor(y), px: Math.floor((x % 1) * SIZE), py: Math.floor((y % 1) * SIZE) }
}

async function loadTile(x, y) {
  const img = new Image()
  img.crossOrigin = "anonymous"
  img.src = TERRAIN_TILES.replace("{z}", ZOOM).replace("{x}", x).replace("{y}", y)
  await img.decode()
  const canvas = document.createElement("canvas")
  canvas.width = SIZE
  canvas.height = SIZE
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  ctx.drawImage(img, 0, 0)
  return ctx.getImageData(0, 0, SIZE, SIZE).data
}

/** Decodes one terrarium pixel. */
export const terrariumElevation = (r, g, b) => r * 256 + g + b / 256 - 32768

/** Totals of a profile: lowest, highest, climb and descent (metres). */
export function profileStats(samples) {
  let gain = 0
  let loss = 0
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i].elevation - samples[i - 1].elevation
    if (d > 0) gain += d
    else loss -= d
  }
  const values = samples.map((s) => s.elevation)
  return { min: Math.min(...values), max: Math.max(...values), gain, loss }
}

/**
 * Samples elevation every so often along a [lng, lat] line (about 100 points).
 * @returns {Promise<{ distance: number, elevation: number }[]>} distance in metres from the start
 */
export async function elevationProfile(coordinates, samples = 100) {
  const line = lineString(coordinates)
  const total = turfLength(line, { units: "meters" })
  const points = Array.from({ length: samples + 1 }, (_, i) => {
    const distance = (total * i) / samples
    const [lng, lat] = along(line, distance, { units: "meters" }).geometry.coordinates
    return { distance, lng, lat }
  })
  const tiles = new Map()
  for (const p of points) {
    const t = tileOf(p.lng, p.lat)
    p.tile = `${t.x}/${t.y}`
    p.px = t.px
    p.py = t.py
    if (!tiles.has(p.tile)) tiles.set(p.tile, { x: t.x, y: t.y })
  }
  if (tiles.size > 60) throw new Error("This route is too long for an elevation profile.")
  const pixels = new Map()
  await Promise.all([...tiles].map(async ([key, t]) => pixels.set(key, await loadTile(t.x, t.y))))
  return points.map((p) => {
    const data = pixels.get(p.tile)
    const i = (p.py * SIZE + p.px) * 4
    return { distance: p.distance, elevation: terrariumElevation(data[i], data[i + 1], data[i + 2]) }
  })
}
