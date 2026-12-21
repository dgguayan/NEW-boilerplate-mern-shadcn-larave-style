import { useCallback, useMemo, useRef, useState } from "react"
import { DndContext, KeyboardSensor, PointerSensor, useDraggable, useSensor, useSensors } from "@dnd-kit/core"
import { CSS } from "@dnd-kit/utilities"

import { announce, cellDelta, COLS, place, resizeTo, stackOrder } from "./dashboardLayout.js"

export const ROW = 96
export const GAP = 12

const [MOVE, SIZE] = ["move:", "size:"]
const idOf = (activeId) => String(activeId).slice(MOVE.length)

/** One widget's cell in the grid, with the two handles an editor can drag (or reach with the keyboard). */
function Cell({ widget, editing, children }) {
  const move = useDraggable({ id: `${MOVE}${widget.id}`, disabled: !editing })
  const size = useDraggable({ id: `${SIZE}${widget.id}`, disabled: !editing })
  return (
    <div
      ref={move.setNodeRef}
      className="relative min-w-0"
      style={{
        gridColumn: `${widget.x + 1} / span ${widget.w}`,
        gridRow: `${widget.y + 1} / span ${widget.h}`,
        transform: CSS.Translate.toString(move.transform),
        zIndex: move.isDragging || size.isDragging ? 30 : undefined,
        opacity: move.isDragging ? 0.85 : undefined,
      }}
    >
      {children({
        moveHandle: { ref: move.setActivatorNodeRef, ...move.attributes, ...move.listeners, dragging: move.isDragging },
        sizeHandle: { ref: size.setActivatorNodeRef, ...size.attributes, ...size.listeners, dragging: size.isDragging },
      })}
    </div>
  )
}

/**
 * The 12-column grid. In edit mode a widget moves and resizes with dnd-kit, snapping to whole cells: a dashed outline shows where it
 * will land, and the others make room. The keyboard works too: Space on a handle picks it up, an arrow moves it one cell, Space drops it.
 * `render(widget, handles)` draws a widget; `onChange(widgets)` receives the new layout. On a phone (`stacked`) the widgets
 * simply follow each other, top to bottom and left to right, with no editing.
 */
export function DashboardGrid({ widgets, editing, stacked, titleOf, onChange, render }) {
  const gridRef = useRef(null)
  const [ghost, setGhost] = useState(null)
  // The last place a drag would land: the announcements only get the active item, not how far it moved.
  const landing = useRef(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: (event, { currentCoordinates }) => {
        const { col, row } = strides()
        const step = { ArrowRight: [col, 0], ArrowLeft: [-col, 0], ArrowDown: [0, row], ArrowUp: [0, -row] }[event.code]
        return step ? { x: currentCoordinates.x + step[0], y: currentCoordinates.y + step[1] } : undefined
      },
    }),
  )

  // A cell and its gap, in pixels, from the grid as it is on screen now.
  function strides() {
    const width = gridRef.current?.getBoundingClientRect().width || 0
    return { col: (width + GAP) / COLS, row: ROW + GAP }
  }

  // What a drag so far would do: the new layout, and the moved widget's final place.
  const effect = useCallback((active, delta) => {
    const id = idOf(active.id)
    const current = widgets.find((w) => w.id === id)
    if (!current) return null
    const { col, row } = strides()
    const { dx, dy } = cellDelta(delta.x, delta.y, col, row)
    const next = String(active.id).startsWith(MOVE)
      ? place(widgets, id, { x: current.x + dx, y: current.y + dy })
      : resizeTo(widgets, id, current.w + dx, current.h + dy)
    return { id, next, rect: next.find((w) => w.id === id) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [widgets])

  const titles = useMemo(() => new Map(widgets.map((w) => [w.id, titleOf(w)])), [widgets, titleOf])
  const say = (active, verb) => {
    const rect = landing.current
    return rect ? `${verb} ${announce(titles.get(idOf(active.id)), rect)}` : undefined
  }
  const announcements = {
    onDragStart: ({ active }) => { landing.current = widgets.find((w) => w.id === idOf(active.id)) || null; return `Picked up ${titles.get(idOf(active.id)) || "widget"} to ${String(active.id).startsWith(MOVE) ? "move" : "resize"} it.` },
    onDragMove: ({ active }) => say(active, "Now"),
    onDragEnd: ({ active }) => say(active, "Dropped."),
    onDragCancel: ({ active }) => `Cancelled. ${titles.get(idOf(active.id)) || "The widget"} stays where it was.`,
  }

  const onMove = ({ active, delta }) => {
    const rect = effect(active, delta)?.rect || null
    landing.current = rect
    setGhost(rect)
  }
  const onEnd = ({ active, delta }) => {
    const result = effect(active, delta)
    landing.current = result?.rect || null
    setGhost(null)
    if (!result) return
    const before = widgets.map((w) => `${w.x},${w.y},${w.w},${w.h}`).join("|")
    if (result.next.map((w) => `${w.x},${w.y},${w.w},${w.h}`).join("|") !== before) onChange(result.next)
  }

  if (stacked) {
    return (
      <div className="grid gap-3">
        {stackOrder(widgets).map((widget) => (
          <div key={widget.id} className="flex min-w-0 flex-col" style={{ minHeight: Math.min(widget.h, 4) * ROW }}>{render(widget, {})}</div>
        ))}
      </div>
    )
  }

  return (
    <DndContext
      sensors={sensors}
      accessibility={{
        announcements,
        screenReaderInstructions: { draggable: "Press space to pick this up. Then use the arrow keys to go one cell at a time, space to drop it, or escape to cancel." },
      }}
      onDragMove={onMove}
      onDragEnd={onEnd}
      onDragCancel={() => setGhost(null)}
    >
      <div ref={gridRef} className="relative grid" style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))`, gridAutoRows: `${ROW}px`, gap: GAP }}>
        {ghost && (
          <div
            aria-hidden="true"
            className="pointer-events-none rounded-xl border-2 border-dashed border-primary/60 bg-primary/5"
            style={{ gridColumn: `${ghost.x + 1} / span ${ghost.w}`, gridRow: `${ghost.y + 1} / span ${ghost.h}` }}
          />
        )}
        {widgets.map((widget) => (
          <Cell key={widget.id} widget={widget} editing={editing}>{(handles) => render(widget, handles)}</Cell>
        ))}
      </div>
    </DndContext>
  )
}
