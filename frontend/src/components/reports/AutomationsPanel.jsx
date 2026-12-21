import { useCallback, useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { Bell, Copy, MoreHorizontal, Pause, Pencil, Play, Plus, Send, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { deleteAlert, deleteSchedule, errorMessage, listAlerts, listSchedules, listShareLinks, listSnapshots, revokeShareLink, runScheduleNow, updateAlert, updateSchedule, wasCancelled } from "@/api/reports.api"
import { ErrorNotice } from "@/components/clients/shared.jsx"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useAuth } from "@/hooks/useAuth"
import { alertState, AUTOMATIONS_CHANGED, canAutomate, canShareLinks, conditionText, formatInZone, lastRunText, linkStatus, UNKNOWN_OUTCOME, unknownOutcome, nextRunText, runNowOutcome, scheduleState, scheduleText } from "./automation.js"
import { AlertDialog } from "./AlertDialog.jsx"
import { entryOf, measureOptions } from "./builder.js"
import { formatValue } from "./format.js"
import { useReportScope } from "./params.js"
import { ScheduleDialog } from "./ScheduleDialog.jsx"
import { linkAddress } from "./ShareDialog.jsx"
import { usePeople } from "./usePeople.js"

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"

/** One list from the API: `{ items, error }`, with `reload`. A failure keeps what was shown and says so. */
function useList(load, message) {
  const [state, setState] = useState({})
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    load({ signal: controller.signal })
      .then((items) => setState({ items }))
      .catch((err) => { if (!wasCancelled(err)) setState((old) => ({ items: old.items, error: errorMessage(err, message) })) })
    return () => controller.abort()
  }, [version]) // eslint-disable-line react-hooks/exhaustive-deps
  return [state, useCallback(() => setVersion((v) => v + 1), [])]
}

function Section({ title, description, action, state, reload, empty, children }) {
  return (
    <section aria-label={title} className="grid gap-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
      {state.error && (
        <div className="grid gap-2">
          <ErrorNotice message={state.error} />
          <div><Button size="sm" variant="outline" onClick={reload}>Retry</Button></div>
        </div>
      )}
      {!state.items && !state.error && <div aria-busy="true" aria-label={`Loading ${title.toLowerCase()}`}><Skeleton className="h-20 w-full" /></div>}
      {state.items?.length === 0 && <p className="rounded-xl border border-dashed py-6 text-center text-sm text-muted-foreground">{empty}</p>}
      {state.items?.length > 0 && <div className="overflow-x-auto rounded-xl border">{children}</div>}
    </section>
  )
}

const Note = ({ children }) => (children ? <span className="mt-0.5 block text-xs text-muted-foreground">{children}</span> : null)
const targetName = (target) => target.name || (target.type === "dashboard" ? "A dashboard you can’t see" : "A report you can’t see")
const targetHref = (target) => (target.type === "dashboard" ? `/reports/dashboards/${target.id}` : `/reports?tab=saved&report=${target.id}`)

