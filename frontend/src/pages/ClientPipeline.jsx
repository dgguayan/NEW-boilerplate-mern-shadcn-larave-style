import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import {
  closestCorners, DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDroppable, useSensor, useSensors,
} from "@dnd-kit/core"
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { BarChart3, Briefcase, CircleX, GripVertical, MoreHorizontal, Pencil, Plus, Receipt, Trash2, TrendingUp, Trophy } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { fieldClass, PageHeader } from "@/components/admin/shared"
import { DealDialog, LostDialog } from "@/components/clients/ClientDeals"
import {
  commonCurrency, DEAL_STAGES, formatDate, formatMoney, label, moveDeal, openForecast, quarterSummary, STAGE_PROBABILITY, withTotals,
} from "@/components/clients/format"
import { ErrorNotice, Metric } from "@/components/clients/shared"
import { DrillChip } from "@/components/reports/DrillChip"
import { DEAL_DRILL_KEYS, dealsDrill, dealsKnown, matchDeal } from "@/components/reports/drill"
import { useDrill, useDrillNotice } from "@/components/reports/useDrill"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

const findStage = (stages, id) => stages.find((s) => s.stage === id) || stages.find((s) => s.deals.some((d) => d._id === id))

function CardMenu({ deal, onMove, onEdit, onDelete }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${deal.title}`}><MoreHorizontal /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {DEAL_STAGES.filter((s) => s !== deal.stage).map((s) => <DropdownMenuItem key={s} onSelect={() => onMove(deal, s)}>Move to {label(s).toLowerCase()}</DropdownMenuItem>)}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onEdit(deal)}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={() => onDelete(deal)}><Trash2 aria-hidden="true" /> Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function DealCard({ deal, handle, menu, className, style, innerRef }) {
  return (
    <div ref={innerRef} style={style} className={cn("rounded-lg border bg-card p-3 text-sm shadow-xs", className)}>
      <div className="flex items-start gap-1">
        {handle}
        <div className="min-w-0 flex-1">
          <p className="wrap-break-word font-medium">{deal.title}</p>
          <Link to={`/clients/${deal.clientId}?tab=deals`} className="block truncate text-xs text-muted-foreground hover:underline">{deal.clientName}</Link>
        </div>
        {menu}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="font-medium tabular-nums">{formatMoney(deal.value, deal.currency)}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{deal.probability ?? STAGE_PROBABILITY[deal.stage]}%</span>
      </div>
      <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        {deal.expectedCloseAt && <span className="tabular-nums">Expected {formatDate(deal.expectedCloseAt)}</span>}
        {deal.ownerName && <span>{deal.ownerName}</span>}
      </p>
      {deal.stage === "lost" && deal.lostReason && <p className="mt-1 text-xs text-muted-foreground">Reason: {deal.lostReason}</p>}
    </div>
  )
}

function SortableDeal({ deal, ...menuProps }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: deal._id })
  return (
    <DealCard
      deal={deal}
      innerRef={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && "opacity-40")}
      handle={(
        <button ref={setActivatorNodeRef} type="button" aria-label={`Move ${deal.title}. Press space to pick it up, then use the arrow keys.`}
          className="-ml-1 mt-0.5 cursor-grab touch-none rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-ring active:cursor-grabbing" {...attributes} {...listeners}>
          <GripVertical className="size-4" aria-hidden="true" />
        </button>
      )}
      menu={<CardMenu deal={deal} {...menuProps} />}
    />
  )
}

function Column({ column, ...menuProps }) {
  const { setNodeRef, isOver } = useDroppable({ id: column.stage })
  const currency = commonCurrency(column.deals)
  return (
    <section aria-labelledby={`stage-${column.stage}`} className={cn("flex min-w-0 flex-col rounded-lg border bg-muted/30", isOver && "ring-2 ring-ring/50")}>
      <header className="grid gap-0.5 border-b px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <h2 id={`stage-${column.stage}`} className="text-sm font-semibold">{label(column.stage)}</h2>
          <Badge variant="secondary" className="tabular-nums">{column.deals.length}</Badge>
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">
          {formatMoney(column.total, currency)}
          {column.stage !== "won" && column.stage !== "lost" && <> · {formatMoney(column.weighted, currency)} weighted ({STAGE_PROBABILITY[column.stage]}%)</>}
        </p>
      </header>
      <SortableContext items={column.deals.map((d) => d._id)} strategy={verticalListSortingStrategy}>
        <div ref={setNodeRef} className="grid min-h-24 flex-1 content-start gap-2 p-2">
          {column.deals.map((deal) => <SortableDeal key={deal._id} deal={deal} {...menuProps} />)}
          {column.deals.length === 0 && <p className="px-2 py-4 text-center text-xs text-muted-foreground">Drop a deal here</p>}
        </div>
      </SortableContext>
    </section>
  )
}

export default function ClientPipeline() {
  const [stages, setStages] = useState(null)
  const [error, setError] = useState(null)
  const [ownerId, setOwnerId] = useState("")
  const [members, setMembers] = useState(null)
  const [clients, setClients] = useState([])
  const [sourced, setSourced] = useState(undefined) // the clients a report link’s source filter needs, null when they can’t be loaded
  const drill = useDrill(DEAL_DRILL_KEYS)
  const [version, setVersion] = useState(0)
  const [activeId, setActiveId] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [lost, setLost] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const snapshot = useRef(null)
  const reload = useCallback(() => setVersion((v) => v + 1), [])

  useEffect(() => {
    clientsApi.listMembers().then((res) => setMembers(res.data.data.members)).catch(() => setMembers([]))
    clientsApi.listClients().then((res) => { setClients(res.data.data.items); setSourced(res.data.data.items) }).catch(() => setSourced(null))
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    clientsApi.dealBoard(ownerId ? { ownerId } : undefined, controller.signal)
      .then((res) => { if (!controller.signal.aborted) { setStages(res.data.data.stages); setError(null) } })
      .catch((err) => { if (!controller.signal.aborted && err?.code !== "ERR_CANCELED") setError(errorMessage(err)) })
    return () => controller.abort()
  }, [ownerId, version])

  // A link from Reports: who owns deals and which clients have them decides which of its filters can be applied.
  const known = useMemo(
    () => (drill.raw && stages && members && (!drill.raw.source || sourced !== undefined) ? dealsKnown(stages.flatMap((s) => s.deals), members, sourced || null) : null),
    [drill.raw, stages, members, sourced],
  )
  const parsed = useMemo(() => (known ? dealsDrill(drill.raw, known) : null), [drill.raw, known])
  useDrillNotice(drill.raw, parsed?.ignored || [], Boolean(parsed), "deals")
  // An owner the page's own server-side select offers is picked there; everything else narrows the cards on screen.
  const picked = parsed?.filters.owner
  const drillOwner = picked && members?.some((m) => String(m.id) === picked) ? picked : undefined
  useEffect(() => { if (drillOwner) setOwnerId(drillOwner) }, [drillOwner])
  const shown = useMemo(() => {
    if (!stages || !parsed) return stages
    const filters = { ...parsed.filters, ...(drillOwner && { owner: undefined }) }
    return stages.map((column) => withTotals(column.stage, column.deals.filter((deal) => matchDeal(filters, deal, known))))
  }, [stages, parsed, known, drillOwner])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const dealOf = (id) => stages?.flatMap((s) => s.deals).find((d) => d._id === id)
  const active = activeId && dealOf(activeId)

  // Saves a move; the board already shows it, so a failure puts the old board back (the lost-reason dialog shows its own error and the board goes back when it is cancelled).
  async function save(before, deal, stage, order, renumbered, lostReason, revert = true) {
    try {
      await Promise.all(renumbered.map((r) => clientsApi.updateDeal(r._id, { order: r.order })))
      await clientsApi.updateDeal(deal._id, { stage, order, ...(lostReason && { lostReason }) })
      if (stage !== before.stage) toast.success(`“${deal.title}” moved to ${label(stage).toLowerCase()}`)
      reload()
    } catch (err) {
      if (revert) {
        setStages(before.stages)
        toast.error(errorMessage(err))
      }
      throw err
    }
  }

  function commit(before, deal, stage, { order, renumbered }) {
    if (stage === "lost" && before.stage !== "lost") {
      setLost({ deal, onSubmit: (reason) => save(before, deal, stage, order, renumbered, reason, false), onCancel: () => setStages(before.stages) })
      return
    }
    save(before, deal, stage, order, renumbered).catch(() => {})
  }

  function moveTo(deal, stage) {
    const before = { stages, stage: deal.stage }
    const target = stages.find((s) => s.stage === stage)
    const next = moveDeal(stages, deal._id, stage, target.deals.length)
    setStages(next.stages)
    commit(before, deal, stage, next)
  }

  function onDragStart({ active: a }) {
    snapshot.current = { stages, stage: dealOf(a.id)?.stage }
    setActiveId(a.id)
  }

  function onDragOver({ active: a, over }) {
    if (!over) return
    setStages((prev) => {
      const from = findStage(prev, a.id)
      const to = findStage(prev, over.id)
      if (!from || !to || from.stage === to.stage) return prev
      const index = to.stage === over.id ? to.deals.length : to.deals.findIndex((d) => d._id === over.id)
      return moveDeal(prev, a.id, to.stage, index).stages
    })
  }

  function onDragEnd({ active: a, over }) {
    const before = snapshot.current
    setActiveId(null)
    if (!over || !before) return setStages(before?.stages ?? stages)
    const column = findStage(stages, a.id)
    const from = column.deals.findIndex((d) => d._id === a.id)
    const overIndex = column.deals.findIndex((d) => d._id === over.id)
    const to = overIndex >= 0 ? overIndex : from
    const moved = moveDeal(stages, a.id, column.stage, to)
    const deal = before.stages.flatMap((s) => s.deals).find((d) => d._id === a.id)
    if (column.stage === before.stage && to === before.stages.find((s) => s.stage === before.stage).deals.findIndex((d) => d._id === a.id)) return setStages(before.stages)
    setStages(moved.stages)
    commit(before, deal, column.stage, moved)
  }

  const clearDrill = () => {
    if (drillOwner) setOwnerId("")
    drill.clear()
  }
  const onCancel = () => { setActiveId(null); if (snapshot.current) setStages(snapshot.current.stages) }
  const askDelete = (deal) => setConfirm({
    title: `Delete “${deal.title}”?`, description: "The deal is removed from the pipeline. This can’t be undone.", action: "Delete deal", destructive: true,
    onConfirm: async () => {
      try { await clientsApi.deleteDeal(deal._id); toast.success("Deal deleted"); reload() } catch (err) { toast.error(errorMessage(err)) }
    },
  })

  const forecast = stages ? openForecast(stages) : null
  const quarter = stages ? quarterSummary(stages) : null
  const all = stages?.flatMap((s) => s.deals) || []
  const currency = commonCurrency(all)
  const count = (part) => (part ? `${part.count} ${part.count === 1 ? "deal" : "deals"}` : undefined)
  const announcements = {
    onDragStart: ({ active: a }) => `Picked up ${dealOf(a.id)?.title || "deal"}.`,
    onDragOver: ({ active: a, over }) => (over ? `${dealOf(a.id)?.title || "Deal"} is over ${label(findStage(stages, over.id)?.stage || "")}.` : undefined),
    onDragEnd: ({ active: a, over }) => (over ? `${dealOf(a.id)?.title || "Deal"} dropped in ${label(findStage(stages, a.id)?.stage || "")}.` : "Move cancelled."),
    onDragCancel: () => "Move cancelled.",
  }

  return (
    <div className="flex w-full min-w-0 flex-col p-4">
      <PageHeader title="Pipeline" description="Every open deal by stage. Drag a card to change its stage, or use its menu.">
        <Button asChild variant="outline"><Link to="/reports?tab=pipeline"><BarChart3 data-icon="inline-start" /> Reports</Link></Button>
        <Button asChild variant="outline"><Link to="/clients/invoices"><Receipt data-icon="inline-start" /> Invoices</Link></Button>
        <Button onClick={() => setDialog({})}><Plus data-icon="inline-start" /> Add deal</Button>
      </PageHeader>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Metric title="Open pipeline" value={forecast ? formatMoney(forecast.total, currency) : "—"} icon={Briefcase} />
        <Metric title="Weighted forecast" value={forecast ? formatMoney(forecast.weighted, currency) : "—"} icon={TrendingUp} />
        <Metric title="Won this quarter" value={quarter ? formatMoney(quarter.won.total, currency) : "—"} note={count(quarter?.won)} icon={Trophy} />
        <Metric title="Lost this quarter" value={quarter ? formatMoney(quarter.lost.total, currency) : "—"} note={count(quarter?.lost)} icon={CircleX} />
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label htmlFor="pipeline-owner" className="text-sm font-medium">Owner</label>
        <select id="pipeline-owner" className={cn(fieldClass, "w-auto min-w-40")} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
          <option value="">Everyone</option>
          {(members || []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </div>
      <DrillChip active={drill.active} onClear={clearDrill} />
      {error && <div className="mb-3"><ErrorNotice message={error} /></div>}
      {!stages && !error && <div aria-busy="true" aria-label="Loading the pipeline" className="grid grid-cols-3 gap-3"><Skeleton className="h-64" /><Skeleton className="h-64" /><Skeleton className="h-64" /></div>}
      {stages && (
        <DndContext sensors={sensors} collisionDetection={closestCorners} accessibility={{ announcements }}
          onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={onCancel}>
          <div className="grid auto-cols-[minmax(16rem,1fr)] grid-flow-col gap-3 overflow-x-auto pb-2 xl:grid-flow-row xl:grid-cols-6">
            {(shown || stages).map((column) => <Column key={column.stage} column={column} onMove={moveTo} onEdit={setDialog} onDelete={askDelete} />)}
          </div>
          <DragOverlay>{active ? <DealCard deal={active} className="shadow-lg" /> : null}</DragOverlay>
        </DndContext>
      )}
      {stages && all.length === 0 && !error && <p className="mt-3 text-center text-sm text-muted-foreground">No deals yet. Add one to start your pipeline.</p>}
      {dialog && <DealDialog deal={dialog._id ? dialog : null} clients={clients} members={members || []} onClose={() => setDialog(null)} onSaved={reload} />}
      {lost && <LostDialog deal={lost.deal} onSubmit={lost.onSubmit} onClose={(done) => { if (!done) lost.onCancel(); setLost(null) }} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
