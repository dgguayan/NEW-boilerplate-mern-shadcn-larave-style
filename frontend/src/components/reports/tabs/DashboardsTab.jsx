import { useCallback, useEffect, useMemo, useState } from "react"
import { createColumnHelper } from "@tanstack/react-table"
import { Link, useNavigate } from "react-router-dom"
import { CalendarClock, Copy, MoreHorizontal, Pencil, Plus, Share2, Star, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { createDashboard, deleteDashboard, errorMessage, getDashboard, listDashboards, setDefaultDashboard, updateDashboard, wasCancelled } from "@/api/reports.api"
import { RelativeTime } from "@/components/admin/shared"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { SortableHeader } from "@/components/data-table/columns"
import { DataTable } from "@/components/data-table/data-table"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useAuth } from "@/hooks/useAuth"
import { canAutomate, canShareLinks } from "../automation.js"
import { widgetsForSave } from "../builder.js"
import { VISIBILITY_LABELS } from "../messages.js"
import { useReportScope } from "../params.js"
import { SaveReportDialog } from "../SaveReportDialog.jsx"
import { ScheduleDialog } from "../ScheduleDialog.jsx"
import { ShareDialog } from "../ShareDialog.jsx"

const columnHelper = createColumnHelper()
const SCOPES = [{ value: "mine", label: "Mine" }, { value: "shared", label: "Shared with me" }]
const EMPTY = {
  mine: "You haven’t made a dashboard yet. Choose New dashboard, or open the menu on any chart and choose “Pin to dashboard”.",
  shared: "Nobody has shared a dashboard with you yet.",
}
const columnLabels = { default: "Default", name: "Name", owner: "Owner", visibility: "Visibility", widgets: "Widgets", updatedAt: "Updated" }

