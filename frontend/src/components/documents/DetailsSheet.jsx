import { useEffect, useRef, useState } from "react"
import { Link } from "react-router-dom"
import {
  ArchiveRestore,
  Copy,
  Download,
  Eye,
  FilePlus2,
  FileUp,
  FolderInput,
  FolderPlus,
  History,
  LoaderCircle,
  Pencil,
  RotateCcw,
  Star,
  Tag,
  Trash2,
  Upload,
  CalendarDays,
  FolderKanban,
  Briefcase,
  Link2,
  Users,
  X,
} from "lucide-react"
import { toast } from "sonner"

import * as docsApi from "@/api/documents.api"
import { listClients } from "@/api/clients.api"
import { fieldClass, RelativeTime } from "@/components/admin/shared"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { AccessLabel, formatDate, locationOf } from "./columns"
import { VisibilitySelect } from "./dialogs"
import { ACCEPT, downloadItem, formatFileSize, plural, readError, typeMeta } from "./lib"
import { ItemPreview } from "./Thumb"
import { SharingPanel } from "./SharingPanel"

const ACTIVITY_ICONS = {
  created: FilePlus2,
  version_added: FileUp,
  version_restored: RotateCcw,
  version_deleted: Trash2,
  renamed: Pencil,
  moved: FolderInput,
  edited: Tag,
  visibility_changed: Eye,
  shared: Users,
  link_created: Link2,
  link_revoked: Link2,
  linked: FolderKanban,
  unlinked: FolderKanban,
  copied: Copy,
  trashed: Trash2,
  restored: ArchiveRestore,
  viewed: Eye,
  downloaded: Download,
}
const ACTIVITY_LABEL = {
  created: "Created",
  version_added: "New version",
  version_restored: "Restored a version",
  version_deleted: "Deleted a version",
  renamed: "Renamed",
  moved: "Moved",
  edited: "Edited",
  visibility_changed: "Changed who can see it",
  shared: "Sharing",
  link_created: "Made a link for anyone",
  link_revoked: "Turned off a link",
  linked: "Attached",
  unlinked: "Detached",
  copied: "Made as a copy",
  trashed: "Moved to the trash",
  restored: "Restored",
  viewed: "Viewed",
  downloaded: "Downloaded",
}

/**
 * Everything about one item: details you can edit, versions (files) and activity.
 * `item` is the list's copy, shown at once; the full record (versions) loads in the background.
 */
export function DetailsSheet({ item, open, onOpenChange, actions, onChanged }) {
  const [full, setFull] = useState(null)
  const [tab, setTab] = useState("details")
  const [reload, setReload] = useState(0)
  const id = item?._id

  useEffect(() => {
    if (!open || !id) return undefined
    let live = true
    docsApi
      .getItem(id)
      .then((res) => live && setFull(res.data.data.item))
      .catch(async (err) => live && toast.error(await readError(err, "Couldn’t load the details.")))
    return () => {
      live = false
    }
  }, [open, id, reload, item?.updatedAt])

  useEffect(() => {
    if (!open) {
      setFull(null)
      setTab("details")
    }
  }, [open])

  if (!item) return null
  const current = full && full._id === id ? full : { ...item, versions: null }
  const changed = (next) => {
    if (next) setFull(next)
    setReload((n) => n + 1)
    onChanged?.()
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-lg data-[side=right]:sm:max-w-lg">
        <SheetHeader className="border-b p-4 pr-12">
          <SheetTitle className="truncate">{current.name}</SheetTitle>
          <SheetDescription>
            {typeMeta(current.type).label}
            {current.kind === "file" && ` · ${formatFileSize(current.size)}`}
            {current.demo && " · Sample content"}
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-wrap gap-2 border-b p-4">
          {current.kind === "file" ? (
            <>
              <Button size="sm" onClick={() => actions.open(current)}>
                <Eye data-icon="inline-start" />
                Preview
              </Button>
              <Button size="sm" variant="outline" onClick={() => actions.download(current)}>
                <Download data-icon="inline-start" />
                Download
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => actions.open(current)}>
              <FolderPlus data-icon="inline-start" />
              Open folder
            </Button>
          )}
          <Button size="sm" variant="outline" aria-pressed={current.starred} onClick={() => actions.star(current)}>
            <Star data-icon="inline-start" className={cn(current.starred && "fill-amber-400 text-amber-500")} />
            {current.starred ? "Starred" : "Star"}
          </Button>
          {current.canEdit && (
            <Button size="sm" variant="outline" className="text-destructive" onClick={() => actions.trash(current)}>
              <Trash2 data-icon="inline-start" />
              Move to trash
            </Button>
          )}
        </div>

        <Tabs value={tab} onValueChange={setTab} className="gap-0">
          <TabsList className="mx-4 mt-3">
            <TabsTrigger value="details">Details</TabsTrigger>
            {current.kind === "file" && <TabsTrigger value="versions">Versions ({current.versionCount})</TabsTrigger>}
            <TabsTrigger value="sharing">Sharing{current.sharedWith?.length ? ` (${current.sharedWith.length})` : ""}</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
          </TabsList>
          <TabsContent value="details" className="p-4">
            <DetailsForm item={current} onSaved={changed} />
            {current.kind === "file" && <UsedIn item={current} onChanged={changed} />}
            {current.kind === "file" && <ClientLinks item={current} onChanged={changed} />}
          </TabsContent>
          <TabsContent value="sharing" className="p-4">
            <SharingPanel item={current} onChanged={() => changed(null)} />
          </TabsContent>
          {current.kind === "file" && (
            <TabsContent value="versions" className="p-4">
              <Versions item={current} actions={actions} onChanged={changed} />
            </TabsContent>
          )}
          <TabsContent value="activity" className="p-4">
            <Activity id={id} reload={`${reload}:${current.updatedAt}`} />
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  )
}

