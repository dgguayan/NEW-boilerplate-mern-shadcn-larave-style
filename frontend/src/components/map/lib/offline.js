import { useEffect, useState } from "react"
import maplibregl from "maplibre-gl"

import { BASEMAPS, FONT, FONT_BOLD } from "./basemaps"
import { TILE_MAX_ZOOM, countTiles, tileUrl, tilesFor } from "./tiles"

export { countTiles, tilesFor }

/*
 * Offline map areas.
 *
 * Requests to OpenFreeMap (styles, tile index, vector tiles, sprites and fonts) go through a
 * MapLibre protocol handler. Tiles of areas the person saved are answered from the browser's
 * Cache Storage; everything else comes from the network as usual. Style files, sprites and fonts
 * are kept after each successful load so the four street-style base maps still draw offline.
 *
 * Only public map data is stored — never workspace places or anyone's location — so nothing
 * here is personal. Satellite and terrain imagery aren't saved (their providers don't allow
 * bulk downloads), and reloading the page while offline isn't supported: the app needs the
 * server to sign in.
 */

const PROTOCOL = "ofm"
const HOST = "tiles.openfreemap.org"
export const ASSET_CACHE = "map-assets-v1"
export const TILE_CACHE = "map-tiles-v1"
const AREAS_KEY = "map.offlineAreas.v1"
export const MAX_TILES = 4000
export const MAX_AREAS = 10
const GLYPH_RANGES = ["0-255", "256-511", "8192-8447"] // Latin, Latin Extended, punctuation

export const offlineSupported = typeof window !== "undefined" && "caches" in window

/** MapLibre `transformRequest`: route OpenFreeMap through the offline-aware handler. */
export function transformRequest(url) {
  if (offlineSupported && url.startsWith(`https://${HOST}/`)) return { url: `${PROTOCOL}://${url.slice("https://".length)}` }
  return undefined
}

const isTile = (url) => /\.pbf(\?|$)/.test(url) && !url.includes("/fonts/")

async function read(res, type) {
  if (type === "json") return res.json()
  if (type === "string") return res.text()
  return res.arrayBuffer() // tiles, fonts and sprite images (MapLibre decodes images itself)
}

/** The same z/x/y tile saved under any saved area's tile-set version. */
async function savedCopy(cache, url) {
  const m = url.match(/\/(\d+)\/(\d+)\/(\d+)\.pbf(\?|$)/)
  if (!m) return null
  const zxy = [Number(m[1]), Number(m[2]), Number(m[3])]
  for (const template of new Set(loadAreas().map((a) => a.template))) {
    const hit = await cache.match(tileUrl(template, zxy))
    if (hit) return hit
  }
  return null
}

let installed = false
export function installOfflineProtocol() {
  if (installed || !offlineSupported) return
  installed = true
  maplibregl.addProtocol(PROTOCOL, async (params, abortController) => {
    const url = `https://${params.url.slice(PROTOCOL.length + 3)}`
    const { signal } = abortController
    let res
    if (isTile(url)) {
      // Saved tiles first; otherwise the network, without storing (only saved areas are kept).
      const cache = await caches.open(TILE_CACHE)
      res = await cache.match(url)
      if (!res) {
        try {
          res = await fetch(url, { signal })
        } catch (err) {
          if (signal.aborted) throw err
          // Offline, and the map's tile set has a newer version than the one saved: same tile, older copy.
          res = await savedCopy(cache, url)
          if (!res) throw err
        }
      }
    } else {
      // Network first so updates arrive; the last good copy when offline.
      const cache = await caches.open(ASSET_CACHE)
      try {
        res = await fetch(url, { signal })
        if (res.ok) await cache.put(url, res.clone())
        else res = (await cache.match(url)) || res
      } catch (err) {
        if (signal.aborted) throw err
        res = await cache.match(url)
        if (!res) throw err
      }
    }
    if (!res.ok) throw Object.assign(new Error(`${res.status} ${url}`), { status: res.status, url })
    return { data: await read(res, params.type), cacheControl: res.headers.get("Cache-Control"), expires: res.headers.get("Expires") }
  })
}

/* ── Saved areas (their list lives in this browser) ───── */

