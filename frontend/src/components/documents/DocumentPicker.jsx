import { useEffect, useMemo, useState } from "react"
import { LoaderCircle, Search } from "lucide-react"

import * as docsApi from "@/api/documents.api"
import { fieldClass } from "@/components/admin/shared"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { AccessLabel, locationOf } from "./columns"
import { plural, typeMeta } from "./lib"
import { ItemIcon } from "./Thumb"

/**
 * Choose files from the document library (those this person can see).
 * `onPick(items)` may return a promise; the dialog stays open, busy, until it settles.
 */
export function DocumentPicker({ open, onClose, onPick, title = "Choose documents", description, action = "Attach", exclude = [] }) {
  const [items, setItems] = useState(null)
  const [error, setError] = useState(null)
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState(() => new Set())
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return undefined
    let live = true
    setSelected(new Set())
    setQuery("")
    setError(null)
    docsApi
      .listItems()
      .then((res) => live && setItems(res.data.data.items.filter((i) => i.kind === "file")))
      .catch((err) => live && setError(docsApi.errorMessage(err, "Couldn’t load the documents.")))
    return () => {
      live = false
    }
  }, [open])

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const skip = new Set(exclude)
    return (items || []).filter((i) => !skip.has(i._id) && words.every((w) => `${i.name} ${i.tags.join(" ")} ${locationOf(i)}`.toLowerCase().includes(w)))
  }, [items, query, exclude])

  const toggle = (id) =>
    setSelected((set) => {
      const next = new Set(set)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const submit = async () => {
    setBusy(true)
    try {
      await onPick(items.filter((i) => selected.has(i._id)))
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description || "Documents you can see in the library."}</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input type="search" className={cn(fieldClass, "pl-8")} placeholder="Search by name, tag or folder" aria-label="Search documents" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : !items ? (
          <div className="grid gap-2" aria-busy="true">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : (
          <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border" aria-label="Documents">
            {shown.map((item) => (
              <li key={item._id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/50">
                  <Checkbox checked={selected.has(item._id)} onCheckedChange={() => toggle(item._id)} aria-label={`Choose ${item.name}`} />
                  <ItemIcon item={item} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{item.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {typeMeta(item.type).label} · {locationOf(item)}
                    </span>
                  </span>
                  <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">
                    <AccessLabel item={item} short />
                  </span>
                </label>
              </li>
            ))}
            {!shown.length && <li className="px-3 py-6 text-center text-sm text-muted-foreground">{items.length ? "No documents match." : "The library is empty. Upload documents on the Documents page."}</li>}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!selected.size || busy}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
            {action}
            {selected.size ? ` ${plural(selected.size, "document")}` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