function DetailsForm({ item, onSaved }) {
  const [values, setValues] = useState(() => formValues(item))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => {
    setValues(formValues(item))
    setError(null)
  }, [item._id, item.updatedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = JSON.stringify(values) !== JSON.stringify(formValues(item))
  const save = async (e) => {
    e.preventDefault()
    if (!values.name.trim()) return setError("Enter a name.")
    setSaving(true)
    setError(null)
    try {
      const patch = {}
      if (values.name.trim() !== item.name) patch.name = values.name.trim()
      if (values.description.trim() !== item.description) patch.description = values.description.trim()
      const tags = values.tags.split(",").map((t) => t.trim()).filter(Boolean)
      if (tags.join(",") !== item.tags.join(",")) patch.tags = tags
      if (values.visibility !== item.visibility) patch.visibility = values.visibility
      const res = await docsApi.updateItem(item._id, patch)
      toast.success("Saved")
      onSaved(null)
      return res
    } catch (err) {
      setError(docsApi.errorMessage(err, "Couldn’t save the changes."))
    } finally {
      setSaving(false)
    }
  }

  const facts = [
    ["Location", locationOf(item)],
    ["Owner", item.isMine ? `${item.owner.name} (you)` : item.owner.name],
    item.kind === "file" && ["Type", `${item.file.label} (.${item.file.ext})`],
    item.kind === "file" && ["Size", formatFileSize(item.size)],
    item.pages && ["Pages", item.pages],
    ["Created", formatDate(item.createdAt)],
    ["Modified", `${formatDate(item.updatedAt)}${item.updatedBy ? ` by ${item.updatedBy}` : ""}`],
  ].filter(Boolean)

  return (
    <div className="grid gap-5">
      {item.kind === "file" && (
        <div className="overflow-hidden rounded-lg border">
          <ItemPreview item={item} />
        </div>
      )}
      <form onSubmit={save} noValidate className="grid gap-3">
        <div>
          <label htmlFor="doc-detail-name" className="mb-1 block text-sm font-medium">
            Name
          </label>
          <input id="doc-detail-name" className={fieldClass} value={values.name} maxLength={200} disabled={!item.canEdit} onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))} />
        </div>
        <div>
          <label htmlFor="doc-detail-description" className="mb-1 block text-sm font-medium">
            Description
          </label>
          <textarea
            id="doc-detail-description"
            rows={3}
            maxLength={1000}
            className={cn(fieldClass, "h-auto resize-none py-1.5")}
            value={values.description}
            disabled={!item.canEdit}
            onChange={(e) => setValues((v) => ({ ...v, description: e.target.value }))}
          />
        </div>
        <div>
          <label htmlFor="doc-detail-tags" className="mb-1 block text-sm font-medium">
            Tags
          </label>
          <input
            id="doc-detail-tags"
            className={fieldClass}
            value={values.tags}
            placeholder="finance, policy"
            disabled={!item.canEdit}
            aria-describedby="doc-detail-tags-hint"
            onChange={(e) => setValues((v) => ({ ...v, tags: e.target.value }))}
          />
          <p id="doc-detail-tags-hint" className="mt-1 text-xs text-muted-foreground">
            Separate tags with commas.
          </p>
        </div>
        <div>
          <label htmlFor="doc-detail-visibility" className="mb-1 block text-sm font-medium">
            Who can see it
          </label>
          <VisibilitySelect id="doc-detail-visibility" value={values.visibility} onChange={(visibility) => setValues((v) => ({ ...v, visibility }))} disabled={!item.canManage} />
          {item.accessFrom && (
            <p className="mt-1 text-xs text-muted-foreground">
              Right now: <AccessLabel item={item} short />, set on the folder “{item.accessFrom.name}”. A folder’s setting covers everything inside it.
            </p>
          )}
          {!item.canManage && <p className="mt-1 text-xs text-muted-foreground">Only the owner or an administrator can change this.</p>}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {item.canEdit ? (
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={!dirty || saving} onClick={() => setValues(formValues(item))}>
              Reset
            </Button>
            <Button type="submit" disabled={!dirty || saving}>
              {saving && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
              Save changes
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">You can view this, but not change it.</p>
        )}
      </form>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 border-t pt-4 text-sm">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

const formValues = (item) => ({ name: item.name, description: item.description || "", tags: item.tags.join(", "), visibility: item.visibility })

function Versions({ item, actions, onChanged }) {
  const inputRef = useRef(null)
  const [file, setFile] = useState(null)
  const [note, setNote] = useState("")
  const [progress, setProgress] = useState(null)
  const [busy, setBusy] = useState(null)

  if (!item.versions) {
    return (
      <div className="grid gap-2" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    )
  }

  const upload = async (e) => {
    e.preventDefault()
    if (!file) return
    setProgress(0)
    try {
      const res = await docsApi.uploadVersion(item._id, file, { note: note.trim() || undefined }, { onProgress: setProgress })
      const next = res.data.data.item
      toast.success(`Version ${next.file.no} uploaded`)
      setFile(null)
      setNote("")
      if (inputRef.current) inputRef.current.value = ""
      actions.afterUpload?.(next, file)
      onChanged(next)
    } catch (err) {
      toast.error(docsApi.errorMessage(err, "The upload failed."))
    } finally {
      setProgress(null)
    }
  }

  const run = async (key, request, message) => {
    setBusy(key)
    try {
      const res = await request()
      toast.success(message)
      onChanged(res.data.data.item)
    } catch (err) {
      toast.error(docsApi.errorMessage(err, "That didn’t work."))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="grid gap-4">
      {item.canEdit && (
        <form onSubmit={upload} className="grid gap-2 rounded-lg border bg-muted/30 p-3">
          <p className="text-sm font-medium">Upload a new version</p>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT}
            aria-label="File for the new version"
            className="text-sm file:mr-3 file:rounded-md file:border file:bg-background file:px-2.5 file:py-1 file:text-sm"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />
          <input className={fieldClass} placeholder="What changed? (optional)" aria-label="What changed" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex items-center justify-end gap-2">
            {progress !== null && <span className="text-xs text-muted-foreground tabular-nums">{Math.round((progress || 0) * 100)}%</span>}
            <Button type="submit" size="sm" disabled={!file || progress !== null}>
              {progress !== null ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <Upload data-icon="inline-start" />}
              Upload version
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">The current file stays in the history. Up to 20 versions are kept; the oldest is removed after that.</p>
        </form>
      )}

      <ol className="grid gap-2" aria-label="Versions, newest first">
        {item.versions.map((v, index) => {
          const isCurrent = index === 0
          return (
            <li key={v.no} className={cn("rounded-lg border p-3", isCurrent && "border-primary/40 bg-primary/5")}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">Version {v.no}</span>
                {isCurrent && <Badge>Current</Badge>}
                {v.restoredFrom && <Badge variant="outline">Restored from {v.restoredFrom}</Badge>}
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {v.label} · {formatFileSize(v.size)}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                <RelativeTime value={v.uploadedAt} /> by {v.uploadedBy?.name || "someone"}
                {v.originalName && ` · ${v.originalName}`}
              </p>
              {v.note && !v.restoredFrom && <p className="mt-1 text-sm">{v.note}</p>}
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button size="xs" variant="outline" onClick={() => actions.open(item, isCurrent ? undefined : v.no)}>
                  <Eye data-icon="inline-start" />
                  Preview
                  <span className="sr-only"> version {v.no}</span>
                </Button>
                <Button size="xs" variant="outline" onClick={() => downloadItem(item, isCurrent ? undefined : v.no).catch(async (err) => toast.error(await readError(err, "The download failed.")))}>
                  <Download data-icon="inline-start" />
                  Download
                  <span className="sr-only"> version {v.no}</span>
                </Button>
                {item.canEdit && !isCurrent && (
                  <>
                    <Button size="xs" variant="outline" disabled={Boolean(busy)} onClick={() => run(`r${v.no}`, () => docsApi.restoreVersion(item._id, v.no), `Version ${v.no} restored as the current version`)}>
                      {busy === `r${v.no}` ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <History data-icon="inline-start" />}
                      Restore
                      <span className="sr-only"> version {v.no}</span>
                    </Button>
                    <Button size="xs" variant="ghost" className="text-destructive" disabled={Boolean(busy)} onClick={() => run(`d${v.no}`, () => docsApi.deleteVersion(item._id, v.no), `Version ${v.no} deleted`)}>
                      {busy === `d${v.no}` ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <Trash2 data-icon="inline-start" />}
                      Delete
                      <span className="sr-only"> version {v.no}</span>
                    </Button>
                  </>
                )}
              </div>
            </li>
          )
        })}
      </ol>
      <p className="text-xs text-muted-foreground">Restoring makes a new current version from an old one; nothing is overwritten.</p>
    </div>
  )
}

function Activity({ id, reload }) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  useEffect(() => {
    let live = true
    setError(null)
    docsApi
      .listActivity(id)
      .then((res) => live && setRows(res.data.data.activity))
      .catch((err) => live && setError(docsApi.errorMessage(err, "Couldn’t load the activity.")))
    return () => {
      live = false
    }
  }, [id, reload])

  if (error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    )
  if (!rows)
    return (
      <div className="grid gap-2" aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </div>
    )
  if (!rows.length) return <p className="text-sm text-muted-foreground">Nothing has happened to this yet.</p>
  return (
    <>
      <ol className="grid gap-3" aria-label="Activity, newest first">
        {rows.map((r) => {
          const Icon = ACTIVITY_ICONS[r.action] || History
          return (
            <li key={r.id} className="flex gap-3 text-sm">
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden="true">
                <Icon className="size-3.5" />
              </span>
              <div className="min-w-0">
                <p>
                  <span className="font-medium">{r.actor}</span> · {ACTIVITY_LABEL[r.action] || r.action}
                </p>
                {r.detail && <p className="text-muted-foreground">{r.detail}</p>}
                <p className="text-xs text-muted-foreground">
                  <RelativeTime value={r.at} />
                </p>
              </div>
            </li>
          )
        })}
      </ol>
      <p className="mt-4 text-xs text-muted-foreground">Views and downloads are counted once an hour per person. Activity is kept for a year.</p>
      {rows.length >= 200 && <p className="mt-1 text-xs text-muted-foreground">{plural(200, "entry", "entries")} shown, newest first.</p>}
    </>
  )
}

