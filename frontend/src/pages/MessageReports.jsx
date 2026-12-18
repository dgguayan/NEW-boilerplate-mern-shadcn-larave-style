import { useEffect, useMemo, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { DateTime } from "luxon"
import { BarChart3, CircleCheck, Flag, LoaderCircle, RefreshCw, ShieldAlert, Trash2 } from "lucide-react"
import { toast } from "sonner"

import * as messagesApi from "@/api/messages.api"
import { PageHeader, fieldClass } from "@/components/admin/shared"
import { DrillChip } from "@/components/reports/DrillChip"
import { instantsOf, MESSAGE_DRILL_KEYS, messageReportsDrill } from "@/components/reports/drill"
import { useDrill, useDrillNotice } from "@/components/reports/useDrill"
import { useConfirm } from "@/components/map/ConfirmDialog"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

const REASON = { harassment: "Harassment or bullying", spam: "Spam", inappropriate: "Inappropriate content", other: "Something else" }
const STATUS = {
  open: { label: "Open", icon: Flag },
  dismissed: { label: "Dismissed", icon: CircleCheck },
  removed: { label: "Message removed", icon: Trash2 },
}

function StatusBadge({ status }) {
  const meta = STATUS[status] || STATUS.open
  return (
    <Badge variant={status === "open" ? "default" : "secondary"} className="gap-1">
      <meta.icon className="size-3" aria-hidden="true" />
      {meta.label}
    </Badge>
  )
}

function Snapshot({ m, reported }) {
  return (
    <li className={cn("rounded-lg border px-3 py-2 text-sm", reported && "border-destructive/40 bg-destructive/5")}>
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{m.senderName}</span>
        {DateTime.fromISO(m.createdAt).toLocaleString(DateTime.DATETIME_MED)}
        {reported && <Badge variant="destructive" className="ml-auto">Reported</Badge>}
      </p>
      <p className="mt-1 whitespace-pre-wrap break-words">{m.text || <span className="italic text-muted-foreground">No text</span>}</p>
      {m.attachments?.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Attached: {m.attachments.map((a) => a.name).join(", ")}</p>}
    </li>
  )
}

function ReportDetails({ report, onClose, onResolve }) {
  const [busy, setBusy] = useState(null)
  const [confirm, confirmDialog] = useConfirm()
  const resolve = async (action) => {
    if (action === "remove" && !(await confirm({ title: "Remove this message for everyone?", description: "It will show as “Removed by an administrator” in the conversation. Its files are deleted.", confirmLabel: "Remove message" }))) return
    setBusy(action)
    try {
      await onResolve(report, action)
    } finally {
      setBusy(null)
    }
  }
  return (
    <Sheet open={Boolean(report)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full overflow-y-auto data-[side=right]:sm:max-w-md">
        {report && (
          <>
            <SheetHeader className="gap-2 pr-12">
              <StatusBadge status={report.status} />
              <SheetTitle className="leading-snug">{REASON[report.reason]}</SheetTitle>
              <SheetDescription>
                Reported by {report.reporter.name} {DateTime.fromISO(report.createdAt).toRelative()} about a message from {report.reported.name}.
              </SheetDescription>
            </SheetHeader>
            <div className="space-y-4 px-4 pb-6">
              {report.note && (
                <section>
                  <h3 className="mb-1 text-sm font-medium">Note from {report.reporter.name}</h3>
                  <p className="rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">{report.note}</p>
                </section>
              )}
              <section>
                <h3 className="mb-1 text-sm font-medium">Messages</h3>
                <p className="mb-2 text-xs text-muted-foreground">A copy taken when it was reported: the reported message and up to five before it. The rest of the conversation stays private.</p>
                <ol className="space-y-2">
                  {report.context.map((m) => <Snapshot key={m.messageId} m={m} />)}
                  <Snapshot m={report.message} reported />
                </ol>
              </section>
              {report.status === "open" ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => resolve("dismiss")} disabled={Boolean(busy)}>
                    {busy === "dismiss" && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
                    Dismiss
                  </Button>
                  <Button variant="destructive" onClick={() => resolve("remove")} disabled={Boolean(busy)}>
                    {busy === "remove" ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : <Trash2 data-icon="inline-start" />}
                    Remove message
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {STATUS[report.status].label} by {report.resolvedBy?.name || "an administrator"} {report.resolvedAt && DateTime.fromISO(report.resolvedAt).toRelative()}.
                </p>
              )}
            </div>
          </>
        )}
        {confirmDialog}
      </SheetContent>
    </Sheet>
  )
}

/** Reported messages, for administrators. */
export default function MessageReportsPage() {
  const [params, setParams] = useSearchParams()
  // A link from Reports names a status, a reason and days; the status starts the page's own filter (none means every status).
  const drill = useDrill(MESSAGE_DRILL_KEYS)
  const drilled = useMemo(() => (drill.raw ? messageReportsDrill(drill.raw) : null), [drill.raw])
  useDrillNotice(drill.raw, drilled?.ignored || [], true, "message reports")
  const [status, setStatus] = useState(() => (drilled ? drilled.filters.status || "all" : "open"))
  const drillQuery = useMemo(() => (drilled ? { reason: drilled.filters.reason, ...instantsOf(drilled.filters) } : undefined), [drilled])
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [version, setVersion] = useState(0)
  const selectedId = params.get("report")

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    messagesApi
      .listReports(status, drillQuery)
      .then((res) => !cancelled && setData(res.data.data))
      .catch((err) => !cancelled && setError(messagesApi.errorMessage(err, "Couldn’t load reports.")))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [status, version, drillQuery])

  // A report opened from a notification may not be in the current filter.
  useEffect(() => {
    if (selectedId && data && !data.reports.some((r) => r.id === selectedId) && status !== "all") setStatus("all")
  }, [selectedId, data, status])

  const reports = data?.reports || []
  const clearDrill = () => {
    if (drilled) setStatus("open")
    drill.clear()
  }
  const selected = (data?.reports || []).find((r) => r.id === selectedId) || null
  const open = (id) => setParams((p) => { p.set("report", id); return p })
  const close = () => setParams((p) => { p.delete("report"); return p })

  const resolve = async (report, action) => {
    try {
      const res = await messagesApi.resolveReport(report.id, action)
      toast.success(action === "remove" ? "Message removed" : "Report dismissed")
      if (status === "all" && !drillQuery) setData(res.data.data)
      else setVersion((v) => v + 1)
      close()
    } catch (err) {
      toast.error(messagesApi.errorMessage(err, "Couldn’t update the report."))
    }
  }

  return (
    <div className="flex w-full min-w-0 flex-col p-4">
      <PageHeader title="Message reports" description="Messages people reported. You see the reported message and the few before it, never the whole conversation.">
        <Button asChild variant="outline">
          <Link to="/reports?tab=messaging">
            <BarChart3 data-icon="inline-start" />
            Reports
          </Link>
        </Button>
        <Button variant="outline" onClick={() => setVersion((v) => v + 1)} disabled={loading}>
          <RefreshCw className={cn(loading && "animate-spin")} data-icon="inline-start" />
          Refresh
        </Button>
      </PageHeader>

      <DrillChip active={drill.active} onClear={clearDrill} />
      <div className="rounded-xl border bg-card">
        <div className="flex flex-wrap items-end gap-2 border-b p-3">
          <div>
            <label htmlFor="report-status" className="mb-0.5 block text-xs text-muted-foreground">Status</label>
            <select id="report-status" className={cn(fieldClass, "w-48")} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="open">Open</option>
              <option value="dismissed">Dismissed</option>
              <option value="removed">Message removed</option>
              <option value="all">All reports</option>
            </select>
          </div>
          {data && <p className="ml-auto text-sm text-muted-foreground" aria-live="polite">{data.open} open</p>}
        </div>

        {error && <p role="alert" className="p-4 text-sm text-destructive">{error}</p>}

        <div className="overflow-x-auto" aria-busy={loading}>
          <Table>
            <caption className="sr-only">Reported messages, newest first. Select a row to review it.</caption>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Reported</TableHead>
                <TableHead>Message</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>People</TableHead>
                <TableHead className="pr-4">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className={cn(loading && data && "opacity-60 transition-opacity")}>
              {!data &&
                !error &&
                Array.from({ length: 5 }, (_, i) => (
                  <TableRow key={i}>
                    {Array.from({ length: 5 }, (_, j) => (
                      <TableCell key={j} className={j === 0 ? "pl-4" : undefined}>
                        <Skeleton className={cn("h-4", j === 1 ? "w-64" : "w-20")} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              {reports.map((r) => (
                <TableRow key={r.id} className="cursor-pointer" onClick={() => open(r.id)}>
                  <TableCell className="pl-4 whitespace-nowrap">
                    <p>{DateTime.fromISO(r.createdAt).toLocaleString(DateTime.DATETIME_MED)}</p>
                    <p className="text-xs text-muted-foreground">{DateTime.fromISO(r.createdAt).toRelative()}</p>
                  </TableCell>
                  <TableCell className="max-w-md whitespace-normal">
                    <button type="button" className="line-clamp-2 text-left hover:underline focus-visible:underline focus-visible:outline-none" onClick={(e) => { e.stopPropagation(); open(r.id) }}>
                      {r.message.text || r.message.attachments?.map((a) => a.name).join(", ") || "Attachment"}
                    </button>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{REASON[r.reason]}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <p className="font-medium">{r.reported.name}</p>
                    <p className="text-xs text-muted-foreground">reported by {r.reporter.name}</p>
                  </TableCell>
                  <TableCell className="pr-4"><StatusBadge status={r.status} /></TableCell>
                </TableRow>
              ))}
              {data && !reports.length && (
                <TableRow>
                  <TableCell colSpan={5} className="py-12 text-center">
                    <ShieldAlert className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
                    <p className="mt-2 text-sm font-medium">{status === "open" ? "No open reports" : "No reports here"}</p>
                    <p className="text-xs text-muted-foreground">Reports appear here when someone reports a message.</p>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <ReportDetails report={selected} onClose={close} onResolve={resolve} />
    </div>
  )
}
