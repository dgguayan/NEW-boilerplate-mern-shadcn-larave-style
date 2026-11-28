import { useEffect, useState } from "react"
import { LoaderCircle } from "lucide-react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { fieldClass } from "@/components/admin/shared"
import { CATEGORIES } from "./lib/categories"
import { parseCoordinates } from "./lib/geo"
import { useMapWorkspace } from "./MapContext"

const blank = (p = {}) => ({
  name: p.name || "",
  category: p.category || "other",
  coords: Number.isFinite(p.lat) ? `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}` : "",
  address: p.address || "",
  description: p.description || "",
  website: p.website || "",
  imageUrl: p.imageUrl || "",
  tags: (p.tags || []).join(", "),
})

/** Add or edit a workspace location (managers and admins). */
export function LocationForm({ open, onOpenChange, location, prefill }) {
  const { loadLocations, select } = useMapWorkspace()
  const editing = Boolean(location)
  const [values, setValues] = useState(blank())
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setErrors({})
    setValues(blank(location || prefill))
  }, [open, location, prefill])

  const set = (patch) => setValues((v) => ({ ...v, ...patch }))
  const invalid = (k) => (errors[k] ? { "aria-invalid": true, "aria-describedby": `loc-${k}-error` } : {})

  const submit = async (e) => {
    e.preventDefault()
    const found = {}
    const point = parseCoordinates(values.coords)
    if (!values.name.trim()) found.name = "Enter a name."
    if (!point) found.coords = 'Enter latitude and longitude, like "40.7484, -73.9857".'
    for (const key of ["website", "imageUrl"]) if (values[key] && !/^(https?:\/\/|\/)\S+$/.test(values[key].trim())) found[key] = "Use a web address (https://…)."
    setErrors(found)
    if (Object.keys(found).length) return
    const data = {
      name: values.name.trim(),
      category: values.category,
      lng: point.lng,
      lat: point.lat,
      address: values.address.trim(),
      description: values.description.trim(),
      website: values.website.trim() || null,
      imageUrl: values.imageUrl.trim() || null,
      tags: values.tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 20),
    }
    setSaving(true)
    try {
      const res = editing ? await mapApi.updateLocation(location.id, data) : await mapApi.createLocation(data)
      toast.success(editing ? "Location updated" : "Location added to the workspace map")
      await loadLocations()
      select({ type: "location", ...res.data.data.location })
      onOpenChange(false)
    } catch (err) {
      setErrors({ form: mapApi.errorMessage(err, "Couldn't save the location.") })
    } finally {
      setSaving(false)
    }
  }

  const field = (id, label, input, hint) => (
    <div>
      <label htmlFor={`loc-${id}`} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      {input}
      {errors[id] ? <p id={`loc-${id}-error`} className="mt-1 text-xs text-destructive">{errors[id]}</p> : hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  )

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onOpenChange(false)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${location.name}` : "Add a workspace location"}</DialogTitle>
          <DialogDescription>Everyone in the workspace can see workspace locations. Fields marked * are required.</DialogDescription>
        </DialogHeader>
        <form id="location-form" onSubmit={submit} noValidate className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">{field("name", "Name *", <input id="loc-name" className={fieldClass} maxLength={160} value={values.name} autoFocus onChange={(e) => set({ name: e.target.value })} {...invalid("name")} />)}</div>
          {field(
            "category",
            "Category",
            <select id="loc-category" className={fieldClass} value={values.category} onChange={(e) => set({ category: e.target.value })}>
              {Object.entries(CATEGORIES).map(([key, c]) => (
                <option key={key} value={key}>
                  {c.label}
                </option>
              ))}
            </select>
          )}
          {field("coords", "Latitude, longitude *", <input id="loc-coords" className={fieldClass} value={values.coords} onChange={(e) => set({ coords: e.target.value })} {...invalid("coords")} />, "Tip: right-click the map and choose “Add to workspace”.")}
          <div className="sm:col-span-2">{field("address", "Address", <input id="loc-address" className={fieldClass} maxLength={300} value={values.address} onChange={(e) => set({ address: e.target.value })} />)}</div>
          <div className="sm:col-span-2">
            {field("description", "Description", <textarea id="loc-description" rows={3} maxLength={4000} className={`${fieldClass} h-auto resize-none py-1.5`} value={values.description} onChange={(e) => set({ description: e.target.value })} />)}
          </div>
          {field("website", "Website", <input id="loc-website" className={fieldClass} placeholder="https://" value={values.website} onChange={(e) => set({ website: e.target.value })} {...invalid("website")} />)}
          {field("imageUrl", "Image link", <input id="loc-imageUrl" className={fieldClass} placeholder="https://" value={values.imageUrl} onChange={(e) => set({ imageUrl: e.target.value })} {...invalid("imageUrl")} />)}
          <div className="sm:col-span-2">{field("tags", "Tags", <input id="loc-tags" className={fieldClass} placeholder="outdoors, family" value={values.tags} onChange={(e) => set({ tags: e.target.value })} />, "Separate tags with commas.")}</div>
          {errors.form && (
            <p role="alert" className="text-sm text-destructive sm:col-span-2">
              {errors.form}
            </p>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="location-form" disabled={saving}>
            {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
            {editing ? "Save changes" : "Add location"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
