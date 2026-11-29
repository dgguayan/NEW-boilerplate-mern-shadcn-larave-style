import { useState } from "react"
import { Printer } from "lucide-react"

import { Button } from "@/components/ui/button"
import { fieldClass } from "@/components/admin/shared"
import { useMapWorkspace } from "./MapContext"

/** Options for the printed page, then the browser's print dialog ("Save as PDF" makes a PDF). */
export function PrintOptions() {
  const { setPrinting, directions, filtered } = useMapWorkspace()
  const hasRoute = Boolean(directions.result)
  const [opts, setOpts] = useState({ title: "", notes: "", paper: "letter", orientation: "landscape", legend: true, places: true, route: true })
  const set = (patch) => setOpts((o) => ({ ...o, ...patch }))
  const check = (key, label, disabled, hint) => (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-0.5" checked={opts[key] && !disabled} disabled={disabled} onChange={(e) => set({ [key]: e.target.checked })} />
      <span>
        {label}
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  )

  return (
    <form
      className="space-y-2 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault()
        setPrinting({ ...opts, title: opts.title.trim(), notes: opts.notes.trim(), route: opts.route && hasRoute })
      }}
    >
      <div>
        <label htmlFor="print-title" className="mb-1 block text-sm font-medium">
          Title
        </label>
        <input id="print-title" className={fieldClass} placeholder="Map" maxLength={120} value={opts.title} onChange={(e) => set({ title: e.target.value })} />
      </div>
      <div>
        <label htmlFor="print-notes" className="mb-1 block text-sm font-medium">
          Notes <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea id="print-notes" rows={2} className={fieldClass} maxLength={1000} value={opts.notes} onChange={(e) => set({ notes: e.target.value })} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="print-paper" className="mb-1 block text-sm font-medium">
            Paper
          </label>
          <select id="print-paper" className={fieldClass} value={opts.paper} onChange={(e) => set({ paper: e.target.value })}>
            <option value="letter">Letter</option>
            <option value="A4">A4</option>
            <option value="legal">Legal</option>
            <option value="A3">A3</option>
          </select>
        </div>
        <div>
          <label htmlFor="print-orientation" className="mb-1 block text-sm font-medium">
            Orientation
          </label>
          <select id="print-orientation" className={fieldClass} value={opts.orientation} onChange={(e) => set({ orientation: e.target.value })}>
            <option value="landscape">Landscape</option>
            <option value="portrait">Portrait</option>
          </select>
        </div>
      </div>
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-sm font-medium">Include</legend>
        {check("legend", "Legend of place categories")}
        {check("places", "List of the places in view", !filtered.length, "Up to 60, as filtered in Explore.")}
        {check("route", "Route and its steps", !hasRoute, hasRoute ? null : "Plan a route in Directions first.")}
      </fieldset>
      <Button type="submit" size="sm">
        <Printer data-icon="inline-start" />
        Print or save as PDF
      </Button>
      <p className="text-xs text-muted-foreground">The page always carries a north arrow, a scale bar, the date and the map's attribution. To get a PDF, choose “Save as PDF” as the printer.</p>
    </form>
  )
}