/** Projects and calendar events this document is attached to (those this person can see). */
function UsedIn({ item, onChanged }) {
  const [data, setData] = useState(null)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let live = true
    docsApi
      .usedIn(item._id)
      .then((res) => live && setData(res.data.data))
      .catch(() => live && setData({ projects: [], events: [], hidden: 0 }))
    return () => {
      live = false
    }
  }, [item._id, reload])

  const detach = async (project) => {
    try {
      await docsApi.unlinkProject(item._id, project.id)
      toast.success(`Removed from ${project.title}`)
      setReload((n) => n + 1)
      onChanged(null)
    } catch (err) {
      toast.error(docsApi.errorMessage(err, "Couldn’t remove it."))
    }
  }

  return (
    <section aria-labelledby="used-in-heading" className="mt-5 grid gap-2 border-t pt-4 text-sm">
      <h3 id="used-in-heading" className="font-medium">
        Used in
      </h3>
      {!data ? (
        <Skeleton className="h-10 w-full" />
      ) : !data.projects.length && !data.events.length && !data.hidden ? (
        <p className="text-muted-foreground">Not attached to any project or event. Attach it from a project’s Documents, or from an event’s Documents section.</p>
      ) : (
        <ul className="grid gap-1.5">
          {data.projects.map((p) => (
            <li key={p.id} className="flex items-center gap-2">
              <FolderKanban className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Link to={`/projects?q=${encodeURIComponent(p.code || p.title)}`} className="min-w-0 flex-1 truncate underline-offset-4 hover:underline">
                {p.title}
                <span className="sr-only"> (project)</span>
              </Link>
              {p.canEdit && (
                <Button size="icon-sm" variant="ghost" aria-label={`Remove from ${p.title}`} onClick={() => detach(p)}>
                  <X />
                </Button>
              )}
            </li>
          ))}
          {data.events.map((e) => (
            <li key={e.id} className="flex items-center gap-2">
              <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Link to={`/calendar?event=${e.id}`} className="min-w-0 flex-1 truncate underline-offset-4 hover:underline">
                {e.title}
              </Link>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatDate(e.start)}</span>
            </li>
          ))}
          {data.hidden > 0 && <li className="text-xs text-muted-foreground">Also attached to {plural(data.hidden, "project")} you can’t see.</li>}
        </ul>
      )}
    </section>
  )
}

