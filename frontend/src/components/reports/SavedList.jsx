import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createColumnHelper } from "@tanstack/react-table"
import { Link, useNavigate } from "react-router-dom"
import { CalendarClock, Copy, LoaderCircle, MoreHorizontal, Pencil, Plus, Share2, SquarePen, Star, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { deleteSaved, duplicateSaved, errorMessage, listSaved, setFavorite, updateSaved, wasCancelled } from "@/api/reports.api"
import { fieldClass, RelativeTime } from "@/components/admin/shared"
import { ErrorNotice, Field } from "@/components/clients/shared.jsx"
import { SortableHeader } from "@/components/data-table/columns"
import { DataTable } from "@/components/data-table/data-table"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useAuth } from "@/hooks/useAuth"
import { cn } from "@/lib/utils"
import { canAutomate, canShareLinks } from "./automation.js"
import { deniedMessage, VISIBILITY_LABELS } from "./messages.js"
import { useReportScope } from "./params.js"
import { ScheduleDialog } from "./ScheduleDialog.jsx"
import { ShareDialog } from "./ShareDialog.jsx"

const columnHelper = createColumnHelper()
const SCOPES = [
  { value: "mine", label: "Mine" },
  { value: "shared", label: "Shared with me" },
  { value: "favorites", label: "Favourites" },
]
const EMPTY = {
  mine: "You haven’t saved a report yet. Build one, or save a card from any tab.",
  shared: "Nobody has shared a report with you yet.",
  favorites: "Star a report to find it here.",
}
const columnLabels = { name: "Name", owner: "Owner", visibility: "Visibility", updatedAt: "Updated", favorite: "Star" }

