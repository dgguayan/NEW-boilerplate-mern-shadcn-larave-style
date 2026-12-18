import { reportHref } from "../drill.js"
import { Link } from "react-router-dom"

import { formatDate } from "@/components/clients/format.js"
import { formatValue } from "../format.js"

/** A name that opens the record it stands for. With no target (a stored report has none) it is just the name. */
export const RecordLink = ({ to, children }) => (!to ? <>{children}</> : <Link to={reportHref(to)} className="font-medium underline-offset-4 hover:underline">{children}</Link>)

export const clientLink = (client) => (client?.id ? <RecordLink to={`/clients/${client.id}`}>{client.name}</RecordLink> : client?.name || "—")

/** What every tab is laid out in: figures first, then the cards, two to a row from `lg`. */
export const TabLayout = ({ figures, children }) => (
  <div className="grid gap-4 pt-4">
    {figures}
    <div className="grid gap-4 lg:grid-cols-2">{children}</div>
  </div>
)

export const money = (value, currency) => formatValue(value, "money", currency)
export const day = (value) => formatDate(value)
