import { useCallback, useEffect, useId, useMemo, useState } from "react"
import { createColumnHelper } from "@tanstack/react-table"
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"
import {
  ArchiveRestore, BarChart3, Bookmark, BookmarkPlus, Briefcase, HeartPulse, LayoutGrid, List, LoaderCircle, MoreHorizontal, Pencil, Pin, PinOff,
  Plus, Receipt, Star, StarOff, Tag, Trash2, Upload, UserPlus, Users, UsersRound,
} from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass, PageHeader } from "@/components/admin/shared"
import { ClientForm } from "@/components/clients/ClientForm"
import { ClientProfile } from "@/components/clients/ClientProfile"
import { DrillChip } from "@/components/reports/DrillChip"
import { CLIENT_DRILL_KEYS, CLIENT_ROW_KEYS, clientsPlan, matchClient } from "@/components/reports/drill"
import { useDrill, useDrillNotice, useDrillPlan } from "@/components/reports/useDrill"
import { ImportDialog } from "@/components/clients/ImportDialog"
import {
  canEditClient, filterByView, formatDate, formatMoney, label, options, seesMoney, STATUSES, TIERS, viewPath, viewQuery,
} from "@/components/clients/format"
import { ClientAvatar, ErrorNotice, Field, HealthBadge, Metric, StatusBadge, TierBadge } from "@/components/clients/shared"
import { selectColumn, SortableHeader } from "@/components/data-table/columns"
import { DataTable } from "@/components/data-table/data-table"
import { SelectFilter } from "@/components/data-table/filters"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useAuth } from "@/hooks/useAuth"

const statusOptions = options(STATUSES)
const tierOptions = options(TIERS)
const directoryViews = [
  { key: "", title: "All clients", icon: UsersRound },
  { key: "starred", title: "Starred", icon: Star },
  { key: "pinned", title: "Pinned", icon: Pin },
  { key: "leads", title: "Leads", icon: UserPlus },
  { key: "at-risk", title: "At risk", icon: HeartPulse },
  { key: "trash", title: "Trash", icon: Trash2 },
]
const emptyMessages = {
  starred: "Nothing starred yet. Star clients you work with often to find them here.",
  pinned: "Pin clients from their actions menu.",
  leads: "No leads right now.",
  "at-risk": "No clients are at risk. Nice.",
  trash: "The client trash is empty. Clients stay here for 30 days.",
}
const linkButton = (to, content) => <Button asChild variant="outline"><Link to={to}>{content}</Link></Button>
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`
const isAdmin = (user) => ["admin", "superadmin"].includes(user?.role)

/** One list of clients (active or trash), reloadable, with a setter for optimistic row changes. */
function useClientList(trash, enabled, version) {
  const [state, setState] = useState({})
  useEffect(() => {
    if (!enabled) return undefined
    const controller = new AbortController()
    clientsApi.listClients({ trash }, controller.signal)
      .then((res) => !controller.signal.aborted && setState({ value: res.data.data }))
      .catch((err) => {
        if (controller.signal.aborted || err?.code === "ERR_CANCELED") return
        setState((current) => ({ ...current, error: errorMessage(err) }))
      })
    return () => controller.abort()
  }, [trash, enabled, version])
  return [state, setState]
}

function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading clients" className="grid gap-2">
      <Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" />
    </div>
  )
}

function ClientActions({ client, user, trashView, busy, onAction }) {
  const editable = canEditClient(user, client)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${client.name}`} disabled={busy}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {trashView ? (
          <>
            {editable && <DropdownMenuItem onSelect={() => onAction("restore", client)}><ArchiveRestore aria-hidden="true" /> Restore</DropdownMenuItem>}
            {isAdmin(user) && <DropdownMenuItem variant="destructive" onSelect={() => onAction("purge", client)}><Trash2 aria-hidden="true" /> Delete permanently</DropdownMenuItem>}
          </>
        ) : (
          <>
            <DropdownMenuItem onSelect={() => onAction("starred", client)}>
              {client.starred ? <StarOff aria-hidden="true" /> : <Star aria-hidden="true" />} {client.starred ? "Remove star" : "Star"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onAction("pinned", client)}>
              {client.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />} {client.pinned ? "Unpin client" : "Pin client"}
            </DropdownMenuItem>
            {editable && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onAction("edit", client)}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => onAction("trash", client)}><Trash2 aria-hidden="true" /> Move to trash</DropdownMenuItem>
              </>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ClientName({ client }) {
  return (
    <Link to={`/clients/${client._id}`} className="inline-flex max-w-full items-center gap-2.5 rounded-sm font-medium hover:underline focus-visible:outline-ring">
      <ClientAvatar client={client} className="size-8" />
      <span className="min-w-0 truncate">{client.name}</span>
      {client.starred && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-500" aria-label="Starred" />}
      {client.pinned && <Pin className="size-3.5 shrink-0 text-muted-foreground" aria-label="Pinned" />}
    </Link>
  )
}

function ClientCard({ client, money, ...actions }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle><ClientName client={client} /></CardTitle>
        <CardAction><ClientActions client={client} {...actions} /></CardAction>
        <CardDescription className="flex flex-wrap items-center gap-2">
          <StatusBadge value={client.status} trashed={actions.trashView} />
          <TierBadge value={client.tier} />
          <span>{[client.industry, client.ownerName].filter(Boolean).join(" · ")}</span>
        </CardDescription>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <HealthBadge health={client.health} />
          {money && <span className="text-muted-foreground tabular-nums">Outstanding {formatMoney(client.outstanding, client.currency)}</span>}
        </div>
        {client.tags?.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {client.tags.map((tag) => <Badge key={tag} variant="secondary" className="font-normal">{tag}</Badge>)}
          </div>
        )}
        {actions.trashView && client.purgeAt && <p className="mt-2 text-xs text-muted-foreground">Deleted for good on {formatDate(client.purgeAt)}</p>}
      </CardHeader>
    </Card>
  )
}

