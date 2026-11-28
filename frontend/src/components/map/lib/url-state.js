/*
 * The map's view in the URL, so a link reopens the same place:
 *   ?at=lat,lng,zoom[,bearing,pitch]&style=…&layers=a,b&place=<id>&q=…&cat=a,b&panel=…
 * Personal items are never put in a link by id unless their owner shared them.
 */

const round = (n, d) => Number(n.toFixed(d))

export function readMapUrl(params) {
  const out = {}
  const at = (params.get("at") || "").split(",").map(Number)
  if (at.length >= 3 && at.slice(0, 3).every(Number.isFinite) && Math.abs(at[0]) <= 90 && Math.abs(at[1]) <= 180) {
    out.view = { lat: at[0], lng: at[1], zoom: Math.min(22, Math.max(0, at[2])), bearing: Number.isFinite(at[3]) ? at[3] : 0, pitch: Number.isFinite(at[4]) ? Math.min(85, Math.max(0, at[4])) : 0 }
  }
  for (const key of ["style", "place", "q", "panel", "route", "collection", "drawing"]) {
    const v = params.get(key)
    if (v) out[key] = v.slice(0, 200)
  }
  for (const key of ["layers", "cat"]) {
    const v = params.get(key)
    if (v) out[key] = v.split(",").filter(Boolean).slice(0, 50)
  }
  return out
}

export function writeMapUrl(state) {
  const params = new URLSearchParams()
  if (state.view) {
    const { lat, lng, zoom, bearing = 0, pitch = 0 } = state.view
    const parts = [round(lat, 5), round(lng, 5), round(zoom, 2)]
    if (bearing || pitch) parts.push(round(bearing, 1), round(pitch, 1))
    params.set("at", parts.join(","))
  }
  for (const key of ["style", "place", "q", "panel", "route", "collection", "drawing"]) if (state[key]) params.set(key, state[key])
  for (const key of ["layers", "cat"]) if (state[key]?.length) params.set(key, state[key].join(","))
  return params
}