function Actions({ label, children }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${label}`}><MoreHorizontal aria-hidden="true" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * Everything that runs or is shared on its own, under the saved reports: schedules, alerts, share links, and the scheduled reports
 * delivered to this person. Each row offers only what its owner may do; the server decides who sees what.
 */
export function AutomationsPanel() {
  const scope = useReportScope()
  const { user } = useAuth()
  const people = usePeople()
  const catalog = scope.catalog
  const [schedules, reloadSchedules] = useList(listSchedules, "Couldn’t load schedules.")
  const [alerts, reloadAlerts] = useList(listAlerts, "Couldn’t load alerts.")
  const [links, reloadLinks] = useList(listShareLinks, "Couldn’t load share links.")
  const [snapshots, reloadSnapshots] = useList(listSnapshots, "Couldn’t load delivered reports.")
  const [dialog, setDialog] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const mayLink = canShareLinks(user?.role)
  useEffect(() => {
    const again = () => { reloadSchedules(); reloadAlerts(); reloadLinks(); reloadSnapshots() }
    window.addEventListener(AUTOMATIONS_CHANGED, again)
    return () => window.removeEventListener(AUTOMATIONS_CHANGED, again)
  }, [reloadSchedules, reloadAlerts, reloadLinks, reloadSnapshots])

  const reloadAll = () => { reloadSchedules(); reloadAlerts(); reloadLinks(); reloadSnapshots() }
  // A failed action may still have changed something (or the lists were stale): the lists are read again, and a lost answer says so.
  const fail = (err, fallback) => { toast.error(unknownOutcome(err) ? UNKNOWN_OUTCOME : errorMessage(err, fallback)); reloadAll() }
  const [running, setRunning] = useState(() => new Set())

  const toggleSchedule = async (item) => {
    try {
      await updateSchedule(item.id, { active: !item.active })
      toast.success(item.active ? "Schedule paused" : "Schedule resumed")
      reloadSchedules()
    } catch (err) { fail(err, "Couldn’t change this schedule.") }
  }
  const runNow = async (item) => {
    if (running.has(item.id)) return
    setRunning((old) => new Set(old).add(item.id))
    const progress = toast.loading(`Sending “${targetName(item.target)}”…`)
    try {
      const outcome = runNowOutcome(await runScheduleNow(item.id))
      toast[outcome.tone === "success" ? "success" : outcome.tone === "warning" ? "warning" : "error"](outcome.text)
      reloadSchedules()
      reloadSnapshots()
    } catch (err) { fail(err, "Couldn’t send this report.") } finally {
      toast.dismiss(progress)
      setRunning((old) => { const next = new Set(old); next.delete(item.id); return next })
    }
  }
  const askDeleteSchedule = (item) => setConfirm({
    title: `Delete the schedule for “${targetName(item.target)}”?`, description: "It stops sending. Reports already sent stay with the people who got them.", action: "Delete schedule", destructive: true,
    onConfirm: async () => { try { await deleteSchedule(item.id); toast.success("Schedule deleted"); reloadSchedules() } catch (err) { fail(err, "Couldn’t delete this schedule.") } },
  })
  const toggleAlert = async (item) => {
    try {
      await updateAlert(item.id, { active: !item.active })
      toast.success(item.active ? "Alert turned off" : "Alert turned on")
      reloadAlerts()
    } catch (err) { fail(err, "Couldn’t change this alert.") }
  }
  const askDeleteAlert = (item) => setConfirm({
    title: `Delete “${item.name}”?`, description: "It stops checking. Notifications already sent stay where they are.", action: "Delete alert", destructive: true,
    onConfirm: async () => { try { await deleteAlert(item.id); toast.success("Alert deleted"); reloadAlerts() } catch (err) { fail(err, "Couldn’t delete this alert.") } },
  })
  const askRevoke = (item) => setConfirm({
    title: `Revoke the link to “${item.title}”?`, description: "Anyone who has it can no longer open it. This can’t be undone: share it again to make a new link.", action: "Revoke link", destructive: true,
    onConfirm: async () => { try { await revokeShareLink(item.id); toast.success("Link revoked"); reloadLinks() } catch (err) { fail(err, "Couldn’t revoke this link.") } },
  })
  const copy = async (item) => {
    try { await navigator.clipboard.writeText(linkAddress(item.url)); toast.success("Link copied") } catch { toast.error("Couldn’t copy the link.") }
  }

  const alertValue = (item) => {
    if (item.unavailable || item.lastValue === null || item.lastValue === undefined) return "—"
    const format = measureOptions(entryOf(catalog, item.config?.dataset)).find((m) => m.key === item.config?.measure)?.format
    return formatValue(item.lastValue, format, item.config?.filters?.currency)
  }

  return (
    <div className="grid gap-6 border-t pt-6" aria-label="Automations">
      <div>
        <h2 className="text-base font-semibold">Automations</h2>
        <p className="text-sm text-muted-foreground">Reports sent on a schedule, alerts, and links you have shared. Times show their time zone.</p>
      </div>

      <Section title="Schedules" description="Open the menu on a saved report or a dashboard and choose Schedule to add one." state={schedules} reload={reloadSchedules} empty="No schedules yet.">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Report</TableHead><TableHead>When</TableHead><TableHead>Next run</TableHead><TableHead>Last run</TableHead><TableHead className="text-right">People</TableHead><TableHead>Status</TableHead><TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(schedules.items || []).map((item) => {
              const state = scheduleState(item)
              return (
                <TableRow key={item.id}>
                  <TableCell className="min-w-48 whitespace-normal">
                    {item.target.name ? <Link to={targetHref(item.target)} className="font-medium underline-offset-4 hover:underline">{item.target.name}</Link> : <span className="text-muted-foreground">{targetName(item.target)}</span>}
                    <Note>{item.target.type === "dashboard" ? "Dashboard" : "Report"}{!item.mine && ` · ${item.ownerName || "a former account"}`}</Note>
                    <Note>{state}</Note>
                  </TableCell>
                  <TableCell className="min-w-44 whitespace-normal">{scheduleText(item)}</TableCell>
                  <TableCell className="whitespace-nowrap">{nextRunText(item)}</TableCell>
                  <TableCell className="whitespace-nowrap">{lastRunText(item)}</TableCell>
                  <TableCell className="text-right tabular-nums">{item.recipients.length}</TableCell>
                  <TableCell>
                    <Button variant="outline" size="sm" onClick={() => toggleSchedule(item)} aria-label={`${item.active ? "Pause" : "Resume"} the schedule for ${targetName(item.target)}`}>
                      {item.active ? <Pause data-icon="inline-start" /> : <Play data-icon="inline-start" />}{item.active ? "Active" : "Paused"}
                    </Button>
                  </TableCell>
                  <TableCell>
                    <Actions label={`the schedule for ${targetName(item.target)}`}>
                      <DropdownMenuItem onSelect={() => setDialog({ kind: "schedule", schedule: item })}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>
                      <DropdownMenuItem disabled={running.has(item.id)} onSelect={() => runNow(item)}><Send aria-hidden="true" /> {running.has(item.id) ? "Sending…" : "Run now"}</DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => askDeleteSchedule(item)}><Trash2 aria-hidden="true" /> Delete</DropdownMenuItem>
                    </Actions>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </Section>

      <Section
        title="Alerts" description="An alert checks one number and notifies people when it passes a threshold." state={alerts} reload={reloadAlerts} empty="No alerts yet. Choose New alert to watch a number."
        action={canAutomate(user?.role) && catalog && <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "alert" })}><Plus data-icon="inline-start" /> New alert</Button>}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Alert</TableHead><TableHead>Condition</TableHead><TableHead className="text-right">Last value</TableHead><TableHead>Last triggered</TableHead><TableHead>Next check</TableHead><TableHead>Status</TableHead><TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(alerts.items || []).map((item) => (
              <TableRow key={item.id}>
                <TableCell className="min-w-44 whitespace-normal">
                  <span className="font-medium">{item.name}</span>
                  <Note>{!item.mine && `${item.ownerName || "A former account"}`}</Note>
                  <Note>{alertState(item) !== "Off" && alertState(item)}</Note>
                </TableCell>
                <TableCell className="whitespace-nowrap">{catalog ? conditionText(item, catalog) : "—"}</TableCell>
                <TableCell className="text-right tabular-nums">{alertValue(item)}</TableCell>
                <TableCell className="whitespace-nowrap">{item.lastTriggeredAt ? formatInZone(item.lastTriggeredAt, item.timeZone) : "Never"}</TableCell>
                <TableCell className="whitespace-nowrap">{item.active ? formatInZone(item.nextRunAt, item.timeZone) : "Off"}</TableCell>
                <TableCell>
                  <Button variant="outline" size="sm" onClick={() => toggleAlert(item)} aria-label={`${item.active ? "Turn off" : "Turn on"} ${item.name}`}>
                    {item.active ? <Bell data-icon="inline-start" /> : <Play data-icon="inline-start" />}{item.active ? "On" : "Off"}
                  </Button>
                </TableCell>
                <TableCell>
                  <Actions label={item.name}>
                    <DropdownMenuItem onSelect={() => setDialog({ kind: "alert", alert: item })}><Pencil aria-hidden="true" /> Edit</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => askDeleteAlert(item)}><Trash2 aria-hidden="true" /> Delete</DropdownMenuItem>
                  </Actions>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      {mayLink && (
        <Section title="Share links" description="Read-only snapshots that anyone with the link can open until they expire." state={links} reload={reloadLinks} empty="You haven’t shared a report. Open the menu on a saved report or a dashboard and choose Share link.">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Shared</TableHead><TableHead>Expires</TableHead><TableHead className="text-right">Views</TableHead><TableHead className="w-48"><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(links.items || []).map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="min-w-48 whitespace-normal">
                    <span className="font-medium">{item.title}</span>
                    <Note>{item.kind === "dashboard" ? "Dashboard" : "Report"}{!item.mine && ` · ${item.creatorName || "a former account"}`}</Note>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {linkStatus(item, ZONE)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{item.views}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      {item.url && item.status === "active" && <Button variant="outline" size="sm" onClick={() => copy(item)} aria-label={`Copy the link to ${item.title}`}><Copy data-icon="inline-start" /> Copy</Button>}
                      {(item.status === "active" || item.status === "unavailable") && <Button variant="outline" size="sm" onClick={() => askRevoke(item)} aria-label={`Revoke the link to ${item.title}`}>Revoke</Button>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      )}

      <Section title="Delivered to you" description="Scheduled reports sent to you in the last 90 days, as they were when sent." state={snapshots} reload={reloadSnapshots} empty="No scheduled report has been sent to you yet.">
        <Table>
          <TableHeader><TableRow><TableHead>Report</TableHead><TableHead>Sent</TableHead><TableHead>Range</TableHead></TableRow></TableHeader>
          <TableBody>
            {(snapshots.items || []).map((item) => (
              <TableRow key={item.id}>
                <TableCell className="min-w-48 whitespace-normal"><Link to={`/reports/snapshots/${item.id}`} className="font-medium underline-offset-4 hover:underline">{item.title}</Link></TableCell>
                <TableCell className="whitespace-nowrap">{formatInZone(item.createdAt, ZONE)}</TableCell>
                <TableCell>{item.range?.label || "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      {dialog?.kind === "schedule" && <ScheduleDialog schedule={dialog.schedule} zone={ZONE} onClose={() => setDialog(null)} onChanged={() => { reloadSchedules(); reloadSnapshots() }} />}
      {dialog?.kind === "alert" && catalog && <AlertDialog alert={dialog.alert} catalog={catalog} people={people} zone={ZONE} onClose={() => setDialog(null)} onSaved={reloadAlerts} />}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
