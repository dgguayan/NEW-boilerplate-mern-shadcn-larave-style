import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "react-router-dom"
import {
  ArchiveRestore,
  Clock,
  Download,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Info,
  LayoutGrid,
  List,
  Search,
  Star,
  Tag,
  Trash2,
  Upload,
  Users,
} from "lucide-react"
import { toast } from "sonner"

import * as docsApi from "@/api/documents.api"
import { PageHeader, fieldClass } from "@/components/admin/shared"
import { cn } from "@/lib/utils"
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { DataTable } from "@/components/data-table/data-table.jsx"
import { MonthYearFilter, SelectFilter } from "@/components/data-table/filters.jsx"
import { ItemCard, columnLabels, createColumns, createTrashColumns } from "@/components/documents/columns"
import { DetailsSheet } from "@/components/documents/DetailsSheet"
import { ConfirmDialog, ConflictDialog, FolderPickerDialog, NameDialog } from "@/components/documents/dialogs"
import { FileViewer } from "@/components/documents/FileViewer"
import { ACCEPT, ACCESS_OPTIONS, TYPE_OPTIONS, baseName, deriveDetails, downloadItem, extOf, formatFileSize, plural, readError } from "@/components/documents/lib"
import { UploadPanel, useUploads } from "@/components/documents/uploads"
import { DrillChip } from "@/components/reports/DrillChip"
import { DOCUMENT_DRILL_KEYS, DOCUMENT_ROW_KEYS, documentsPlan, matchFile } from "@/components/reports/drill"
import { useDrill, useDrillNotice, useDrillPlan } from "@/components/reports/useDrill"

const VIEWS = [
  { key: "all", label: "All documents", icon: FolderOpen },
  { key: "shared", label: "Shared with me", icon: Users },
  { key: "starred", label: "Starred", icon: Star },
  { key: "recent", label: "Recent", icon: Clock },
  { key: "trash", label: "Trash", icon: Trash2 },
]
const LAYOUT_KEY = "documents.layout"

function readLayout() {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "grid" ? "grid" : "table"
  } catch {
    return "table"
  }
}

