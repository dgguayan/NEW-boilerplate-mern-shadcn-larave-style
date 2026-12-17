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

export const CONTACT_ROLES = ["decision_maker", "billing", "technical", "day_to_day", "other"]
export const ENTRY_KINDS = ["note", "call", "email", "meeting"]
export const PRIORITIES = ["low", "medium", "high"]
export const FIELD_TYPES = ["text", "number", "date", "select", "url"]

const pad = (n) => String(n).padStart(2, "0")

/** An ISO date as the value of <input type="date"> in local time. */
export function toDateInput(value) {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return ""
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** An ISO date as the value of <input type="datetime-local"> in local time. */
export function toDateTimeInput(value) {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return ""
  return `${toDateInput(value)}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** A date or datetime input value back to ISO (local time), or null when empty. */
export function fromDateInput(value) {
  if (!value) return null
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** "overdue", "today" or "upcoming" for an open task; "none" when it has no due date or is done. */
export function dueState(task, now = new Date()) {
  if (!task.dueAt || task.doneAt) return "none"
  const due = toDateInput(task.dueAt)
  const today = toDateInput(now.toISOString())
  if (due < today) return "overdue"
  return due === today ? "today" : "upcoming"
}

/** Payments received per month for the last `months` months, oldest first. Months with nothing are zero. */
export function revenueByMonth(invoices, now = new Date(), months = 12) {
  const totals = new Map()
  for (const invoice of invoices || []) {
    for (const payment of invoice.payments || []) {
      const when = new Date(payment.paidAt)
      if (Number.isNaN(when.getTime())) continue
      const key = when.toISOString().slice(0, 7)
      totals.set(key, (totals.get(key) || 0) + (Number(payment.amount) || 0))
    }
  }
  const names = new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit", timeZone: "UTC" })
  const rows = []
  for (let back = months - 1; back >= 0; back -= 1) {
    const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))
    const key = at.toISOString().slice(0, 7)
    rows.push({ month: key, label: names.format(at), revenue: Math.round((totals.get(key) || 0) * 100) / 100 })
  }
  return rows
}

/** Adds "@Name " to the end of a note body. */
export function insertMention(body, name) {
  const text = String(body || "")
  const gap = text && !/\s$/.test(text) ? " " : ""
  return `${text}${gap}@${name} `
}

/** The picked people whose @Name is still in the body. */
export function mentionedIds(body, picked) {
  const text = String(body || "")
  return [...new Set(picked.filter((p) => text.includes(`@${p.name}`)).map((p) => String(p.id)))]
}

/** A custom field key from its label: "Contract renewal" → "contract_renewal". */
export function fieldKey(text) {
  const key = String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[0-9]+/, "").replace(/^_+/, "")
  return key.slice(0, 40)
}
