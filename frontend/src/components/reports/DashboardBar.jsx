import { useEffect, useState } from "react"
import { RotateCcw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Pick } from "./FilterBar.jsx"
import { COMPARES, CURRENCIES, PRESETS } from "./params.js"

const OWN = "own"

/**
 * The dashboard's range and filters. While none is set, each widget keeps its own range and filters; one that is set replaces the
 * widgets' ranges and is applied to every widget whose data has that filter. `override` is what is in effect (see `readOverride`),
 * `setParams(patch)` writes the choice to the address.
 */
export function DashboardBar({ override, people, seesMoney, zone, canSave, saving, onChange, onReset, onSave }) {
  const [tag, setTag] = useState(override.filters.tag || "")
  useEffect(() => setTag(override.filters.tag || ""), [override.filters.tag])
  const range = override.range
  const days = override.custom || (range?.from ? range : null)
  const value = days ? "custom" : !range ? OWN : range.preset
  const commitTag = () => tag.trim() !== (override.filters.tag || "") && onChange({ tag: tag.trim() })

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" data-print-hide>
      <Select value={value} onValueChange={(next) => onChange({ range: next === OWN ? "" : next, ...(next === "custom" && { from: "", to: "" }) })}>
        <SelectTrigger id="dashboard-range" size="sm" className="w-52" aria-label="Date range for all widgets">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={OWN}>Each widget’s own range</SelectItem>
          {PRESETS.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {days && (
        <>
          <Input type="date" className="h-7 w-36" aria-label="From date" value={days.from || ""} max={days.to || undefined} onChange={(e) => onChange({ from: e.target.value })} />
          <Input type="date" className="h-7 w-36" aria-label="To date" value={days.to || ""} min={days.from || undefined} onChange={(e) => onChange({ to: e.target.value })} />
        </>
      )}
      {range && <Pick label="Compare with" value={override.compare} all="No comparison" options={COMPARES} onChange={(compare) => onChange({ compare })} className="w-48" />}
      <Pick label="Owner" value={override.filters.owner} all="All owners" options={people.members.map((m) => ({ value: m.id, label: m.name }))} onChange={(owner) => onChange({ owner })} />
      <Pick label="Team" value={override.filters.team} all="All teams" options={people.teams.map((t) => ({ value: t._id, label: t.name }))} onChange={(team) => onChange({ team })} />
      <Pick label="Client" value={override.filters.client} all="All clients" options={people.clients.map((c) => ({ value: c._id, label: c.name }))} onChange={(client) => onChange({ client })} />
      <Input className="h-7 w-28" placeholder="Tag" aria-label="Tag" value={tag} onChange={(e) => setTag(e.target.value)} onBlur={commitTag} onKeyDown={(e) => e.key === "Enter" && commitTag()} />
      {seesMoney && <Pick label="Currency" value={override.filters.currency} all="All currencies" options={CURRENCIES.map((c) => ({ value: c, label: c }))} onChange={(currency) => onChange({ currency })} className="w-32" />}
      {override.active && (
        <Button variant="ghost" size="sm" onClick={onReset}><RotateCcw data-icon="inline-start" /> Reset</Button>
      )}
      {canSave && <Button variant="outline" size="sm" onClick={onSave} disabled={saving}>Save as the dashboard’s settings</Button>}
      <span className="text-xs text-muted-foreground">
        {override.active ? "Widgets with a different range or filters follow these." : "Each widget keeps its own range and filters."} Times in {zone}
      </span>
    </div>
  )
}