/** Clients this document is attached to. Attaching and removing need edit rights on the document. */
function ClientLinks({ item, onChanged }) {
  const [clients, setClients] = useState(null)
  const [pick, setPick] = useState("")
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    listClients()
      .then((res) => live && setClients(res.data.data.items))
      .catch(() => live && setClients([]))
    return () => {
      live = false
    }
  }, [])

  const ids = item.clientIds || []
  const names = new Map((clients || []).map((c) => [c._id, c.name]))
  const available = (clients || []).filter((c) => !ids.includes(c._id))

  const change = async (request, clientId, message) => {
    setBusy(true)
    try {
      const res = await request(item._id, clientId)
      toast.success(message)
      setPick("")
      onChanged(res.data.data.item)
    } catch (err) {
      toast.error(err.response?.status === 403 ? "You can’t change this document’s clients because you can’t edit it." : docsApi.errorMessage(err, "Couldn’t change the client."))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="client-links-heading" className="mt-5 grid gap-2 border-t pt-4 text-sm">
      <h3 id="client-links-heading" className="font-medium">
        Clients
      </h3>
      {!clients ? (
        <Skeleton className="h-10 w-full" />
      ) : (
        <>
          {!ids.length && <p className="text-muted-foreground">Not attached to any client.</p>}
          <ul className="grid gap-1.5">
            {ids.map((id) => (
              <li key={id} className="flex items-center gap-2">
                <Briefcase className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <Link to={`/clients/${id}?tab=files`} className="min-w-0 flex-1 truncate underline-offset-4 hover:underline">
                  {names.get(id) || "A client you can’t see"}
                </Link>
                {item.canEdit && (
                  <Button size="icon-sm" variant="ghost" aria-label={`Remove from ${names.get(id) || "the client"}`} disabled={busy} onClick={() => change(docsApi.unlinkClient, id, "Removed from the client")}>
                    <X />
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {item.canEdit && available.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor="doc-client-pick" className="sr-only">
                Client to attach to
              </label>
              <select id="doc-client-pick" className={cn(fieldClass, "min-w-0 flex-1")} value={pick} onChange={(e) => setPick(e.target.value)} disabled={busy}>
                <option value="">Choose a client…</option>
                {available.map((c) => (
                  <option key={c._id} value={c._id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <Button size="sm" variant="outline" disabled={!pick || busy} onClick={() => change(docsApi.linkClient, pick, "Attached to the client")}>
                {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
                Attach
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