export function loadAreas() {
  try {
    const list = JSON.parse(localStorage.getItem(AREAS_KEY) || "[]")
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
function saveAreas(list) {
  try {
    localStorage.setItem(AREAS_KEY, JSON.stringify(list))
  } catch {
    /* private mode: the tiles are still cached for this session */
  }
}

/** Fonts the style's labels ask for (literal font stacks only), plus the app's own. */
function fontsOf(style) {
  const stacks = new Set([FONT.join(","), FONT_BOLD.join(",")])
  for (const layer of style.layers || []) {
    const f = layer.layout?.["text-font"]
    if (Array.isArray(f) && f.every((x) => typeof x === "string")) stacks.add(f.join(","))
  }
  return [...stacks]
}

async function keep(cache, url, signal) {
  if (await cache.match(url)) return 0
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`${res.status}`)
  const size = Number(res.headers.get("Content-Length")) || 0
  await cache.put(url, res)
  return size
}

/** Styles, tile indexes, sprites and fonts of every street-style base map. */
async function keepStyleAssets(signal) {
  const cache = await caches.open(ASSET_CACHE)
  let bytes = 0
  let template = null
  for (const b of BASEMAPS.filter((x) => x.vector && typeof x.style === "string")) {
    const res = await fetch(b.style, { signal })
    if (!res.ok) throw new Error(`style ${res.status}`)
    await cache.put(b.style, res.clone())
    const style = await res.json()
    for (const source of Object.values(style.sources || {})) {
      if (source.type !== "vector" || !source.url?.startsWith(`https://${HOST}/`)) continue
      const tj = await fetch(source.url, { signal })
      if (!tj.ok) throw new Error(`tile index ${tj.status}`)
      await cache.put(source.url, tj.clone())
      template ||= (await tj.json()).tiles?.[0]
    }
    const sprites = Array.isArray(style.sprite) ? style.sprite.map((s) => s.url) : style.sprite ? [style.sprite] : []
    for (const s of sprites) for (const suffix of [".json", ".png", "@2x.json", "@2x.png"]) bytes += await keep(cache, `${s}${suffix}`, signal).catch(() => 0)
    if (style.glyphs) {
      for (const stack of fontsOf(style)) {
        for (const range of GLYPH_RANGES) bytes += await keep(cache, style.glyphs.replace("{fontstack}", stack).replace("{range}", range), signal).catch(() => 0)
      }
    }
  }
  if (!template) throw new Error("The map's tile index couldn't be read.")
  return { bytes, template }
}

/**
 * Downloads an area for offline use. `onProgress(done, total)`; abort with `signal`.
 * Returns the saved area's record.
 */
export async function saveArea({ name, bounds }, { signal, onProgress } = {}) {
  const total = countTiles(bounds)
  if (total > MAX_TILES) throw new Error(`That's ${total.toLocaleString()} map tiles; the limit is ${MAX_TILES.toLocaleString()}. Zoom in to save a smaller area.`)
  const existing = loadAreas()
  if (existing.length >= MAX_AREAS) throw new Error(`You can keep ${MAX_AREAS} offline areas. Delete one first.`)
  navigator.storage?.persist?.().catch(() => {})

  const assets = await keepStyleAssets(signal)
  const cache = await caches.open(TILE_CACHE)
  const tiles = tilesFor(bounds)
  const added = [] // tiles this download stored, removed again if it doesn't finish
  let done = 0
  let bytes = assets.bytes
  let failed = 0
  let stop = null // the error that ends every worker (cancel, storage full)
  const queue = [...tiles]
  const worker = async () => {
    while (queue.length && !stop) {
      if (signal?.aborted) stop = new DOMException("Cancelled", "AbortError")
      if (stop) break
      const url = tileUrl(assets.template, queue.shift())
      try {
        if (!(await cache.match(url))) {
          const res = await fetch(url, { signal })
          if (!res.ok) throw new Error(`${res.status}`)
          bytes += Number(res.headers.get("Content-Length")) || 0
          await cache.put(url, res)
          added.push(url)
        }
      } catch (err) {
        if (signal?.aborted) stop = new DOMException("Cancelled", "AbortError")
        else if (err?.name === "QuotaExceededError") stop = new Error("This browser is out of storage space for offline maps. Delete an offline area or free up space, then try again.")
        else failed++
      }
      done++
      onProgress?.(done, tiles.length)
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  if (!stop && failed > tiles.length / 10) stop = new Error(`${failed} of ${tiles.length} map tiles couldn't be downloaded. Check your connection and try again.`)
  if (stop) {
    // Don't leave tiles behind that no saved area accounts for.
    const kept = new Set(existing.flatMap((a) => tilesFor(a.bounds, a.maxZoom).map((t) => tileUrl(a.template, t))))
    await Promise.all(added.filter((u) => !kept.has(u)).map((u) => cache.delete(u))).catch(() => {})
    throw stop
  }

  const area = { id: `area-${Date.now()}`, name, bounds, maxZoom: TILE_MAX_ZOOM, tiles: tiles.length, failed, bytes, template: assets.template, savedAt: new Date().toISOString() }
  saveAreas([area, ...existing])
  return area
}

/** Removes an area and the tiles no other saved area uses. */
export async function deleteArea(id) {
  const areas = loadAreas()
  const area = areas.find((a) => a.id === id)
  const rest = areas.filter((a) => a.id !== id)
  saveAreas(rest)
  if (!area || !offlineSupported) return
  const keepUrls = new Set(rest.flatMap((a) => tilesFor(a.bounds, a.maxZoom).map((t) => tileUrl(a.template, t))))
  const cache = await caches.open(TILE_CACHE)
  await Promise.all(tilesFor(area.bounds, area.maxZoom).map((t) => tileUrl(area.template, t)).filter((u) => !keepUrls.has(u)).map((u) => cache.delete(u)))
}

/** Is a point inside any saved area? (So the page can say what still works offline.) */
export const inSavedArea = (areas, { lng, lat }) => areas.some(({ bounds: [w, s, e, n] }) => lng >= w && lng <= e && lat >= s && lat <= n)

export async function storageEstimate() {
  try {
    const { usage, quota } = (await navigator.storage?.estimate?.()) || {}
    return usage != null ? { usage, quota } : null
  } catch {
    return null
  }
}

/** true / false as the browser reports the connection. */
export function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false))
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener("online", on)
    window.addEventListener("offline", off)
    return () => {
      window.removeEventListener("online", on)
      window.removeEventListener("offline", off)
    }
  }, [])
  return online
}