const columnHelper = createColumnHelper()
const baseLabels = {
  name: "Client", status: "Status", tier: "Tier", industry: "Industry", owner: "Owner", health: "Health", lastContactAt: "Last contact",
  tags: "Tags", source: "Source", email: "Email", phone: "Phone", updatedAt: "Updated", purgeAt: "Deleted for good on",
  lifetimeValue: "Lifetime value", outstanding: "Outstanding",
}
const groupOptions = [
  { value: "status", label: "Group by status" },
  { value: "tier", label: "Group by tier" },
  { value: "industry", label: "Group by industry" },
  { value: "owner", label: "Group by owner" },
]

function TagFilter({ table, options: tagOptions }) {
  const column = table.getColumn("tags")
  const value = column?.getFilterValue()
  return (
    <Select value={value || "all"} onValueChange={(next) => { column?.setFilterValue(next === "all" ? undefined : next); table.setPageIndex(0) }}>
      <SelectTrigger size="sm" className="min-w-32" aria-label="Tag">
        <Tag className="size-4" aria-hidden="true" />
        <SelectValue placeholder="All tags" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All tags</SelectItem>
        {tagOptions.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

function ClientsDataTable({ clients, fieldDefs, show, view, user, busy, onAction, bulkActions }) {
  const money = seesMoney(user)
  const trashView = show === "trash"
  const columnLabels = useMemo(() => ({
    ...baseLabels,
    ...Object.fromEntries(fieldDefs.map((f) => [`custom_${f.key}`, f.label])),
  }), [fieldDefs])
  const columns = useMemo(() => {
    const text = (id, size, cell, accessor, filterFn = "equalsString") => columnHelper.accessor(accessor || id, {
      id, size, sortFn: "text", filterFn,
      header: ({ column }) => <SortableHeader column={column} label={columnLabels[id]} />,
      cell,
    })
    const date = (id, size) => columnHelper.accessor(id, {
      id, size, sortFn: "datetime", filterFn: "includesString",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels[id]} />,
      cell: ({ getValue }) => <span className="tabular-nums">{formatDate(getValue())}</span>,
    })
    const amount = (id) => columnHelper.accessor((c) => c[id] ?? 0, {
      id, size: 140, sortFn: "basic",
      header: ({ column }) => <SortableHeader column={column} label={columnLabels[id]} align="right" />,
      cell: ({ row, getValue }) => <span className="block text-right tabular-nums">{formatMoney(getValue(), row.original.currency)}</span>,
    })
    return columnHelper.columns([
      selectColumn(columnHelper, { allLabel: "Select all clients on this page", rowLabel: (client) => `Select ${client.name}` }),
      text("name", 260, ({ row }) => <ClientName client={row.original} />, null, "includesString"),
      text("status", 115, ({ row }) => <StatusBadge value={row.original.status} trashed={trashView} />),
      text("tier", 125, ({ getValue }) => <TierBadge value={getValue()} />),
      text("industry", 150, ({ getValue }) => getValue() || "—", (c) => c.industry || ""),
      text("owner", 150, ({ getValue }) => getValue() || "—", (c) => c.ownerName || ""),
      columnHelper.accessor((c) => c.health?.score ?? -1, {
        id: "health", size: 190, sortFn: "basic",
        header: ({ column }) => <SortableHeader column={column} label={columnLabels.health} />,
        cell: ({ row }) => <HealthBadge health={row.original.health} />,
      }),
      ...(money ? [amount("lifetimeValue"), amount("outstanding")] : []),
      date("lastContactAt", 130),
      columnHelper.accessor((c) => (c.tags || []).join(", "), {
        id: "tags", size: 200, filterFn: "includesString",
        header: () => "Tags",
        cell: ({ row }) => (
          <div className="flex gap-1 overflow-hidden">
            {(row.original.tags || []).map((tag) => <Badge key={tag} variant="secondary" className="shrink-0 font-normal">{tag}</Badge>)}
          </div>
        ),
      }),
      text("source", 110, ({ getValue }) => label(getValue())),
      text("email", 200, ({ getValue }) => <span className="block truncate">{getValue() || "—"}</span>, (c) => c.email || "", "includesString"),
      text("phone", 140, ({ getValue }) => getValue() || "—", (c) => c.phone || "", "includesString"),
      date("updatedAt", 130),
      ...(trashView ? [date("purgeAt", 160)] : []),
      ...fieldDefs.map((f) => text(`custom_${f.key}`, 150, ({ getValue }) => <span className="block truncate">{getValue() || "—"}</span>, (c) => String(c.custom?.[f.key] ?? ""), "includesString")),
      columnHelper.display({
        id: "actions", size: 48, enableCellSelection: false, enableHiding: false, enableResizing: false,
        header: () => <span className="sr-only">Client actions</span>,
        cell: ({ row }) => row.getIsGrouped() ? null : <ClientActions client={row.original} user={user} trashView={trashView} busy={busy} onAction={onAction} />,
      }),
    ])
  }, [busy, columnLabels, fieldDefs, money, onAction, trashView, user])

  const tagOptions = useMemo(() => [...new Set(clients.flatMap((c) => c.tags || []))].sort().map((t) => ({ value: t, label: t })), [clients])
  const uniqueOptions = (get) => [...new Set(clients.map(get).filter(Boolean))].sort().map((v) => ({ value: v, label: v }))
  const message = !clients.length && emptyMessages[show] ? emptyMessages[show] : "No clients match the current filters."
  const hidden = { source: false, email: false, phone: false, updatedAt: false, ...Object.fromEntries(fieldDefs.map((f) => [`custom_${f.key}`, false])) }

  return (
    <DataTable
      data={clients}
      columns={columns}
      columnLabels={columnLabels}
      defaultManagedColumn="name"
      exportFileName="clients.csv"
      groupOptions={groupOptions}
      searchPlaceholder="Search clients..."
      emptyMessage={message}
      initialState={{ sorting: [{ id: "name", desc: false }], columnPinning: { start: ["select", "name"] }, columnVisibility: hidden }}
      storageKey={trashView ? "clients-trash" : "clients"}
      syncUrl
      bulkActions={bulkActions}
      layout={view === "grid" ? "grid" : "table"}
      renderGrid={(rows) => rows.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map(({ original: client }) => <ClientCard key={client._id} client={client} user={user} money={money} trashView={trashView} busy={busy} onAction={onAction} />)}
        </div>
      ) : <p className="rounded-lg border px-6 py-12 text-center text-sm font-medium">{message}</p>}
      filters={(table) => (
        <>
          <SelectFilter table={table} columnId="status" options={statusOptions} allLabel="All statuses" />
          <SelectFilter table={table} columnId="tier" options={tierOptions} allLabel="All tiers" />
          <SelectFilter table={table} columnId="industry" options={uniqueOptions((c) => c.industry)} allLabel="All industries" />
          <SelectFilter table={table} columnId="owner" options={uniqueOptions((c) => c.ownerName)} allLabel="All owners" />
          {tagOptions.length > 0 && <TagFilter table={table} options={tagOptions} />}
        </>
      )}
    />
  )
}

