// Pure helpers for the Clients pages.

export const label = (value) => String(value ?? "").replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase())
export const options = (values) => values.map((value) => ({ value, label: label(value) }))

export const STATUSES = ["lead", "active", "inactive", "churned"]
export const TIERS = ["strategic", "key", "standard"]
export const SOURCES = ["referral", "website", "event", "outbound", "partner", "other"]
export const SENTIMENTS = ["happy", "neutral", "at_risk"]
export const HEALTH_BANDS = { healthy: "Healthy", attention: "Needs attention", at_risk: "At risk" }

/** "$1,234.50" in the client's currency; "—" when there is no amount (for example, hidden from the user role). */
export function formatMoney(amount, currency = "USD") {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return "—"
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(amount))
  } catch {
    return `${currency} ${Number(amount).toFixed(2)}`
  }
}

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" })
export const formatDate = (value) => (value && !Number.isNaN(new Date(value).getTime()) ? dateFormat.format(new Date(value)) : "—")

/** The search string a saved view stores: the current one without the page number. */
export function viewQuery(search) {
  const params = new URLSearchParams(search)
  params.delete("page")
  return params.toString()
}

/** The address that applies a saved view. */
export const viewPath = (query) => (query ? `/clients?${query}` : "/clients")

/** Whether the viewer may edit, trash or restore a client (the server decides again). */
export const canEditClient = (user, client) =>
  ["admin", "superadmin"].includes(user?.role) || (Boolean(client.ownerId) && String(client.ownerId) === String(user?.id))

export const seesMoney = (user) => Boolean(user) && user.role !== "user"

/** Clients shown for one views-row key. */
export function filterByView(clients, show) {
  if (show === "starred") return clients.filter((c) => c.starred)
  if (show === "pinned") return clients.filter((c) => c.pinned)
  if (show === "leads") return clients.filter((c) => c.status === "lead")
  if (show === "at-risk") return clients.filter((c) => c.sentiment === "at_risk" || c.health?.band === "at_risk")
  return clients
}

/** Tags typed as "a, b, a" → ["a", "b"]. */
export const parseTags = (text) => [...new Set(String(text || "").split(",").map((t) => t.trim()).filter(Boolean))]
