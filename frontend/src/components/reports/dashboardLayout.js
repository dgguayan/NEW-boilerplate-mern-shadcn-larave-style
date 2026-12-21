// The dashboard grid: 12 columns, a widget is 1 to 12 columns wide and 1 to 8 rows high, and none overlap.
// A moved or resized widget keeps the place it was given; the others settle around it, going down only as far as they must
// and then up as far as they can, so the same move always gives the same layout. Pure, so it is tested without a browser.

export const COLS = 12
export const MIN_W = 1
export const MAX_W = 12
export const MIN_H = 1
export const MAX_H = 8

const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
const whole = (n, fallback) => (Number.isFinite(Number(n)) ? Math.round(Number(n)) : fallback)

/** A widget with its position and size forced onto the grid. */
export function clampRect(widget) {
  const w = clamp(whole(widget.w, 4), MIN_W, MAX_W)
  const h = clamp(whole(widget.h, 3), MIN_H, MAX_H)
  const x = clamp(whole(widget.x, 0), 0, COLS - w)
  const y = Math.max(0, whole(widget.y, 0))
  return { ...widget, x, y, w, h }
}

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

// Places widgets one by one in the given order, each as high as it can go. `fixed` is already in place and is not moved.
function settle(order, fixed = []) {
  const placed = [...fixed]
  const rows = new Map(fixed.map((item) => [item.id, item]))
  for (const item of order) {
    let y = 0
    // Moving up past something can free a row that an earlier check ruled out, so look again until nothing changes.
    for (let guard = 0; guard < 200; guard += 1) {
      const hit = placed.find((other) => overlaps({ ...item, y }, other))
      if (!hit) break
      y = hit.y + hit.h
    }
    const out = { ...item, y }
    placed.push(out)
    rows.set(item.id, out)
  }
  return rows
}

const byPosition = (a, b) => a.y - b.y || a.x - b.x

/** Every widget as high as it can go, with overlaps pulled apart in y, x order. The input order is kept. */
export function compact(widgets) {
  const items = widgets.map(clampRect)
  const index = new Map(items.map((item, i) => [item.id, i]))
  const rows = settle([...items].sort((a, b) => byPosition(a, b) || index.get(a.id) - index.get(b.id)))
  return items.map((item) => rows.get(item.id))
}

/**
 * The layout after `movedId` was put where its own x, y, w and h say. It keeps that place first; the others settle around it
 * (pushed down if they are in the way), and then everything is lifted as high as it can go.
 */
export function arrange(widgets, movedId) {
  const items = widgets.map(clampRect)
  const moved = items.find((item) => item.id === movedId)
  if (!moved) return compact(items)
  const index = new Map(items.map((item, i) => [item.id, i]))
  const others = items.filter((item) => item.id !== movedId).sort((a, b) => byPosition(a, b) || index.get(a.id) - index.get(b.id))
  const first = settle(others, [moved])
  return compact(items.map((item) => first.get(item.id) || item))
}

/** Sets a widget's place and size outright (a drag that ended). */
export function place(widgets, id, rect) {
  return arrange(widgets.map((item) => (item.id === id ? { ...item, ...rect } : item)), id)
}

/** Resizes from the widget's own top left corner to `w` by `h` cells, never past the right edge. */
export function resizeTo(widgets, id, w, h) {
  const item = widgets.find((i) => i.id === id)
  return item ? place(widgets, id, { w: clamp(whole(w, item.w), MIN_W, COLS - item.x), h }) : compact(widgets)
}

/** A drag in pixels as whole cells. `colStride` and `rowStride` are a cell plus its gap. */
export function cellDelta(dxPx, dyPx, colStride, rowStride) {
  const cells = (px, stride) => (stride > 0 ? Math.round(px / stride) || 0 : 0)
  return { dx: cells(dxPx, colStride), dy: cells(dyPx, rowStride) }
}

/** How a phone stacks widgets: top to bottom, left to right. */
export const stackOrder = (widgets) => [...widgets].sort(byPosition)

/** What a screen reader hears after a move or a resize. */
export const announce = (title, widget) => `${title}: column ${widget.x + 1}, row ${widget.y + 1}, ${widget.w} ${widget.w === 1 ? "column" : "columns"} wide, ${widget.h} ${widget.h === 1 ? "row" : "rows"} high.`

export const MAX_WIDGETS = 24
const NEW_SIZE = { w: 6, h: 3 }

/** The widgets with `widget` added under the others (6 by 3). A full dashboard refuses. */
export function addWidget(widgets, widget) {
  if (widgets.length >= MAX_WIDGETS) throw Object.assign(new Error(`This dashboard already has ${MAX_WIDGETS} widgets.`), { code: "dashboard-full" })
  const bottom = widgets.reduce((max, item) => Math.max(max, item.y + item.h), 0)
  return compact([...widgets, { ...widget, x: 0, y: bottom, ...NEW_SIZE }])
}

/** The widgets without one, the rest closing the gap. */
export const removeWidget = (widgets, id) => compact(widgets.filter((item) => item.id !== id))
