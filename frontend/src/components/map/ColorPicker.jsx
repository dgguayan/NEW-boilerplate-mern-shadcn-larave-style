import { useRef } from "react"

import { cn } from "@/lib/utils"

/** The colours a drawing or collection can wear, each with the name a screen reader announces. */
export const COLORS = [
  { value: "#257de0", name: "Blue" },
  { value: "#f47230", name: "Orange" },
  { value: "#00b894", name: "Teal" },
  { value: "#f2a600", name: "Yellow" },
  { value: "#ee7fac", name: "Pink" },
  { value: "#008a17", name: "Green" },
  { value: "#6a4ce2", name: "Purple" },
  { value: "#ec4647", name: "Red" },
]
export const DEFAULT_COLOR = COLORS[0].value

/** A radio group of swatches: one tab stop, arrow keys move between colours. */
export function ColorPicker({ value, onChange, label = "Color" }) {
  const refs = useRef([])
  const current = Math.max(0, COLORS.findIndex((c) => c.value === value))
  const onKeyDown = (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = (current + step + COLORS.length) % COLORS.length
    onChange(COLORS[next].value)
    refs.current[next]?.focus()
  }
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-1.5" onKeyDown={onKeyDown}>
      {COLORS.map((c, i) => (
        <button
          key={c.value}
          ref={(el) => (refs.current[i] = el)}
          type="button"
          role="radio"
          aria-checked={value === c.value}
          aria-label={c.name}
          title={c.name}
          tabIndex={i === current ? 0 : -1}
          onClick={() => onChange(c.value)}
          className={cn("size-6 rounded-full border-2 border-background outline-none ring-offset-1 focus-visible:ring-2 focus-visible:ring-ring", value === c.value && "ring-2 ring-foreground")}
          style={{ background: c.value }}
        />
      ))}
    </div>
  )
}
