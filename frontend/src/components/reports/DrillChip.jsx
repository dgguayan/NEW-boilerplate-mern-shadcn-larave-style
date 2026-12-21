import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

/** Shown while a page is filtered by a link from Reports. */
export function DrillChip({ active, onClear }) {
  if (!active) return null
  return (
    <div role="status" className="mb-3 flex flex-wrap items-center gap-1">
      <Badge variant="secondary">Filtered from Reports</Badge>
      <span aria-hidden="true" className="text-muted-foreground">·</span>
      <Button type="button" variant="link" size="sm" onClick={onClear}>Clear</Button>
    </div>
  )
}
