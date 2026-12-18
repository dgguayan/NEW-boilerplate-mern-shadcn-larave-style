import { Link } from "react-router-dom"
import { CalendarDays, MapPin } from "lucide-react"

import * as clientsApi from "@/api/clients.api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { formatDate, label } from "./format.js"
import { ErrorNotice } from "./shared.jsx"
import { useLoad } from "./useLoad.js"

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" })

function when(event) {
  if (event.allDay) return `${formatDate(event.start)} · All day`
  return `${formatDate(event.start)} · ${timeFormat.format(new Date(event.start))}`
}

function EventList({ title, events, empty }) {
  return (
    <section aria-label={title} className="grid gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {events.length === 0 && <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{empty}</p>}
      <ul className="grid gap-2">
        {events.map((event) => (
          <li key={event._id}>
            <Card className="py-3">
              <CardContent className="flex flex-wrap items-center gap-3 px-4">
                <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <Link to={`/calendar?event=${event._id}`} className="wrap-break-word font-medium underline-offset-4 hover:underline">{event.title}</Link>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="tabular-nums">{when(event)}</span>
                    {event.location?.name && <span className="flex items-center gap-1"><MapPin className="size-3" aria-hidden="true" />{event.location.name}</span>}
                  </p>
                </div>
                {event.status && event.status !== "published" && <Badge variant="outline">{label(event.status)}</Badge>}
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The Events tab of a client profile: calendar events linked to this client. */
export function ClientEvents({ client, canEdit }) {
  const [state] = useLoad(() => clientsApi.listClientEvents(client._id).then((r) => r.data.data), [client._id])
  return (
    <div className="grid gap-4 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Meetings and events linked to this client. Pick the client when you create an event on the calendar.</p>
        {canEdit && <Button asChild variant="outline" className="ml-auto"><Link to="/calendar"><CalendarDays data-icon="inline-start" /> Open calendar</Link></Button>}
      </div>
      {state.error && <ErrorNotice message={state.error} />}
      {!state.value && !state.error && <Skeleton className="h-24 w-full" />}
      {state.value && (
        <>
          <EventList title="Upcoming" events={state.value.upcoming} empty="No upcoming events." />
          <EventList title="Past 90 days" events={state.value.recent} empty="No events in the past 90 days." />
        </>
      )}
    </div>
  )
}
