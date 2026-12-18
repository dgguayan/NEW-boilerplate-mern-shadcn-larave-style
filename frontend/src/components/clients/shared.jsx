import { useId } from "react"
import { Crown, Gem, HeartPulse, Medal } from "lucide-react"

import { initials } from "@/components/admin/shared"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { cn } from "@/lib/utils"
import { HEALTH_BANDS, label } from "./format.js"

// Copied from the Teams pattern (components/teams/shared.jsx), not imported: those helpers are Teams-specific.
export function ClientAvatar({ client, className }) {
  return (
    <Avatar className={cn("size-10 rounded-lg", className)}>
      {client.logoUrl && <AvatarImage src={client.logoUrl} alt="" referrerPolicy="no-referrer" />}
      <AvatarFallback className="rounded-lg font-semibold" style={{ backgroundColor: `${client.color || "#6366f1"}22` }}>
        {initials(client.name)}
      </AvatarFallback>
    </Avatar>
  )
}

const statusTone = {
  active: "border-transparent bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  lead: "border-transparent bg-sky-500/10 text-sky-700 dark:text-sky-400",
  inactive: "border-transparent bg-muted text-muted-foreground",
  churned: "border-transparent bg-amber-500/10 text-amber-700 dark:text-amber-400",
}

export function StatusBadge({ value, trashed }) {
  if (trashed) return <Badge variant="destructive">Trashed</Badge>
  return <Badge variant="outline" className={statusTone[value]}>{label(value)}</Badge>
}

const tierIcon = { strategic: Crown, key: Gem, standard: Medal }
export function TierBadge({ value }) {
  const Icon = tierIcon[value] || Medal
  return (
    <Badge variant="outline" className="gap-1">
      <Icon className="size-3" aria-hidden="true" />
      {label(value)}
    </Badge>
  )
}

const healthTone = {
  healthy: "border-transparent bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  attention: "border-transparent bg-amber-500/10 text-amber-700 dark:text-amber-400",
  at_risk: "border-transparent bg-destructive/10 text-destructive",
}

/** Score and band as text, never colour alone. */
export function HealthBadge({ health }) {
  if (!health) return <span className="text-muted-foreground">—</span>
  return (
    <Badge variant="outline" className={cn("gap-1 tabular-nums", healthTone[health.band])}>
      <HeartPulse className="size-3" aria-hidden="true" />
      {health.score} · {HEALTH_BANDS[health.band] || label(health.band)}
    </Badge>
  )
}

const stageTone = {
  lead: "border-transparent bg-sky-500/10 text-sky-700 dark:text-sky-400",
  qualified: "border-transparent bg-indigo-500/10 text-indigo-700 dark:text-indigo-400",
  proposal: "border-transparent bg-violet-500/10 text-violet-700 dark:text-violet-400",
  negotiation: "border-transparent bg-amber-500/10 text-amber-700 dark:text-amber-400",
  won: "border-transparent bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  lost: "border-transparent bg-muted text-muted-foreground",
}
export const StageBadge = ({ value }) => <Badge variant="outline" className={stageTone[value]}>{label(value)}</Badge>

const invoiceTone = {
  draft: "border-transparent bg-muted text-muted-foreground",
  sent: "border-transparent bg-sky-500/10 text-sky-700 dark:text-sky-400",
  partly_paid: "border-transparent bg-amber-500/10 text-amber-700 dark:text-amber-400",
  paid: "border-transparent bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  overdue: "border-transparent bg-destructive/10 text-destructive",
  void: "border-transparent bg-muted text-muted-foreground line-through",
}
export const InvoiceBadge = ({ value }) => <Badge variant="outline" className={invoiceTone[value]}>{label(value)}</Badge>

/** Count card, the Teams directory style. */
export function Metric({ title, value, icon: Icon, note }) {
  return (
    <Card className="@container/card py-3">
      <CardHeader className="px-3">
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{value}</CardTitle>
        <CardAction>
          <Badge variant="outline" className="px-1.5 text-muted-foreground"><Icon aria-hidden="true" /></Badge>
        </CardAction>
        {note && <p className="text-xs text-muted-foreground tabular-nums">{note}</p>}
      </CardHeader>
    </Card>
  )
}

export function ErrorNotice({ message }) {
  return (
    <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
      {message}
    </p>
  )
}

export function Field({ label: title, hint, children, className }) {
  const id = useId()
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <label htmlFor={id} className="block text-sm font-medium">{title}</label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}
