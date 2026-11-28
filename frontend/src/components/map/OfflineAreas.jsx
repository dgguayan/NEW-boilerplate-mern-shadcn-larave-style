import { useEffect, useRef, useState } from "react"
import { DateTime } from "luxon"
import { CloudDownload, Scan, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { fieldClass } from "@/components/admin/shared"
import { MAX_TILES, countTiles, deleteArea, offlineSupported, saveArea, storageEstimate } from "./lib/offline"
import { useMapWorkspace } from "./MapContext"
import { useConfirm } from "./ConfirmDialog"

const mb = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`)
const AVG_TILE_BYTES = 45_000 // rough size of a city-street vector tile, for the estimate only

/** Save the area in view for offline use, and manage the saved areas. */
export function OfflineAreas() {
  const { mapRef, center, offlineAreas, setOfflineAreas, online, setBasemap, basemap } = useMapWorkspace()
  const [name, setName] = useState("")
  const [progress, setProgress] = useState(null) // { done, total }
  const [storage, setStorage] = useState(null)
  const abortRef = useRef(null)
  const [confirm, confirmDialog] = useConfirm()

  useEffect(() => {
    storageEstimate().then(setStorage)
  }, [offlineAreas])
  useEffect(() => () => abortRef.current?.abort(), [])

  if (!offlineSupported) return <p className="text-sm text-muted-foreground">This browser can't keep map areas for offline use.</p>

  const b = mapRef.current?.getBounds()
  const bounds = b ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] : null
  const tiles = bounds ? countTiles(bounds) : 0
  const tooBig = tiles > MAX_TILES
  const vectorBase = ["streets", "light", "dark", "bright"].includes(basemap)

  const save = async (e) => {
    e.preventDefault()
    if (!bounds || tooBig) return
    const controller = new AbortController()
    abortRef.current = controller
    setProgress({ done: 0, total: tiles })
    try {
      const area = await saveArea(
        { name: name.trim() || `Area near ${center.lat.toFixed(3)}, ${center.lng.toFixed(3)}`, bounds },
        { signal: controller.signal, onProgress: (done, total) => setProgress({ done, total }) }
      )
      setOfflineAreas((list) => [area, ...list])
      setName("")
      toast.success(`“${area.name}” is saved for offline use`)
    } catch (err) {
      if (err?.name === "AbortError") toast.info("Download cancelled. Tiles already downloaded stay until you clear them.")
      else toast.error(err.message || "The area couldn't be saved.")
    } finally {
      setProgress(null)
      abortRef.current = null
    }
  }

  const remove = async (area) => {
    if (!(await confirm({ title: `Delete “${area.name}”?`, description: "Its map tiles are removed from this browser, except those another saved area still uses." }))) return
    try {
      await deleteArea(area.id)
      toast.success("Offline area deleted")
    } catch {
      toast.error("The area was removed from the list, but some of its map tiles couldn't be cleared.")
    }
    setOfflineAreas((list) => list.filter((a) => a.id !== area.id))
  }

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Keep the area in view in this browser so the street-style base maps still draw it without a connection. Keep this page open: reloading while offline
        isn't supported. Satellite and terrain imagery aren't saved.
      </p>
      <form onSubmit={save} className="space-y-2 rounded-lg border p-3">
        <div>
          <label htmlFor="offline-name" className="mb-1 block text-sm font-medium">
            Name
          </label>
          <input id="offline-name" className={fieldClass} placeholder="For example: Midtown site visit" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} disabled={Boolean(progress)} />
        </div>
        <p className={tooBig ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {tooBig
            ? `The view needs ${tiles.toLocaleString()} map tiles; the limit is ${MAX_TILES.toLocaleString()}. Zoom in to save a smaller area.`
            : `${tiles.toLocaleString()} map tiles, about ${mb(tiles * AVG_TILE_BYTES)}, down to street level.`}
        </p>
        {progress ? (
          <div className="space-y-1.5">
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Saving the area" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
              <div className="h-full bg-primary transition-[width]" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
            </div>
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {progress.done.toLocaleString()} of {progress.total.toLocaleString()} tiles
              </span>
              <Button type="button" size="xs" variant="ghost" onClick={() => abortRef.current?.abort()}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button type="submit" size="sm" disabled={!bounds || tooBig || !online}>
            <CloudDownload data-icon="inline-start" />
            Save this view for offline
          </Button>
        )}
        {!online && !progress && <p className="text-xs text-muted-foreground">You're offline. Saving an area needs a connection.</p>}
        {!vectorBase && (
          <p className="text-xs text-muted-foreground">
            Offline areas draw on the street-style base maps.{" "}
            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setBasemap("streets")}>
              Switch to Streets
            </Button>
          </p>
        )}
      </form>

      {offlineAreas.length === 0 && <p className="text-sm text-muted-foreground">No offline areas yet.</p>}
      {offlineAreas.length > 0 && (
        <ul className="divide-y rounded-lg border" aria-label="Saved offline areas">
          {offlineAreas.map((a) => (
            <li key={a.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{a.name}</p>
                <p className="text-xs text-muted-foreground">
                  {a.tiles.toLocaleString()} tiles{a.bytes ? ` · ${mb(a.bytes)}` : ""} · saved {DateTime.fromISO(a.savedAt).toRelative()}
                  {a.failed ? ` · ${a.failed} missing` : ""}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Show ${a.name} on map`}
                title="Show on map"
                onClick={() => mapRef.current?.fitBounds([[a.bounds[0], a.bounds[1]], [a.bounds[2], a.bounds[3]]], { padding: 20, duration: 700 })}
              >
                <Scan />
              </Button>
              <Button variant="ghost" size="icon-sm" className="text-destructive" aria-label={`Delete ${a.name}`} title="Delete" onClick={() => remove(a)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {storage && (
        <p className="text-xs text-muted-foreground">
          This site uses {mb(storage.usage)} of browser storage{storage.quota ? ` (about ${mb(storage.quota)} available)` : ""}.
        </p>
      )}
      {confirmDialog}
    </div>
  )
}