const errorText = (err, fallback) => docsApi.errorMessage(err, fallback)
const matches = (item, words) => {
  const hay = `${item.name} ${item.tags.join(" ")} ${item.description} ${item.owner?.name || ""}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}

export default function Documents() {
  const [params, setParams] = useSearchParams()
  const find = params.get("find")?.trim() || ""
  const view = find ? "search" : VIEWS.some((v) => v.key === params.get("view")) ? params.get("view") : "all"
  const folderId = view === "all" ? params.get("folder") || null : null
  const docParam = params.get("doc")
  // A link from Reports stands for files, wherever they are; the table's own “Type” filter groups them differently, so it is applied here.
  const drill = useDrill(DOCUMENT_DRILL_KEYS, DOCUMENT_ROW_KEYS)
  const drilled = useMemo(() => (drill.raw ? documentsPlan(drill.raw) : null), [drill.raw])
  useDrillPlan(drill, drilled)
  useDrillNotice(drill.raw, drilled?.ignored || [], true, "files")
  const drillFiles = useMemo(() => (Object.keys(drilled?.filters || {}).some((key) => key !== "zone") ? drilled.filters : null), [drilled])

  const [library, setLibrary] = useState(null) // { items, usage, truncated }
  const [loadError, setLoadError] = useState(null)
  const [version, setVersion] = useState(0)
  const [trash, setTrash] = useState(null)
  const [recent, setRecent] = useState(null)
  const [hits, setHits] = useState(null) // text found inside documents
  const [layout, setLayout] = useState(readLayout)
  const [viewer, setViewer] = useState(null) // { item, version }
  const [nameTarget, setNameTarget] = useState(null)
  const [picker, setPicker] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [conflict, setConflict] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [searchText, setSearchText] = useState(find)
  const fileInput = useRef(null)
  const versionInput = useRef(null)
  const versionTarget = useRef(null)
  const returnFocus = useRef(null)

  const reload = useCallback(() => setVersion((v) => v + 1), [])

  /* ── Loading ── */
  useEffect(() => {
    let live = true
    docsApi
      .listItems()
      .then((res) => {
        if (!live) return
        setLibrary(res.data.data)
        setLoadError(null)
      })
      .catch((err) => live && setLoadError(errorText(err, "Couldn’t load the documents.")))
    return () => {
      live = false
    }
  }, [version])

  useEffect(() => {
    if (view !== "trash") return undefined
    let live = true
    docsApi
      .listTrash()
      .then((res) => live && setTrash(res.data.data))
      .catch((err) => live && setLoadError(errorText(err, "Couldn’t load the trash.")))
    return () => {
      live = false
    }
  }, [view, version])

  useEffect(() => {
    if (view !== "recent") return undefined
    let live = true
    docsApi
      .listRecent()
      .then((res) => live && setRecent(res.data.data.recent))
      .catch(() => live && setRecent([]))
    return () => {
      live = false
    }
  }, [view, version])

  useEffect(() => {
    setSearchText(find)
    if (!find) return setHits(null)
    const controller = new AbortController()
    setHits(null)
    docsApi
      .searchContent(find, controller.signal)
      .then((res) => setHits(res.data.data.results))
      .catch(() => !controller.signal.aborted && setHits([]))
    return () => controller.abort()
  }, [find, version])

  /* ── Derived data ── */
  const items = useMemo(() => {
    if (!library) return []
    const counts = new Map()
    for (const i of library.items) if (i.parentId) counts.set(i.parentId, (counts.get(i.parentId) || 0) + 1)
    return library.items.map((i) => (i.kind === "folder" ? { ...i, childCount: counts.get(i._id) || 0 } : i))
  }, [library])
  const byId = useMemo(() => new Map(items.map((i) => [i._id, i])), [items])
  const folder = folderId ? byId.get(folderId) : null
  const missingFolder = Boolean(library && folderId && (!folder || folder.kind !== "folder"))
  const editableFolders = useMemo(() => items.filter((i) => i.kind === "folder" && i.canEdit), [items])
  const canAddHere = view === "all" && !missingFolder && (!folder || folder.canEdit)

  const rows = useMemo(() => {
    if (view === "trash") return trash?.items || []
    if (view === "starred") return items.filter((i) => i.starred)
    // Shared by name, top-most only: a shared folder stands for what is inside it.
    if (view === "shared") return items.filter((i) => i.sharedWithMe && !i.path.some((p) => byId.get(p.id)?.sharedWithMe))
    if (view === "recent") return (recent || []).map((r) => byId.get(r.id) && { ...byId.get(r.id), recentAt: r.at }).filter(Boolean)
    if (view === "search") {
      const words = find.toLowerCase().split(/\s+/).filter(Boolean)
      const local = items.filter((i) => matches(i, words))
      const seen = new Set(local.map((i) => i._id))
      const snippets = new Map((hits || []).map((h) => [h.id, h.snippet]))
      const inside = (hits || []).filter((h) => !seen.has(h.id) && byId.has(h.id)).map((h) => byId.get(h.id))
      return [...local, ...inside].map((i) => (snippets.get(i._id) ? { ...i, snippet: snippets.get(i._id) } : i))
    }
    // Folders first, then files, each by name.
    if (drillFiles) {
      const pool = folderId ? items.filter((i) => (i.parentId ?? null) === folderId) : items
      return pool.filter((i) => matchFile(drillFiles, i))
    }
    const here = items.filter((i) => (i.parentId ?? null) === folderId)
    return [...here.filter((i) => i.kind === "folder"), ...here.filter((i) => i.kind === "file")]
  }, [view, trash, items, recent, byId, find, hits, folderId, drillFiles])

  const go = useCallback(
    (next) => {
      const p = new URLSearchParams()
      for (const [k, v] of Object.entries(next)) if (v) p.set(k, v)
      setParams(p)
    },
    [setParams]
  )
  const setDoc = useCallback(
    (id) =>
      setParams((p) => {
        const n = new URLSearchParams(p)
        if (id) n.set("doc", id)
        else n.delete("doc")
        return n
      }),
    [setParams]
  )

  /* ── Uploads ── */
  const reloadSoon = useRef(null)
  const uploads = useUploads({
    maxFileBytes: library?.usage.maxFileBytes,
    onUploaded: () => {
      clearTimeout(reloadSoon.current)
      reloadSoon.current = setTimeout(reload, 400)
    },
  })

  const startUploads = useCallback(
    (fileList, parent = folder) => {
      const files = [...fileList]
      if (!files.length) return
      if (parent && !parent.canEdit) return toast.error(`You can’t add files to “${parent.name}”. Ask its owner for edit access.`)
      const siblings = items.filter((i) => i.kind === "file" && (i.parentId ?? null) === (parent?._id ?? null) && i.canEdit)
      const key = (name, ext) => `${name.toLowerCase()}|${ext}`
      const existing = new Map(siblings.map((i) => [key(i.name, i.file.ext), i]))
      const found = files.map((file) => ({ file, item: existing.get(key(baseName(file.name), extOf(file.name) === "jpeg" ? "jpg" : extOf(file.name))) }))
      const job = (file, versionOf) => ({ file, versionOf, parentId: parent?._id, folderName: parent?.name })
      if (found.some((f) => f.item)) setConflict({ found, job })
      else uploads.add(files.map((f) => job(f)))
    },
    [folder, items, uploads]
  )

  const resolveConflict = (choice) => {
    const { found, job } = conflict
    setConflict(null)
    if (!choice) return
    uploads.add(found.map(({ file, item }) => job(file, choice === "version" && item ? item._id : undefined)))
  }

  /* ── Actions ── */
  const patchItem = useCallback((id, next) => setLibrary((lib) => lib && { ...lib, items: lib.items.map((i) => (i._id === id ? { ...i, ...next } : i)) }), [])

  const trashItems = useCallback(
    async (targets, clear) => {
      const results = await Promise.allSettled(targets.map((t) => docsApi.trashItem(t._id)))
      const done = targets.filter((_, i) => results[i].status === "fulfilled")
      const failed = results.filter((r) => r.status === "rejected")
      if (done.length) {
        toast.success(done.length === 1 ? `“${done[0].name}” moved to the trash` : `${plural(done.length, "item")} moved to the trash`, {
          action: {
            label: "Undo",
            onClick: async () => {
              await Promise.allSettled(done.map((t) => docsApi.restoreItem(t._id)))
              reload()
            },
          },
        })
      }
      if (failed.length) toast.error(`${plural(failed.length, "item")} couldn’t be moved to the trash: ${errorText(failed[0].reason)}`)
      if (done.some((t) => t._id === docParam)) setDoc(null)
      clear?.()
      reload()
    },
    [docParam, reload, setDoc]
  )

  const actions = useMemo(
    () => ({
      open: (item, ver) => {
        returnFocus.current = document.activeElement
        if (item.kind === "folder") go({ view: "all", folder: item._id })
        else setViewer({ item, version: ver })
      },
      openFolder: (id) => go({ view: "all", folder: id }),
      details: (item) => setDoc(item._id),
      download: (item) => downloadItem(item).catch(async (err) => toast.error(await readError(err, "The download failed."))),
      star: async (item) => {
        patchItem(item._id, { starred: !item.starred })
        try {
          await docsApi.star(item._id, !item.starred)
        } catch (err) {
          patchItem(item._id, { starred: item.starred })
          toast.error(errorText(err, "Couldn’t change the star."))
        }
      },
      rename: (item) => setNameTarget({ mode: "rename", item }),
      move: (item) => setPicker({ mode: "move", items: [item] }),
      copy: (item) => setPicker({ mode: "copy", items: [item] }),
      newVersion: (item) => {
        versionTarget.current = item
        versionInput.current?.click()
      },
      trash: (item) =>
        setConfirm({
          title: `Move “${item.name}” to the trash?`,
          description:
            item.kind === "folder"
              ? `Everything inside it goes to the trash too${item.childCount ? ` (${plural(item.childCount, "item")} at its top level)` : ""}. You can restore it for 30 days.`
              : "You can restore it from the trash for 30 days. After that it’s deleted for good.",
          action: "Move to trash",
          destructive: true,
          onConfirm: () => trashItems([item]),
        }),
      afterUpload: async (item, file) => {
        if (item.needsDerive) await deriveDetails(item, file)
        reload()
      },
      restore: async (item) => {
        try {
          const res = await docsApi.restoreItem(item._id)
          const r = res.data.data
          toast.success(r.movedToTop ? `“${r.name}” restored to the top level (its folder is gone)` : `“${r.name}” restored`)
          reload()
        } catch (err) {
          toast.error(errorText(err, "Couldn’t restore it."))
        }
      },
      purge: (item) =>
        setConfirm({
          title: `Delete “${item.name}” for good?`,
          description: `${item.contained ? `It and the ${plural(item.contained, "item")} inside it` : "It"} and every version will be deleted. This can’t be undone.`,
          action: "Delete for good",
          destructive: true,
          onConfirm: async () => {
            try {
              await docsApi.purgeItem(item._id)
              toast.success(`“${item.name}” deleted for good`)
            } catch (err) {
              toast.error(errorText(err, "Couldn’t delete it."))
            }
            reload()
          },
        }),
    }),
    [go, setDoc, patchItem, trashItems, reload]
  )

  /* ── Dialog submissions ── */
  const submitName = async (values) => {
    try {
      if (nameTarget.mode === "folder") {
        const res = await docsApi.createFolder({ ...values, parentId: folder?._id ?? null })
        toast.success(`Folder “${res.data.data.item.name}” created`)
      } else {
        await docsApi.updateItem(nameTarget.item._id, values)
        toast.success("Renamed")
      }
      reload()
    } catch (err) {
      throw new Error(errorText(err, "That didn’t work."))
    }
  }

  const submitPicker = async (parentId) => {
    const { mode, items: targets } = picker
    const results = await Promise.allSettled(targets.map((t) => (mode === "copy" ? docsApi.copyItem(t._id, { parentId }) : docsApi.updateItem(t._id, { parentId }))))
    const failed = results.filter((r) => r.status === "rejected")
    const ok = results.length - failed.length
    const where = parentId ? `“${byId.get(parentId)?.name}”` : "the top level"
    reload()
    picker.clear?.()
    if (failed.length && !ok) throw new Error(errorText(failed[0].reason, "That didn’t work."))
    if (ok) toast.success(`${ok === 1 ? `“${targets[results.findIndex((r) => r.status === "fulfilled")].name}”` : plural(ok, "item")} ${mode === "copy" ? "copied" : "moved"} to ${where}`)
    if (failed.length) toast.error(`${plural(failed.length, "item")} couldn’t be ${mode === "copy" ? "copied" : "moved"}: ${errorText(failed[0].reason)}`)
  }

  /* ── Bulk actions ── */
  const libraryBulk = (selected, clear) => {
    const files = selected.filter((i) => i.kind === "file")
    const editable = selected.filter((i) => i.canEdit)
    const unstarred = selected.filter((i) => !i.starred)
    return (
      <>
        <Button
          variant="outline"
          size="sm"
          disabled={!files.length}
          onClick={async () => {
            for (const f of files) await actions.download(f)
          }}
        >
          <Download className="size-4" />
          Download ({files.length})
        </Button>
        <Button variant="outline" size="sm" disabled={!unstarred.length} onClick={() => unstarred.forEach(actions.star)}>
          <Star className="size-4" />
          Star ({unstarred.length})
        </Button>
        <Button variant="outline" size="sm" disabled={!editable.length} onClick={() => setPicker({ mode: "move", items: editable, clear })}>
          <FolderInput className="size-4" />
          Move ({editable.length})
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="text-destructive"
          disabled={!editable.length}
          onClick={() =>
            setConfirm({
              title: `Move ${plural(editable.length, "item")} to the trash?`,
              description: "Folders take everything inside them. You can restore them for 30 days.",
              action: "Move to trash",
              destructive: true,
              onConfirm: () => trashItems(editable, clear),
            })
          }
        >
          <Trash2 className="size-4" />
          Move to trash ({editable.length})
        </Button>
        {selected.length > editable.length && <span className="text-xs text-muted-foreground">{plural(selected.length - editable.length, "selected item")} you can’t change will be skipped.</span>}
      </>
    )
  }

  const trashBulk = (selected, clear) => {
    const purgeable = selected.filter((i) => i.canPurge)
    return (
      <>
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            const results = await Promise.allSettled(selected.map((i) => docsApi.restoreItem(i._id)))
            const ok = results.filter((r) => r.status === "fulfilled").length
            if (ok) toast.success(`${plural(ok, "item")} restored`)
            if (ok < results.length) toast.error(`${plural(results.length - ok, "item")} couldn’t be restored`)
            clear()
            reload()
          }}
        >
          <ArchiveRestore className="size-4" />
          Restore ({selected.length})
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="text-destructive"
          disabled={!purgeable.length}
          onClick={() =>
            setConfirm({
              title: `Delete ${plural(purgeable.length, "item")} for good?`,
              description: "They, everything inside them and every version will be deleted. This can’t be undone.",
              action: "Delete for good",
              destructive: true,
              onConfirm: async () => {
                await Promise.allSettled(purgeable.map((i) => docsApi.purgeItem(i._id)))
                toast.success(`${plural(purgeable.length, "item")} deleted for good`)
                clear()
                reload()
              },
            })
          }
        >
          <Trash2 className="size-4" />
          Delete for good ({purgeable.length})
        </Button>
      </>
    )
  }

  /* ── The details sheet follows ?doc= ── */
  const detailsItem = docParam ? byId.get(docParam) : null
  useEffect(() => {
    if (library && docParam && !byId.has(docParam)) {
      toast.error("That document isn’t available. It may have been moved to the trash, or it isn’t shared with you.")
      setDoc(null)
    }
  }, [library, docParam, byId, setDoc])

  /* ── Rendering ── */
  const usage = library?.usage
  const trashView = view === "trash"
  const columns = useMemo(() => (trashView ? createTrashColumns(actions) : createColumns(actions, { recent: view === "recent" })), [actions, trashView, view])
  const tagOptions = useMemo(() => [...new Set(items.flatMap((i) => i.tags))].sort().map((t) => ({ value: t, label: t })), [items])
  const loading = !library || (trashView && !trash) || (view === "recent" && !recent)

  const dropHandlers = canAddHere
    ? {
        onDragEnter: (e) => e.dataTransfer.types.includes("Files") && (e.preventDefault(), setDragging(true)),
        onDragOver: (e) => e.dataTransfer.types.includes("Files") && e.preventDefault(),
        onDragLeave: (e) => !e.currentTarget.contains(e.relatedTarget) && setDragging(false),
        onDrop: (e) => {
          e.preventDefault()
          setDragging(false)
          startUploads(e.dataTransfer.files)
        },
      }
    : {}

  const emptyMessage = {
    all: canAddHere ? "Nothing here yet. Drop files on this page, or use Upload." : "This folder is empty.",
    starred: "Nothing starred yet. Star documents you use often to find them here.",
    shared: "Nothing has been shared with you by name yet. Documents everyone can see are under All documents.",
    recent: "Documents you open or change show up here.",
    trash: "The trash is empty.",
    search: hits === null ? "Searching…" : `Nothing matches “${find}”.`,
  }[view]

  return (
    <div className="relative flex w-full min-w-0 flex-col p-4" {...dropHandlers}>
      <PageHeader title="Documents" description="Upload, organize and share files with your workspace.">
        <form
          role="search"
          className="relative"
          onSubmit={(e) => {
            e.preventDefault()
            const q = searchText.trim()
            if (q) go({ find: q })
          }}
        >
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            className={cn(fieldClass, "w-64 pl-8")}
            placeholder="Search all documents and their text"
            aria-label="Search all documents and the text inside them"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </form>
        {view === "all" && (
          <>
            <Button variant="outline" disabled={!canAddHere} onClick={() => setNameTarget({ mode: "folder", parentName: folder ? `“${folder.name}”` : "the top level" })}>
              <FolderPlus data-icon="inline-start" />
              New folder
            </Button>
            <Button disabled={!canAddHere} onClick={() => fileInput.current?.click()}>
              <Upload data-icon="inline-start" />
              Upload
            </Button>
          </>
        )}
      </PageHeader>

      <input
        ref={fileInput}
        type="file"
        multiple
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          startUploads(e.target.files)
          e.target.value = ""
        }}
      />
      <input
        ref={versionInput}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0]
          const item = versionTarget.current
          if (file && item) uploads.add([{ file, versionOf: item._id, folderName: item.path.at(-1)?.name }])
          e.target.value = ""
        }}
      />

      {/* Views, storage, layout */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <nav aria-label="Document views" className="flex flex-wrap gap-1">
          {VIEWS.map((v) => (
            <Button key={v.key} variant={view === v.key ? "secondary" : "ghost"} size="sm" aria-current={view === v.key ? "page" : undefined} onClick={() => go({ view: v.key === "all" ? null : v.key })}>
              <v.icon data-icon="inline-start" />
              {v.label}
            </Button>
          ))}
          {view === "search" && (
            <Button variant="secondary" size="sm" aria-current="page">
              <Search data-icon="inline-start" />
              Results for “{find}”
            </Button>
          )}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          {usage && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground" title="Storage used by this workspace, all versions and the trash included">
              <HardDrive className="size-3.5" aria-hidden="true" />
              <Progress value={Math.min(100, (usage.used / usage.quota) * 100)} className="h-1.5 w-24" aria-label="Storage used" />
              <span className="tabular-nums">
                {formatFileSize(usage.used) || "0 B"} of {formatFileSize(usage.quota)}
              </span>
            </div>
          )}
          {!trashView && (
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={layout}
              onValueChange={(v) => {
                if (!v) return
                setLayout(v)
                try {
                  localStorage.setItem(LAYOUT_KEY, v)
                } catch {
                  /* private mode */
                }
              }}
              aria-label="Layout"
            >
              <ToggleGroupItem value="table" aria-label="List">
                <List />
              </ToggleGroupItem>
              <ToggleGroupItem value="grid" aria-label="Cards">
                <LayoutGrid />
              </ToggleGroupItem>
            </ToggleGroup>
          )}
        </div>
      </div>

      {view === "all" && (
        <div className="mb-3 flex min-h-8 flex-wrap items-center gap-2">
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                {folder || missingFolder ? (
                  <BreadcrumbLink asChild>
                    <button type="button" onClick={() => go({})}>
                      All documents
                    </button>
                  </BreadcrumbLink>
                ) : (
                  <BreadcrumbPage>All documents</BreadcrumbPage>
                )}
              </BreadcrumbItem>
              {folder?.path.map((p) => (
                <Fragment key={p.id}>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem>
                    <BreadcrumbLink asChild>
                      <button type="button" onClick={() => go({ folder: p.id })}>
                        {p.name}
                      </button>
                    </BreadcrumbLink>
                  </BreadcrumbItem>
                </Fragment>
              ))}
              {folder && (
                <>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem>
                    <BreadcrumbPage>{folder.name}</BreadcrumbPage>
                  </BreadcrumbItem>
                </>
              )}
            </BreadcrumbList>
          </Breadcrumb>
          {folder && (
            <Button size="xs" variant="ghost" onClick={() => setDoc(folder._id)}>
              <Info data-icon="inline-start" />
              Folder details
            </Button>
          )}
          {folder && !folder.canEdit && <span className="text-xs text-muted-foreground">You can view this folder, but not add to it.</span>}
        </div>
      )}

      {trashView && trash && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <p>Items in the trash are deleted for good after {trash.days} days.</p>
          {trash.items.some((i) => i.canPurge) && (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto text-destructive"
              onClick={() =>
                setConfirm({
                  title: "Empty the trash?",
                  description: "Everything in the trash that you can delete, and every version of it, will be deleted for good. This can’t be undone.",
                  action: "Empty trash",
                  destructive: true,
                  onConfirm: async () => {
                    try {
                      const res = await docsApi.emptyTrash()
                      toast.success(`${plural(res.data.data.count, "item")} deleted for good`)
                    } catch (err) {
                      toast.error(errorText(err, "Couldn’t empty the trash."))
                    }
                    reload()
                  },
                })
              }
            >
              <Trash2 data-icon="inline-start" />
              Empty trash
            </Button>
          )}
        </div>
      )}

      {loadError && (
        <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {loadError}
        </p>
      )}
      <DrillChip active={drill.active} onClear={drill.clear} />
      {library?.truncated && <p className="mb-3 text-sm text-muted-foreground">Showing the first 5,000 items. Use search to find older ones.</p>}

      {missingFolder ? (
        <div className="rounded-lg border p-8 text-center text-sm text-muted-foreground">
          This folder isn’t available. It may have been moved to the trash, or it isn’t shared with you.
          <div className="mt-3">
            <Button variant="outline" size="sm" onClick={() => go({})}>
              Go to all documents
            </Button>
          </div>
        </div>
      ) : loading && !loadError ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-14 w-full rounded-lg" />
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : (
        !loading && (
          <DataTable
            key={view}
            data={rows}
            columns={columns}
            columnLabels={columnLabels}
            searchPlaceholder={trashView ? "Filter the trash..." : view === "all" ? "Filter this folder..." : "Filter these documents..."}
            emptyMessage={emptyMessage}
            exportFileName={trashView ? "documents-trash.csv" : "documents.csv"}
            defaultManagedColumn="name"
            storageKey={`documents-${view}`}
            syncUrl
            initialState={{
              columnPinning: { start: ["select", "name"] },
              columnVisibility: { location: view !== "all", createdAt: false, versionCount: false },
            }}
            layout={trashView ? "table" : layout}
            renderGrid={(gridRows) =>
              gridRows.length ? (
                <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4" aria-label="Documents">
                  {gridRows.map((row) => (
                    <li key={row.id}>
                      <ItemCard row={row} actions={actions} />
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex h-32 flex-col items-center justify-center gap-2 rounded-lg border text-sm text-muted-foreground">
                  <Search className="size-6" aria-hidden="true" />
                  {emptyMessage}
                </div>
              )
            }
            bulkActions={trashView ? trashBulk : libraryBulk}
            filters={(table) => (
              <>
                <SelectFilter table={table} columnId="type" options={TYPE_OPTIONS} allLabel="All types" />
                {!trashView && <SelectFilter table={table} columnId="access" options={ACCESS_OPTIONS} allLabel="Anyone" />}
                {!trashView && tagOptions.length > 0 && <TagFilter table={table} options={tagOptions} />}
                <MonthYearFilter table={table} columnId={trashView ? "deletedAt" : "updatedAt"} />
              </>
            )}
          />
        )
      )}

      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/5" aria-hidden="true">
          <p className="rounded-lg bg-background px-4 py-2 text-sm font-medium shadow">Drop to upload to {folder ? `“${folder.name}”` : "the top level"}</p>
        </div>
      )}

      <DetailsSheet item={detailsItem} open={Boolean(detailsItem)} onOpenChange={(open) => !open && setDoc(null)} actions={actions} onChanged={reload} />
      {viewer && (
        <FileViewer
          item={byId.get(viewer.item._id) || viewer.item}
          version={viewer.version}
          open
          onOpenChange={(open) => !open && setViewer(null)}
          returnFocusRef={returnFocus}
          onDerived={reload}
        />
      )}
      <NameDialog target={nameTarget} onClose={() => setNameTarget(null)} onSubmit={submitName} />
      <FolderPickerDialog target={picker} folders={editableFolders} onClose={() => setPicker(null)} onSubmit={submitPicker} />
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
      <ConflictDialog conflict={conflict && { matches: conflict.found.filter((f) => f.item) }} onResolve={resolveConflict} />
      <UploadPanel uploads={uploads} />
    </div>
  )
}

/** Tag filter: the column holds "a, b, c", so the chosen tag is matched inside that text. */
function TagFilter({ table, options }) {
  const column = table.getColumn("tags")
  const value = column?.getFilterValue()
  return (
    <Select
      value={value || "all"}
      onValueChange={(next) => {
        column?.setFilterValue(next === "all" ? undefined : next)
        table.setPageIndex(0)
      }}
    >
      <SelectTrigger size="sm" className="min-w-32" aria-label="Tag">
        <Tag className="size-4" aria-hidden="true" />
        <SelectValue placeholder="All tags" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All tags</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