/** Bulk change: owner, status or a tag, for the selected clients. */
function BulkDialog({ bulk, members, onClose, onDone }) {
  const [value, setValue] = useState(bulk.kind === "status" ? "active" : "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const formId = useId()
  const titles = { ownerId: "Change owner", status: "Change status", addTag: "Add a tag" }
  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const { data } = await clientsApi.bulkClients({ ids: bulk.ids, [bulk.kind]: value.trim() })
      const { updated, skipped } = data.data
      toast.success(`${plural(updated, "client")} updated${skipped ? `, ${skipped} skipped because you can’t edit ${skipped === 1 ? "it" : "them"}` : ""}`)
      onDone()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{titles[bulk.kind]}</DialogTitle>
          <DialogDescription>Applies to {plural(bulk.ids.length, "selected client")}. Clients you can’t edit are skipped.</DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={submit} className="grid gap-3">
          {bulk.kind === "ownerId" && (
            <Field label="New owner">
              {(id) => (
                <select id={id} className={fieldClass} value={value} onChange={(e) => setValue(e.target.value)} required>
                  <option value="">Choose a person</option>
                  {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              )}
            </Field>
          )}
          {bulk.kind === "status" && (
            <Field label="New status">
              {(id) => (
                <select id={id} className={fieldClass} value={value} onChange={(e) => setValue(e.target.value)}>
                  {statusOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              )}
            </Field>
          )}
          {bulk.kind === "addTag" && (
            <Field label="Tag">{(id) => <input id={id} className={fieldClass} value={value} maxLength={30} onChange={(e) => setValue(e.target.value)} required />}</Field>
          )}
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy || !value.trim()}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function SaveViewDialog({ query, onClose, onSaved }) {
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const formId = useId()
  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const { data } = await clientsApi.createView({ name: name.trim(), query })
      toast.success(`View “${data.data.view.name}” saved`)
      onSaved(data.data.view)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Save this view</DialogTitle>
          <DialogDescription>Keeps the current search, filters, and layout so you can come back to them.</DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={submit} className="grid gap-3">
          <Field label="View name">{(id) => <input id={id} className={fieldClass} value={name} maxLength={60} required autoFocus onChange={(e) => setName(e.target.value)} />}</Field>
          {error && <ErrorNotice message={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} disabled={busy || !name.trim()}>
            {busy && <LoaderCircle className="animate-spin" data-icon="inline-start" />}Save view
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ClientDirectory() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { search } = useLocation()
  const [params, setParams] = useSearchParams()
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState(null)
  const [form, setForm] = useState(null)
  const [bulk, setBulk] = useState(null)
  const [importing, setImporting] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const [saving, setSaving] = useState(false)
  const [views, setViews] = useState([])
  const [fieldDefs, setFieldDefs] = useState([])
  const [members, setMembers] = useState([])
  const drill = useDrill(CLIENT_DRILL_KEYS, CLIENT_ROW_KEYS)
  const show = params.get("show") || ""
  const view = params.get("view") === "grid" ? "grid" : "list"
  const trashView = show === "trash"
  const money = seesMoney(user)
  const [active, setActive] = useClientList(false, true, version)
  const [trash] = useClientList(true, trashView, version)
  const current = trashView ? trash : active
  const totals = active.value

  useEffect(() => {
    clientsApi.listViews().then((res) => setViews(res.data.data.views)).catch(() => {})
    clientsApi.listFields().then((res) => setFieldDefs(res.data.data.fields)).catch(() => {})
    clientsApi.listMembers().then((res) => setMembers(res.data.data.members)).catch(() => {})
  }, [])

  // A link from Reports: what exists (people, teams, tags) decides which of its filters can be applied.
  const known = useMemo(() => {
    const items = active.value?.items
    if (!items) return null
    // The table's Owner filter lists the owners of the clients it has, so only those can be applied.
    const owners = items.filter((c) => c.ownerId && c.ownerName).map((c) => [String(c.ownerId), c.ownerName])
    return {
      ownerIdToName: new Map(owners),
      ownerNames: new Set(owners.map(([, name]) => name)),
      teamIds: new Set(items.map((c) => c.teamId).filter(Boolean).map(String)),
      tags: new Set(items.flatMap((c) => c.tags || [])),
    }
  }, [active.value])
  // Filters the table has a column for (status, tier, source, owner, tags) are moved onto it; team, health and silence filter the rows here.
  const parsed = useMemo(() => (drill.raw && known ? clientsPlan(drill.raw, known) : null), [drill.raw, known])
  const planPending = useDrillPlan(drill, parsed)
  useDrillNotice(drill.raw, parsed?.ignored || [], Boolean(parsed))
  const waitingForDrill = Boolean(drill.raw) && !trashView && !current.error && (!parsed || planPending)

  const clients = useMemo(() => {
    const items = filterByView(current.value?.items || [], show)
    if (!parsed || trashView) return items
    const now = new Date()
    return items.filter((c) => matchClient(parsed.filters, c, now))
  }, [current.value, show, parsed, trashView])
  const reload = useCallback(() => setVersion((v) => v + 1), [])
  const patchItem = useCallback((id, changes) => setActive((s) => s.value
    ? { ...s, value: { ...s.value, items: s.value.items.map((c) => (c._id === id ? { ...c, ...changes } : c)) } }
    : s), [setActive])

  function setLayout(value) {
    setParams((old) => { const next = new URLSearchParams(old); next.set("view", value); return next }, { replace: true })
  }
  function openView(key) {
    setParams((old) => {
      const next = new URLSearchParams(old)
      next.delete("page")
      if (key) next.set("show", key)
      else next.delete("show")
      return next
    }, { replace: true })
  }

  const onAction = useCallback(async (action, client) => {
    if (action === "edit") { setForm(client); return }
    if (action === "trash") {
      setConfirm({
        title: `Move “${client.name}” to the trash?`,
        description: "It stays in the trash for 30 days, and you can restore it until then. Its projects keep the client’s name.",
        action: "Move to trash", destructive: true,
        onConfirm: async () => {
          try { await clientsApi.trashClient(client._id); toast.success(`“${client.name}” moved to the trash`); reload() } catch (err) { toast.error(errorMessage(err)) }
        },
      })
      return
    }
    if (action === "purge") {
      setConfirm({
        title: `Delete “${client.name}” permanently?`,
        description: "This removes the client with its contacts, deals, invoices, timeline, and tasks. It can’t be undone.",
        action: "Delete permanently", destructive: true,
        onConfirm: async () => {
          try { await clientsApi.purgeClient(client._id); toast.success(`“${client.name}” deleted`); reload() } catch (err) { toast.error(errorMessage(err)) }
        },
      })
      return
    }
    setBusy(client._id)
    setError(null)
    try {
      if (action === "restore") {
        await clientsApi.restoreClient(client._id)
        toast.success(`“${client.name}” restored`)
        reload()
      } else {
        const { data } = await clientsApi.setClientPrefs(client._id, { [action]: !client[action] })
        patchItem(client._id, data.data)
        toast.success(action === "starred"
          ? (data.data.starred ? `“${client.name}” starred` : `Star removed from “${client.name}”`)
          : (data.data.pinned ? `“${client.name}” pinned` : `“${client.name}” unpinned`))
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally { setBusy(null) }
  }, [patchItem, reload])

  const bulkActions = (selected, clear) => {
    const ids = selected.map((c) => c._id)
    const editable = selected.filter((c) => canEditClient(user, c))
    if (trashView) {
      return (
        <>
          <Button variant="outline" size="sm" disabled={!editable.length} onClick={async () => {
            const results = await Promise.allSettled(editable.map((c) => clientsApi.restoreClient(c._id)))
            const ok = results.filter((r) => r.status === "fulfilled").length
            if (ok) toast.success(`${plural(ok, "client")} restored`)
            if (ok < results.length) toast.error(`${plural(results.length - ok, "client")} couldn’t be restored`)
            clear()
            reload()
          }}><ArchiveRestore data-icon="inline-start" /> Restore ({editable.length})</Button>
          {isAdmin(user) && <Button variant="outline" size="sm" className="text-destructive" onClick={() => setConfirm({
            title: `Delete ${plural(ids.length, "client")} permanently?`,
            description: "This removes them with their contacts, deals, invoices, timeline, and tasks. It can’t be undone.",
            action: "Delete permanently", destructive: true,
            onConfirm: async () => {
              const results = await Promise.allSettled(ids.map((id) => clientsApi.purgeClient(id)))
              const ok = results.filter((r) => r.status === "fulfilled").length
              if (ok) toast.success(`${plural(ok, "client")} deleted`)
              if (ok < results.length) toast.error(`${plural(results.length - ok, "client")} couldn’t be deleted`)
              clear()
              reload()
            },
          })}><Trash2 data-icon="inline-start" /> Delete permanently ({ids.length})</Button>}
        </>
      )
    }
    const open = (kind) => () => setBulk({ kind, ids: editable.map((c) => c._id), clear })
    return (
      <>
        <Button variant="outline" size="sm" disabled={!editable.length} onClick={open("ownerId")}><Users data-icon="inline-start" /> Change owner</Button>
        <Button variant="outline" size="sm" disabled={!editable.length} onClick={open("status")}><Briefcase data-icon="inline-start" /> Change status</Button>
        <Button variant="outline" size="sm" disabled={!editable.length} onClick={open("addTag")}><Tag data-icon="inline-start" /> Add tag</Button>
        <Button variant="outline" size="sm" className="text-destructive" disabled={!editable.length} onClick={() => setConfirm({
          title: `Move ${plural(editable.length, "client")} to the trash?`,
          description: "They stay in the trash for 30 days, and you can restore them until then.",
          action: "Move to trash", destructive: true,
          onConfirm: async () => {
            try {
              const { data } = await clientsApi.bulkClients({ ids: editable.map((c) => c._id), trash: true })
              toast.success(`${plural(data.data.updated, "client")} moved to the trash`)
              clear()
              reload()
            } catch (err) { toast.error(errorMessage(err)) }
          },
        })}><Trash2 data-icon="inline-start" /> Move to trash ({editable.length})</Button>
      </>
    )
  }

  const savedQuery = viewQuery(search)
  const deleteView = (saved) => setConfirm({
    title: `Delete the view “${saved.name}”?`, description: "Only the saved view is removed. Your clients aren’t affected.",
    action: "Delete view", destructive: true,
    onConfirm: async () => {
      try { await clientsApi.deleteView(saved._id); setViews((all) => all.filter((v) => v._id !== saved._id)); toast.success("View deleted") } catch (err) { toast.error(errorMessage(err)) }
    },
  })

  return (
    <div className="flex w-full min-w-0 flex-col p-4">
      <PageHeader title="Clients" description="Keep every client, contact, deal, and invoice in one place.">
        {linkButton("/reports?tab=clients", <><BarChart3 data-icon="inline-start" /> Reports</>)}
        {money && linkButton("/clients/pipeline", <><Briefcase data-icon="inline-start" /> Pipeline</>)}
        {money && linkButton("/clients/invoices", <><Receipt data-icon="inline-start" /> Invoices</>)}
        {totals?.canCreate && <Button variant="outline" onClick={() => setImporting(true)}><Upload data-icon="inline-start" /> Import</Button>}
        {totals?.canCreate && <Button onClick={() => setForm(true)}><Plus data-icon="inline-start" /> New client</Button>}
      </PageHeader>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Metric title="Total clients" value={totals ? totals.counts.total : "—"} icon={UsersRound} />
        <Metric title="Active clients" value={totals ? totals.counts.active : "—"} icon={Briefcase} />
        {money
          ? <Metric title="Outstanding" value={totals ? formatMoney(totals.outstanding) : "—"} icon={Receipt} />
          : <Metric title="Leads" value={totals ? totals.counts.lead : "—"} icon={UserPlus} />}
        <Metric title="At risk" value={totals ? totals.counts.atRisk : "—"} icon={HeartPulse} />
      </div>
      <DrillChip active={drill.active} onClear={drill.clear} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <nav aria-label="Client views" className="flex flex-wrap gap-1">
          {directoryViews.map(({ key, title, icon: Icon }) => {
            const isCurrent = show === key
            return (
              <Button key={key} variant={isCurrent ? "secondary" : "ghost"} size="sm" aria-current={isCurrent ? "page" : undefined} onClick={() => openView(key)}>
                <Icon data-icon="inline-start" /> {title}
              </Button>
            )
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm"><Bookmark data-icon="inline-start" /> Saved views</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-56">
              <DropdownMenuLabel>Saved views</DropdownMenuLabel>
              {views.length === 0 && <p className="px-2 py-1.5 text-sm text-muted-foreground">No saved views yet.</p>}
              {views.map((saved) => (
                <DropdownMenuItem key={saved._id} onSelect={() => navigate(viewPath(saved.query))} className="justify-between gap-2">
                  <span className="truncate">{saved.name}</span>
                  <button type="button" aria-label={`Delete the view ${saved.name}`} className="rounded-sm p-1 text-muted-foreground hover:text-destructive focus-visible:outline-ring"
                    onClick={(event) => { event.stopPropagation(); deleteView(saved) }} onKeyDown={(event) => event.stopPropagation()}>
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </button>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setSaving(true)}><BookmarkPlus aria-hidden="true" /> Save current view</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={(value) => value && setLayout(value)} aria-label="Client layout">
            <ToggleGroupItem value="list" aria-label="List"><List /></ToggleGroupItem>
            <ToggleGroupItem value="grid" aria-label="Cards"><LayoutGrid /></ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>
      {error && <div className="mb-3"><ErrorNotice message={error} /></div>}
      {current.error && <div className="mb-3"><ErrorNotice message={current.error} /></div>}
      {((!current.value && !current.error) || waitingForDrill) && <Loading />}
      {current.value && !waitingForDrill && (
        <ClientsDataTable key={show} clients={clients} fieldDefs={fieldDefs} show={show} view={view} user={user}
          busy={Boolean(busy)} onAction={onAction} bulkActions={bulkActions} />
      )}
      {form && (
        <ClientForm client={form === true ? null : form} fields={fieldDefs} members={members} onClose={() => setForm(null)}
          onSaved={(saved) => (form === true ? navigate(`/clients/${saved._id}`) : reload())} />
      )}
      {importing && <ImportDialog fields={fieldDefs} onClose={() => setImporting(false)} onDone={reload} />}
      {bulk && <BulkDialog bulk={bulk} members={members} onClose={() => setBulk(null)} onDone={() => { bulk.clear(); reload() }} />}
      {saving && <SaveViewDialog query={savedQuery} onClose={() => setSaving(false)} onSaved={(saved) => setViews((all) => [...all, saved])} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}

export default function Clients() {
  const { clientId } = useParams()
  if (clientId) return <ClientProfile key={clientId} id={clientId} />
  return <ClientDirectory />
}