function RenameDialog({ report, onClose, onRenamed }) {
  const [name, setName] = useState(report.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError("")
    try {
      onRenamed(await updateSaved(report.id, { name: name.trim() }))
      onClose()
    } catch (err) {
      setError(errorMessage(err, "Couldn’t rename this report."))
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Rename report</DialogTitle>
          <DialogDescription>Only the name changes. Its query and sharing stay as they are.</DialogDescription>
        </DialogHeader>
        <form id="rename-report" onSubmit={submit} className="grid gap-3">
          <Field label="Name">{(id) => <input id={id} className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoFocus />}</Field>
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form="rename-report" disabled={busy || !name.trim() || name.trim() === report.name}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Rename
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The row's actions. What this viewer may not do is left out, not shown broken. */
function RowMenu({ report, onAction, role }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${report.name}`}><MoreHorizontal aria-hidden="true" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onAction("open", report)}>Open</DropdownMenuItem>
        {!report.unavailable && <DropdownMenuItem onSelect={() => onAction("builder", report)}><SquarePen aria-hidden="true" /> {report.canEdit ? "Edit in builder" : "Open in builder"}</DropdownMenuItem>}
        {!report.unavailable && <DropdownMenuItem onSelect={() => onAction("duplicate", report)}><Copy aria-hidden="true" /> Duplicate</DropdownMenuItem>}
        {report.canEdit && <DropdownMenuItem onSelect={() => onAction("rename", report)}><Pencil aria-hidden="true" /> Rename</DropdownMenuItem>}
        {!report.unavailable && canAutomate(role) && <DropdownMenuItem onSelect={() => onAction("schedule", report)}><CalendarClock aria-hidden="true" /> Schedule…</DropdownMenuItem>}
        {!report.unavailable && canShareLinks(role) && <DropdownMenuItem onSelect={() => onAction("share", report)}><Share2 aria-hidden="true" /> Share link…</DropdownMenuItem>}
        {report.canEdit && <DropdownMenuSeparator />}
        {report.canEdit && <DropdownMenuItem variant="destructive" onSelect={() => onAction("delete", report)}><Trash2 aria-hidden="true" /> Delete</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The Saved tab's list: Mine, Shared with me or Favourites, with search, stars and a menu on every row. */
export function SavedList({ onOpen }) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const reports = useReportScope()
  const [scope, setScope] = useState("mine")
  const [state, setState] = useState({})
  const [version, setVersion] = useState(0)
  const [dialog, setDialog] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const itemsRef = useRef([])
  const reload = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    setState((old) => (old.scope === scope ? old : { scope }))
    listSaved({ scope }, { signal: controller.signal })
      .then((items) => setState({ scope, items }))
      .catch((err) => { if (!wasCancelled(err)) setState((old) => ({ scope, items: old.items, error: errorMessage(err, "Couldn’t load saved reports.") })) })
    return () => controller.abort()
  }, [scope, version])
  itemsRef.current = state.items || []

  // The star changes at once; if the server says no, the list goes back to how it was.
  const toggleStar = useCallback(async (report) => {
    const before = itemsRef.current
    const favorite = !report.favorite
    setState((old) => ({ ...old, items: (old.items || []).flatMap((item) => (item.id !== report.id ? [item] : scope === "favorites" && !favorite ? [] : [{ ...item, favorite }])) }))
    try {
      await setFavorite(report.id, favorite)
    } catch (err) {
      setState((old) => ({ ...old, items: before }))
      toast.error(errorMessage(err, "Couldn’t update the star."))
    }
  }, [scope])

  const onAction = useCallback(async (kind, report) => {
    if (kind === "open") onOpen(report.id)
    else if (kind === "builder") navigate(`/reports/builder/${report.id}`)
    else if (kind === "rename" || kind === "schedule" || kind === "share") setDialog({ kind, report })
    else if (kind === "delete") {
      setConfirm({
        title: `Delete “${report.name}”?`,
        description: report.visibility === "private" ? "The report and its notes are removed. This can’t be undone." : "The report and its notes are removed for everyone it’s shared with. Dashboards that use it show it as unavailable. This can’t be undone.",
        action: "Delete report",
        destructive: true,
        onConfirm: async () => {
          try {
            await deleteSaved(report.id)
            toast.success("Report deleted")
            reload()
          } catch (err) {
            toast.error(errorMessage(err, "Couldn’t delete this report."))
          }
        },
      })
    } else if (kind === "duplicate") {
      try {
        const copy = await duplicateSaved(report.id)
        toast.success(`Duplicated as “${copy.name}”`, { description: "The copy is private and in Mine.", action: { label: "Open", onClick: () => onOpen(copy.id) } })
        if (scope === "mine") reload()
      } catch (err) {
        toast.error(errorMessage(err, "Couldn’t duplicate this report."))
      }
    }
  }, [navigate, onOpen, reload, scope])

  const columns = useMemo(() => columnHelper.columns([
    columnHelper.accessor((row) => row.name, {
      id: "name", size: 280, filterFn: "includesString", sortingFn: "alphanumeric",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels.name} />,
      cell: ({ row }) => (
        <span className="block min-w-0">
          <button type="button" onClick={() => onOpen(row.original.id)} className="max-w-full truncate rounded-sm text-left font-medium underline-offset-4 hover:underline focus-visible:outline-ring">{row.original.name}</button>
          {(row.original.unavailable || row.original.description) && <span className="block truncate text-xs text-muted-foreground">{row.original.unavailable ? deniedMessage(row.original.reason) : row.original.description}</span>}
        </span>
      ),
    }),
    columnHelper.accessor((row) => (row.mine ? "You" : row.ownerName || "Former account"), {
      id: "owner", size: 160, filterFn: "includesString",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels.owner} />,
      cell: ({ getValue }) => <span className="truncate">{getValue()}</span>,
    }),
    columnHelper.accessor((row) => VISIBILITY_LABELS[row.visibility] || row.visibility, {
      id: "visibility", size: 120, filterFn: "includesString",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels.visibility} />,
      cell: ({ getValue }) => <Badge variant="outline">{getValue()}</Badge>,
    }),
    columnHelper.accessor((row) => row.updatedAt, {
      id: "updatedAt", size: 140, filterFn: "includesString",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels.updatedAt} />,
      cell: ({ getValue }) => <span className="whitespace-nowrap text-muted-foreground"><RelativeTime value={getValue()} /></span>,
    }),
    columnHelper.accessor((row) => (row.favorite ? "Starred" : ""), {
      id: "favorite", size: 70, enableSorting: false, filterFn: "includesString",
      header: () => <span className="sr-only">Star</span>,
      cell: ({ row }) => (
        <Button variant="ghost" size="icon-sm" aria-pressed={row.original.favorite} aria-label={`${row.original.favorite ? "Remove star from" : "Star"} ${row.original.name}`} onClick={() => toggleStar(row.original)}>
          <Star aria-hidden="true" className={cn(row.original.favorite && "fill-amber-400 text-amber-500")} />
        </Button>
      ),
    }),
    columnHelper.display({
      id: "actions", size: 48, enableHiding: false, enableResizing: false,
      header: () => <span className="sr-only">Report actions</span>,
      cell: ({ row }) => <RowMenu report={row.original} onAction={onAction} role={user?.role} />,
    }),
  ]), [onAction, onOpen, toggleStar, user?.role])

  const items = state.items
  // The shared table identifies a row by `_id`.
  const rows = useMemo(() => (items || []).map((item) => ({ ...item, _id: item.id })), [items])
  return (
    <div className="grid gap-3 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" variant="outline" size="sm" value={scope} onValueChange={(value) => value && setScope(value)} aria-label="Which saved reports">
          {SCOPES.map((s) => <ToggleGroupItem key={s.value} value={s.value}>{s.label}</ToggleGroupItem>)}
        </ToggleGroup>
        <Button asChild size="sm" className="ml-auto"><Link to="/reports/builder"><Plus data-icon="inline-start" /> New report</Link></Button>
      </div>
      {state.error && (
        <div className="grid gap-2">
          <ErrorNotice message={state.error} />
          <div><Button size="sm" variant="outline" onClick={reload}>Retry</Button></div>
        </div>
      )}
      {!items && !state.error && <div aria-busy="true" aria-label="Loading saved reports" className="grid gap-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>}
      {items && (
        <DataTable
          key={scope}
          data={rows}
          columns={columns}
          columnLabels={columnLabels}
          defaultManagedColumn="name"
          exportFileName="saved-reports.csv"
          searchPlaceholder="Search saved reports..."
          emptyMessage={EMPTY[scope]}
          initialState={{ sorting: [{ id: "updatedAt", desc: true }] }}
          storageKey="reports-saved"
        />
      )}
      {dialog?.kind === "rename" && (
        <RenameDialog
          report={dialog.report}
          onClose={() => setDialog(null)}
          onRenamed={(updated) => {
            toast.success("Report renamed")
            setState((old) => ({ ...old, items: (old.items || []).map((item) => (item.id === updated.id ? { ...item, ...updated } : item)) }))
          }}
        />
      )}
      {dialog?.kind === "schedule" && <ScheduleDialog target={{ type: "report", id: dialog.report.id, name: dialog.report.name }} zone={reports?.zone} onClose={() => setDialog(null)} />}
      {dialog?.kind === "share" && <ShareDialog target={{ type: "report", id: dialog.report.id, name: dialog.report.name }} catalog={reports?.catalog} onClose={() => setDialog(null)} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
