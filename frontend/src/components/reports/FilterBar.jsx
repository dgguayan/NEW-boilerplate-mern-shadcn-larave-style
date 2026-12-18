import { useEffect, useState } from "react"
import { RotateCcw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { COMPARES, FILTERS_BY_TAB, PRESETS } from "./params.js"

const ALL = "all"
const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "JPY", "PHP", "SGD"]

/** A control that is switched off on tabs that do not use it, with the reason on hover and focus. */
function Gate({ used, children }) {
  if (used) return children
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-flex rounded-lg focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{children}</span>
      </TooltipTrigger>
      <TooltipContent>Not used on this tab</TooltipContent>
    </Tooltip>
  )
}

function Pick({ label, value, options, all, onChange, disabled, className = "w-36" }) {
  return (
    <Select value={value || ALL} onValueChange={(next) => onChange(next === ALL ? "" : next)} disabled={disabled}>
      <SelectTrigger size="sm" className={className} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{all}</SelectItem>
        {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/** Range, comparison and filters for the whole page. The values live in the address bar; `onChange(patch)` writes them. */
export function FilterBar({ params, tab, zone, seesMoney, onChange, onReset, canReset, resetLabel = "Reset", people }) {
  const { members, clients, teams } = people
  const [tag, setTag] = useState(params.tag)

  useEffect(() => setTag(params.tag), [params.tag])

  const used = FILTERS_BY_TAB[tab] || []
  const dirty = canReset ?? (params.range !== "last90" || params.compare || params.owner || params.team || params.client || params.tag || params.currency)
  const commitTag = () => tag.trim() !== params.tag && onChange({ tag: tag.trim() })

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" data-print-hide>
      {params.asOf ? (
        // An "as of now" report reads every record as it stands today: there is no range or comparison to choose.
        <span id="reports-range" tabIndex={0} className="inline-flex h-7 items-center rounded-lg border px-2.5 text-sm text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" title="This report shows figures as they are now, so a date range doesn’t apply.">As of now</span>
      ) : (
        <Select value={params.range} onValueChange={(range) => onChange({ range })}>
          <SelectTrigger id="reports-range" size="sm" className="w-40" aria-label="Date range">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PRESETS.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
      {!params.asOf && params.range === "custom" && (
        <>
          <Input type="date" className="h-7 w-36" aria-label="From date" value={params.from} max={params.to || undefined} onChange={(e) => onChange({ from: e.target.value })} />
          <Input type="date" className="h-7 w-36" aria-label="To date" value={params.to} min={params.from || undefined} onChange={(e) => onChange({ to: e.target.value })} />
        </>
      )}
      {!params.asOf && <Pick label="Compare with" value={params.compare} all="No comparison" options={COMPARES} onChange={(compare) => onChange({ compare })} className="w-48" />}
      <Gate used={used.includes("owner")}>
        <Pick label="Owner" value={params.owner} all="All owners" options={members.map((m) => ({ value: m.id, label: m.name }))} onChange={(owner) => onChange({ owner })} disabled={!used.includes("owner")} />
      </Gate>
      <Gate used={used.includes("team")}>
        <Pick label="Team" value={params.team} all="All teams" options={teams.map((t) => ({ value: t._id, label: t.name }))} onChange={(team) => onChange({ team })} disabled={!used.includes("team")} />
      </Gate>
      <Gate used={used.includes("client")}>
        <Pick label="Client" value={params.client} all="All clients" options={clients.map((c) => ({ value: c._id, label: c.name }))} onChange={(client) => onChange({ client })} disabled={!used.includes("client")} />
      </Gate>
      <Gate used={used.includes("tag")}>
        <Input
          className="h-7 w-28"
          placeholder="Tag"
          aria-label="Tag"
          value={tag}
          disabled={!used.includes("tag")}
          onChange={(e) => setTag(e.target.value)}
          onBlur={commitTag}
          onKeyDown={(e) => e.key === "Enter" && commitTag()}
        />
      </Gate>
      {seesMoney && (
        <Gate used={used.includes("currency")}>
          <Pick label="Currency" value={params.currency} all="All currencies" options={CURRENCIES.map((c) => ({ value: c, label: c }))} onChange={(currency) => onChange({ currency })} disabled={!used.includes("currency")} className="w-32" />
        </Gate>
      )}
      {dirty && (
        <Button variant="ghost" size="sm" onClick={onReset}>
          <RotateCcw data-icon="inline-start" />
          {resetLabel}
        </Button>
      )}
      <span className="text-xs text-muted-foreground">Times in {zone}</span>
    </div>
  )
}
