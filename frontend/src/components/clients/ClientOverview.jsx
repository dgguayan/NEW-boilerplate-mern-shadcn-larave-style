import { useMemo } from "react"
import { Link } from "react-router-dom"
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { BarChart3, CalendarClock, Handshake, HeartPulse, ListChecks, Mail, Phone, UserRound, Users, Wallet } from "lucide-react"

import * as clientsApi from "@/api/clients.api"
import { RelativeTime } from "@/components/admin/shared"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { dueState, formatDate, formatMoney, label, revenueByMonth } from "./format.js"
import { ENTRY_ICONS } from "./ClientActivity.jsx"
import { ErrorNotice, HealthBadge, Metric } from "./shared.jsx"
import { useLoad } from "./useLoad.js"

const chartConfig = { revenue: { label: "Payments received", color: "var(--chart-1)" } }

function HealthCard({ health }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><HeartPulse className="size-4" aria-hidden="true" /> Client health</CardTitle>
        <CardDescription>Built from recent contact, payments, projects, open deals, and sentiment.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <HealthBadge health={health} />
        {health?.factors.map((factor) => (
          <div key={factor.key} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span>{factor.label}</span>
              <span className="tabular-nums text-muted-foreground">{factor.points} of {factor.max}</span>
            </div>
            <Progress value={factor.max ? (factor.points / factor.max) * 100 : 0} aria-label={`${factor.label}: ${factor.points} of ${factor.max}`} />
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function RevenueCard({ invoices, currency }) {
  const rows = useMemo(() => revenueByMonth(invoices.value?.items), [invoices.value])
  const total = rows.reduce((sum, row) => sum + row.revenue, 0)
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Wallet className="size-4" aria-hidden="true" /> Revenue by month</CardTitle>
        <CardDescription>Payments received over the last 12 months · {formatMoney(total, currency)}</CardDescription>
      </CardHeader>
      <CardContent>
        {invoices.error && <ErrorNotice message={invoices.error} />}
        {!invoices.value && !invoices.error && <Skeleton className="h-48 w-full" />}
        {invoices.value && total === 0 && <p className="text-sm text-muted-foreground">No payments in the last 12 months.</p>}
        {invoices.value && total > 0 && (
          <ChartContainer config={chartConfig} className="aspect-auto h-52 w-full">
            <BarChart data={rows} margin={{ right: 8, bottom: 4, left: 0 }} accessibilityLayer>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={16} />
              <YAxis width={52} tickLine={false} axisLine={false} tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : v)} />
              <ChartTooltip content={<ChartTooltipContent formatter={(value) => formatMoney(value, currency)} />} />
              <Bar dataKey="revenue" fill="var(--color-revenue)" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}

function Empty({ children }) {
  return <p className="text-sm text-muted-foreground">{children}</p>
}

export function ClientOverview({ client, profile, onOpenTab }) {
  const { metrics, health, seesMoney } = profile
  const [tasks] = useLoad(() => clientsApi.listTasks(client._id, "open").then((r) => r.data.data.items), [client._id])
  const [activity] = useLoad(() => clientsApi.listActivity(client._id, { page: 1 }).then((r) => r.data.data.items), [client._id])
  const [contacts] = useLoad(() => clientsApi.listContacts(client._id).then((r) => r.data.data.items), [client._id])
  const [invoices] = useLoad(() => (seesMoney ? clientsApi.listClientInvoices(client._id).then((r) => r.data.data) : Promise.resolve({ items: [] })), [client._id, seesMoney])
  const primary = contacts.value?.find((c) => c.isPrimary) || contacts.value?.[0]
  const address = [client.address?.line1, client.address?.city, client.address?.region, client.address?.postalCode, client.address?.country].filter(Boolean).join(", ")

  return (
    <div className="grid gap-4 pt-4">
      <div className="flex justify-end">
        <Button asChild variant="outline" size="sm">
          <Link to={seesMoney ? `/reports?tab=revenue&client=${client._id}` : "/reports?tab=clients"}><BarChart3 data-icon="inline-start" /> See in Reports</Link>
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Metric title="Contacts" value={metrics.contacts ?? 0} icon={Users} />
        <Metric title="Open deals" value={metrics.openDeals ?? 0} icon={Handshake} />
        {seesMoney && <Metric title="Lifetime value" value={formatMoney(metrics.lifetimeValue, client.currency)} icon={Wallet} />}
        {seesMoney && <Metric title="Outstanding" value={formatMoney(metrics.outstanding, client.currency)} icon={Wallet} />}
        {!seesMoney && <Metric title="Last contact" value={client.lastContactAt ? formatDate(client.lastContactAt) : "—"} icon={CalendarClock} />}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <HealthCard health={health} />
        {seesMoney ? <RevenueCard invoices={invoices} currency={client.currency} /> : (
          <Card>
            <CardHeader><CardTitle>About</CardTitle></CardHeader>
            <CardContent><DetailList client={client} address={address} /></CardContent>
          </Card>
        )}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><ListChecks className="size-4" aria-hidden="true" /> Next tasks</CardTitle>
            <CardDescription>Open tasks, soonest due first.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {tasks.error && <ErrorNotice message={tasks.error} />}
            {!tasks.value && !tasks.error && <Skeleton className="h-16 w-full" />}
            {tasks.value?.length === 0 && <Empty>No open tasks. Add one from the Tasks tab.</Empty>}
            {tasks.value?.slice(0, 5).map((task) => (
              <div key={task._id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate">{task.title}</span>
                <span className={dueState(task) === "overdue" ? "shrink-0 tabular-nums text-destructive" : "shrink-0 tabular-nums text-muted-foreground"}>
                  {task.dueAt ? formatDate(task.dueAt) : "No due date"}
                </span>
              </div>
            ))}
            {tasks.value?.length > 5 && <button type="button" className="text-sm underline-offset-2 hover:underline" onClick={() => onOpenTab("tasks")}>See all {tasks.value.length} tasks</button>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><UserRound className="size-4" aria-hidden="true" /> Primary contact</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {contacts.error && <ErrorNotice message={contacts.error} />}
            {!contacts.value && !contacts.error && <Skeleton className="h-12 w-full" />}
            {contacts.value && !primary && <Empty>No contacts yet. Add one from the Contacts tab.</Empty>}
            {primary && (
              <>
                <p className="font-medium">{primary.name}{primary.jobTitle && <span className="font-normal text-muted-foreground"> · {primary.jobTitle}</span>}</p>
                {primary.role && <Badge variant="outline">{label(primary.role)}</Badge>}
                {primary.email && <p className="flex items-center gap-2"><Mail className="size-3.5 text-muted-foreground" aria-hidden="true" /><a className="underline-offset-2 hover:underline" href={`mailto:${primary.email}`}>{primary.email}</a></p>}
                {primary.phone && <p className="flex items-center gap-2"><Phone className="size-3.5 text-muted-foreground" aria-hidden="true" /><a className="tabular-nums underline-offset-2 hover:underline" href={`tel:${primary.phone}`}>{primary.phone}</a></p>}
              </>
            )}
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
            <CardDescription>The latest from the timeline.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {activity.error && <ErrorNotice message={activity.error} />}
            {!activity.value && !activity.error && <Skeleton className="h-16 w-full" />}
            {activity.value?.length === 0 && <Empty>Nothing logged yet. Log a call or note from the Activity tab.</Empty>}
            {activity.value?.slice(0, 5).map((entry) => {
              const Icon = ENTRY_ICONS[entry.kind] || ENTRY_ICONS.note
              return (
                <div key={entry._id} className="flex items-start gap-3 text-sm">
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <p className="line-clamp-2 min-w-0 flex-1 wrap-break-word">{entry.body}</p>
                  <span className="shrink-0 text-muted-foreground"><RelativeTime value={entry.occurredAt} /></span>
                </div>
              )
            })}
            {activity.value?.length > 0 && <Link to="?tab=activity" className="inline-block text-sm underline-offset-2 hover:underline">Open the timeline</Link>}
          </CardContent>
        </Card>
        {seesMoney && (
          <Card className="lg:col-span-2">
            <CardHeader><CardTitle>About</CardTitle></CardHeader>
            <CardContent><DetailList client={client} address={address} /></CardContent>
          </Card>
        )}
      </div>
    </div>
  )
}

function DetailList({ client, address }) {
  const rows = [
    ["Legal name", client.legalName],
    ["Industry", client.industry],
    ["Source", client.source && label(client.source)],
    ["Website", client.website && <a key="w" className="underline-offset-2 hover:underline" href={client.website} target="_blank" rel="noreferrer">{client.website}</a>],
    ["Email", client.email],
    ["Phone", client.phone],
    ["Address", address],
    ["Team", client.teamName],
    ["Payment terms", `${client.paymentTermsDays ?? 30} days · ${client.currency}`],
    ["Tax ID", client.taxId],
    ["Last contact", client.lastContactAt && formatDate(client.lastContactAt)],
  ].filter(([, value]) => value)
  return (
    <div className="space-y-3">
      {client.description && <p className="text-sm wrap-break-word">{client.description}</p>}
      {client.tags?.length > 0 && <div className="flex flex-wrap gap-1">{client.tags.map((tag) => <Badge key={tag} variant="secondary">{tag}</Badge>)}</div>}
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {rows.map(([name, value]) => (
          <div key={name} className="min-w-0">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="wrap-break-word tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