function RowMenu({ item, onAction, role }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${item.name}`}><MoreHorizontal aria-hidden="true" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onAction("open", item)}>Open</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction("default", item)}><Star aria-hidden="true" /> {item.isDefault ? "Remove as default" : "Set as default"}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction("duplicate", item)}><Copy aria-hidden="true" /> Duplicate</DropdownMenuItem>
        {item.canEdit && <DropdownMenuItem onSelect={() => onAction("rename", item)}><Pencil aria-hidden="true" /> Rename and sharing</DropdownMenuItem>}
        {canAutomate(role) && <DropdownMenuItem onSelect={() => onAction("schedule", item)}><CalendarClock aria-hidden="true" /> Schedule…</DropdownMenuItem>}
        {canShareLinks(role) && <DropdownMenuItem onSelect={() => onAction("share", item)}><Share2 aria-hidden="true" /> Share link…</DropdownMenuItem>}
        {item.canEdit && <DropdownMenuSeparator />}
        {item.canEdit && <DropdownMenuItem variant="destructive" onSelect={() => onAction("delete", item)}><Trash2 aria-hidden="true" /> Delete</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The Dashboards tab: Mine and Shared with me, with the default one first, and New, Set as default, Rename, Duplicate and Delete. */
export function DashboardsTab() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const reports = useReportScope()
  const [scope, setScope] = useState("mine")
  const [state, setState] = useState({})
  const [version, setVersion] = useState(0)
  const [dialog, setDialog] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const reload = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    listDashboards({ signal: controller.signal })
      .then((items) => setState({ items }))
      .catch((err) => { if (!wasCancelled(err)) setState((old) => ({ items: old.items, error: errorMessage(err, "Couldn’t load dashboards.") })) })
    return () => controller.abort()
  }, [version])

  const open = useCallback((id) => navigate(`/reports/dashboards/${id}`), [navigate])

  const onAction = useCallback(async (kind, item) => {
    if (kind === "open") open(item.id)
    else if (kind === "rename" || kind === "schedule" || kind === "share") setDialog({ kind, item })
    else if (kind === "default") {
      try {
        const out = await setDefaultDashboard(item.id, !item.isDefault)
        toast.success(out.defaultDashboardId === item.id ? `“${item.name}” is now your default dashboard` : "Default dashboard cleared")
        reload()
      } catch (err) {
        toast.error(errorMessage(err, "Couldn’t change your default dashboard."))
      }
    } else if (kind === "duplicate") {
      try {
        const full = await getDashboard(item.id)
        // A widget this person can't use can't be copied, and says nothing about what it was.
        const usable = full.widgets.filter((w) => !w.unavailable)
        const copy = await createDashboard({ name: `Copy of ${full.name}`.slice(0, 80), widgets: widgetsForSave(usable), ...(full.range && { range: full.range }), filters: full.filters || {} })
        const left = full.widgets.length - usable.length
        toast.success(`Duplicated as “${copy.name}”`, { description: `The copy is private.${left ? ` ${left === 1 ? "1 widget" : `${left} widgets`} you can’t see weren’t copied.` : ""}`, action: { label: "Open", onClick: () => open(copy.id) } })
        reload()
      } catch (err) {
        toast.error(errorMessage(err, "Couldn’t duplicate this dashboard."))
      }
    } else if (kind === "delete") {
      setConfirm({
        title: `Delete “${item.name}”?`,
        description: item.visibility === "private" ? "The dashboard is removed. The reports on it are not. This can’t be undone." : "The dashboard is removed for everyone it’s shared with. The reports on it are not. This can’t be undone.",
        action: "Delete dashboard", destructive: true,
        onConfirm: async () => {
          try {
            await deleteDashboard(item.id)
            toast.success("Dashboard deleted")
            reload()
          } catch (err) {
            toast.error(errorMessage(err, "Couldn’t delete this dashboard."))
          }
        },
      })
    }
  }, [open, reload])

  const columns = useMemo(() => columnHelper.columns([
    columnHelper.accessor((row) => (row.isDefault ? 1 : 0), {
      id: "default", size: 90, filterFn: "includesString",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels.default} />,
      cell: ({ row }) => (row.original.isDefault ? <Badge>Default</Badge> : <span className="sr-only">Not the default</span>),
    }),
    columnHelper.accessor((row) => row.name, {
      id: "name", size: 280, filterFn: "includesString", sortingFn: "alphanumeric",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels.name} />,
      cell: ({ row }) => <Link to={`/reports/dashboards/${row.original.id}`} className="block max-w-full truncate font-medium underline-offset-4 hover:underline">{row.original.name}</Link>,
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
    columnHelper.accessor((row) => row.widgetCount, {
      id: "widgets", size: 100, filterFn: "includesString",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels.widgets} />,
      cell: ({ getValue }) => <span className="tabular-nums">{getValue()}</span>,
    }),
    columnHelper.accessor((row) => row.updatedAt, {
      id: "updatedAt", size: 140, filterFn: "includesString",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels.updatedAt} />,
      cell: ({ getValue }) => <span className="whitespace-nowrap text-muted-foreground"><RelativeTime value={getValue()} /></span>,
    }),
    columnHelper.display({
      id: "actions", size: 48, enableHiding: false, enableResizing: false,
      header: () => <span className="sr-only">Dashboard actions</span>,
      cell: ({ row }) => <RowMenu item={row.original} onAction={onAction} role={user?.role} />,
    }),
  ]), [onAction, user?.role])

  const items = state.items
  const rows = useMemo(() => (items || []).filter((i) => (scope === "mine" ? i.mine : !i.mine)).map((item) => ({ ...item, _id: item.id })), [items, scope])

  return (
    <div className="grid gap-3 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" variant="outline" size="sm" value={scope} onValueChange={(value) => value && setScope(value)} aria-label="Which dashboards">
          {SCOPES.map((s) => <ToggleGroupItem key={s.value} value={s.value}>{s.label}</ToggleGroupItem>)}
        </ToggleGroup>
        <Button size="sm" className="ml-auto" onClick={() => setDialog({ kind: "new" })}><Plus data-icon="inline-start" /> New dashboard</Button>
      </div>
      {state.error && (
        <div className="grid gap-2">
          <ErrorNotice message={state.error} />
          <div><Button size="sm" variant="outline" onClick={reload}>Retry</Button></div>
        </div>
      )}
      {!items && !state.error && <div aria-busy="true" aria-label="Loading dashboards" className="grid gap-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>}
      {items && (
        <DataTable
          key={scope}
          data={rows}
          columns={columns}
          columnLabels={columnLabels}
          defaultManagedColumn="name"
          exportFileName="dashboards.csv"
          searchPlaceholder="Search dashboards..."
          emptyMessage={EMPTY[scope]}
          initialState={{ sorting: [{ id: "default", desc: true }, { id: "updatedAt", desc: true }] }}
          storageKey="reports-dashboards"
        />
      )}
      {dialog?.kind === "new" && (
        <SaveReportDialog
          heading="New dashboard" description="A dashboard is a grid of reports. It starts empty: add saved reports, or pin any chart to it." submitLabel="Create dashboard"
          withDescription={false} failure="Couldn’t create this dashboard." onClose={() => setDialog(null)}
          onSubmit={async ({ name, visibility, teamId }) => {
            const made = await createDashboard({ name, visibility, teamId, widgets: [] })
            open(made.id)
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <SaveReportDialog
          heading="Rename and sharing" description="Only the name and who can see this dashboard change here." submitLabel="Save" withDescription={false}
          failure="Couldn’t save this dashboard." initial={{ name: dialog.item.name, visibility: dialog.item.visibility, teamId: dialog.item.teamId }}
          onClose={() => setDialog(null)}
          onSubmit={async ({ name, visibility, teamId }) => { await updateDashboard(dialog.item.id, { name, visibility, teamId }); toast.success("Dashboard saved"); reload() }}
        />
      )}
      {dialog?.kind === "schedule" && <ScheduleDialog target={{ type: "dashboard", id: dialog.item.id, name: dialog.item.name }} zone={reports?.zone} onClose={() => setDialog(null)} />}
      {dialog?.kind === "share" && <ShareDialog target={{ type: "dashboard", id: dialog.item.id, name: dialog.item.name }} catalog={reports?.catalog} onClose={() => setDialog(null)} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
