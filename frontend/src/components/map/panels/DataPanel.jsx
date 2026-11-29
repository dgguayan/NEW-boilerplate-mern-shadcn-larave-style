import { useRef, useState } from "react"
import { AlertTriangle, Download, FileUp, ImageDown, LoaderCircle, Plus } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { Button } from "@/components/ui/button"
import { fieldClass } from "@/components/admin/shared"
import { CATEGORY_KEYS } from "../lib/categories"
import { EXPORTERS, IMPORT_FORMATS, detectFormat, downloadText, parseImport } from "../lib/formats"
import { useMapWorkspace } from "../MapContext"
import { PrintOptions } from "../PrintOptions"
import { OfflineAreas } from "../OfflineAreas"

const MAX_BYTES = 5 * 1024 * 1024

/** Import files with a preview, export what's on the map, print, save an image, keep areas offline, add places. */
export function DataPanel() {
  const ws = useMapWorkspace()
  const { canManage, locations, filtered, drawings, loadLocations, loadItems, fitTo, mapRef, openAddLocation, center } = ws
  const [preview, setPreview] = useState(null) // { fileName, format, rows }
  const [error, setError] = useState(null)
  const [target, setTarget] = useState("collection")
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const fileRef = useRef(null)

  const readFile = async (file) => {
    setError(null)
    setPreview(null)
    if (!file) return
    if (file.size > MAX_BYTES) return setError("The file is larger than 5 MB. Split it into smaller files.")
    try {
      const text = await file.text()
      const format = detectFormat(file.name, text)
      const rows = parseImport(format, text)
      setPreview({ fileName: file.name, format, rows })
      setName(file.name.replace(/\.[^.]+$/, ""))
      const hasShapes = rows.some((r) => !r.problem && r.kind !== "point")
      setTarget(hasShapes ? "drawings" : canManage ? "locations" : "collection")
      const points = rows.filter((r) => !r.problem && r.kind === "point")
      if (points.length) fitTo(points)
    } catch (err) {
      setError(err.message || "The file couldn't be read.")
    }
  }

  const good = preview?.rows.filter((r) => !r.problem) || []
  const bad = preview?.rows.filter((r) => r.problem) || []
  const points = good.filter((r) => r.kind === "point")
  const shapes = good.filter((r) => r.kind === "line" || r.kind === "area")
  const usable = target === "drawings" ? good : points

  const runImport = async () => {
    setBusy(true)
    try {
      if (target === "locations") {
        await mapApi.importLocations(
          points.map((p) => ({
            name: p.name.slice(0, 160),
            category: CATEGORY_KEYS.includes(p.category) ? p.category : "other",
            lng: p.lng,
            lat: p.lat,
            address: (p.address || "").slice(0, 300),
            description: (p.description || "").slice(0, 4000),
          }))
        )
        await loadLocations()
        toast.success(`Added ${points.length} workspace location${points.length === 1 ? "" : "s"}`)
      } else if (target === "collection") {
        await mapApi.createItem("collections", {
          name: (name.trim() || "Imported places").slice(0, 120),
          places: points.map((p) => ({ name: p.name.slice(0, 160), point: { lng: p.lng, lat: p.lat }, note: (p.description || "").slice(0, 1000) })),
        })
        await loadItems("collections")
        toast.success(`Saved ${points.length} place${points.length === 1 ? "" : "s"} to a new private collection`)
      } else {
        for (const r of good) {
          await mapApi.createItem("drawings", {
            name: r.name.slice(0, 120),
            description: (r.description || "").slice(0, 2000),
            drawing: { shape: r.kind === "area" ? "polygon" : r.kind === "line" ? "line" : "point", geometry: r.geometry },
          })
        }
        await loadItems("drawings")
        toast.success(`Saved ${good.length} drawing${good.length === 1 ? "" : "s"} (private)`)
      }
      setPreview(null)
      if (fileRef.current) fileRef.current.value = ""
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "The import didn't finish."))
    } finally {
      setBusy(false)
    }
  }

  const exportLocations = (format, list) =>
    downloadText(
      `workspace-locations.${EXPORTERS[format].ext}`,
      EXPORTERS[format].build(
        list.map((l) => ({ name: l.name, category: l.category, address: l.address, description: l.description, geometry: { type: "Point", coordinates: [l.lng, l.lat] } })),
        "Workspace locations"
      ),
      EXPORTERS[format].type
    )
  const exportDrawings = (format) =>
    downloadText(`drawings.${EXPORTERS[format].ext}`, EXPORTERS[format].build(drawings.map((d) => ({ name: d.name, description: d.description, geometry: d.drawing.geometry })), "Drawings"), EXPORTERS[format].type)

  const saveImage = () => {
    const map = mapRef.current
    if (!map) return
    // The canvas is only readable straight after a render, so the work happens in that callback.
    map.once("render", () => {
      try {
        const url = map.getCanvas().toDataURL("image/png")
        const link = document.createElement("a")
        link.href = url
        link.download = `map-${center.lat.toFixed(3)}_${center.lng.toFixed(3)}.png`
        link.click()
        toast.success("Map image saved. Keep the attribution shown in the corner when you share it.")
      } catch {
        toast.error("The map image couldn't be saved (a map layer doesn't allow it).")
      }
    })
    map.triggerRepaint()
  }

  return (
    <div className="space-y-5 p-3">
      <section aria-labelledby="data-import" className="space-y-2">
        <h3 id="data-import" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Import
        </h3>
        <p className="text-xs text-muted-foreground">{Object.values(IMPORT_FORMATS).join(" · ")}. Up to 1,000 items and 5 MB.</p>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.geojson,.json,.kml,.gpx"
          className="sr-only"
          id="map-import-file"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            readFile(e.target.files?.[0])
            e.target.value = "" // choosing the same file again still reads it
          }}
        />
        <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
          <FileUp data-icon="inline-start" />
          Choose a file
        </Button>
        {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

        {preview && (
          <div className="space-y-3 rounded-lg border p-3">
            <p className="text-sm">
              <span className="font-medium">{preview.fileName}</span> ({preview.format.toUpperCase()}): {points.length} point{points.length === 1 ? "" : "s"}, {shapes.length} line{shapes.length === 1 ? "" : "s"} or area{shapes.length === 1 ? "" : "s"}
              {bad.length > 0 && `, ${bad.length} skipped`}.
            </p>
            {bad.length > 0 && (
              <details className="text-sm">
                <summary className="flex cursor-pointer items-center gap-1 text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="size-4" aria-hidden="true" />
                  {bad.length} row{bad.length === 1 ? "" : "s"} can't be imported
                </summary>
                <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5 text-xs text-muted-foreground">
                  {bad.slice(0, 50).map((r, i) => (
                    <li key={i}>{r.problem}</li>
                  ))}
                </ul>
              </details>
            )}
            <div className="max-h-48 overflow-auto rounded border">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-muted">
                  <tr>
                    <th className="px-2 py-1 text-left font-medium">Name</th>
                    <th className="px-2 py-1 text-left font-medium">Type</th>
                    <th className="px-2 py-1 text-right font-medium">Position</th>
                  </tr>
                </thead>
                <tbody>
                  {good.slice(0, 100).map((r, i) => (
                    <tr key={i} className="border-t">
                      <td className="max-w-40 truncate px-2 py-0.5">{r.name}</td>
                      <td className="px-2 py-0.5 capitalize">{r.kind}</td>
                      <td className="px-2 py-0.5 text-right tabular-nums">{r.kind === "point" ? `${r.lat.toFixed(4)}, ${r.lng.toFixed(4)}` : `${r.geometry.coordinates.flat(1).length} pts`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {good.length > 100 && <p className="text-xs text-muted-foreground">Showing the first 100 of {good.length}.</p>}
            <div>
              <label htmlFor="import-target" className="mb-1 block text-sm font-medium">
                Add as
              </label>
              <select id="import-target" className={fieldClass} value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="collection">A new private collection (points only)</option>
                <option value="drawings">Private drawings (points, lines and areas)</option>
                {canManage && <option value="locations">Workspace locations, visible to everyone (points only)</option>}
              </select>
            </div>
            {target === "collection" && (
              <div>
                <label htmlFor="import-name" className="mb-1 block text-sm font-medium">
                  Collection name
                </label>
                <input id="import-name" className={fieldClass} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
            )}
            {target !== "drawings" && shapes.length > 0 && <p className="text-xs text-muted-foreground">{shapes.length} line{shapes.length === 1 ? "" : "s"}/area{shapes.length === 1 ? "" : "s"} will be left out; choose “drawings” to keep them.</p>}
            <div className="flex gap-2">
              <Button size="sm" onClick={runImport} disabled={busy || !usable.length}>
                {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
                Import {usable.length}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </section>

      <section aria-labelledby="data-export" className="space-y-2">
        <h3 id="data-export" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Export
        </h3>
        <ExportRow label={`Workspace locations shown (${filtered.length})`} formats={["csv", "geojson", "kml", "gpx"]} disabled={!filtered.length} onExport={(f) => exportLocations(f, filtered)} />
        <ExportRow label={`All workspace locations (${locations?.length || 0})`} formats={["csv", "geojson", "kml", "gpx"]} disabled={!locations?.length} onExport={(f) => exportLocations(f, locations)} />
        <ExportRow label={`Drawings (${drawings.length})`} formats={["geojson", "kml"]} disabled={!drawings.length} onExport={exportDrawings} />
        <p className="text-xs text-muted-foreground">Collections and routes export from Saved.</p>
      </section>

      <section aria-labelledby="data-image" className="space-y-2">
        <h3 id="data-image" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Print and image
        </h3>
        <PrintOptions />
        <Button variant="outline" size="sm" onClick={saveImage}>
          <ImageDown data-icon="inline-start" />
          Save map image (PNG)
        </Button>
        <p className="text-xs text-muted-foreground">Keep the map's attribution when you share images.</p>
      </section>

      <section aria-labelledby="data-offline" className="space-y-2">
        <h3 id="data-offline" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Offline areas
        </h3>
        <OfflineAreas />
      </section>

      {canManage && (
        <section aria-labelledby="data-manage" className="space-y-2">
          <h3 id="data-manage" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Workspace locations
          </h3>
          <Button variant="outline" size="sm" onClick={() => openAddLocation({ lng: center.lng, lat: center.lat })}>
            <Plus data-icon="inline-start" />
            Add a location
          </Button>
          <p className="text-xs text-muted-foreground">Select a location on the map to edit or delete it. You can change locations you added; administrators can change any.</p>
        </section>
      )}
    </div>
  )
}

function ExportRow({ label, formats, onExport, disabled }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2 py-1.5">
      <span className="text-sm">{label}</span>
      <div className="flex gap-1">
        {formats.map((f) => (
          <Button key={f} variant="ghost" size="sm" disabled={disabled} onClick={() => onExport(f)} aria-label={`Export ${label} as ${EXPORTERS[f].label}`}>
            <Download data-icon="inline-start" />
            {EXPORTERS[f].ext.toUpperCase()}
          </Button>
        ))}
      </div>
    </div>
  )
}
