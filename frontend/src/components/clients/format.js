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

/**
 * The search string a saved view stores: the current one without the page number, the Reports marker, and
 * the filters from a Reports link that the table has no column for (they would do nothing once reopened).
 */
export function viewQuery(search) {
  const params = new URLSearchParams(search)
  for (const key of ["page", "via", "team", "health", "noContactDays"]) params.delete(key)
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
    if (invoice.status === "void") continue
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

// ---- Deals and invoices (display mirrors of backend/services/clients/money.js) ----

export const DEAL_STAGES = ["lead", "qualified", "proposal", "negotiation", "won", "lost"]
export const STAGE_PROBABILITY = { lead: 10, qualified: 25, proposal: 50, negotiation: 75, won: 100, lost: 0 }
export const PAYMENT_METHODS = ["bank_transfer", "card", "cash", "check", "other"]
export const INVOICE_STATES = ["draft", "sent", "partly_paid", "paid", "overdue", "void"]

/** Rounds to cents exactly like the server. */
export const cents = (x) => Math.round((Number(x || 0) + Number.EPSILON) * 100) / 100

const DAY = 86_400_000

/** Overdue only once the due day is over (the due date is the start of that day). Identical to isOverdue in the server's money.js. */
export const isOverdue = (dueDate, now = new Date()) => Boolean(dueDate) && new Date(dueDate).getTime() + DAY <= new Date(now).getTime()

/** Invoice totals, line by line rounded to cents; identical to the server's invoiceTotals. */
export function invoiceTotals(invoice, now = new Date()) {
  let subtotal = 0
  let tax = 0
  for (const item of invoice.items || []) {
    const line = cents((Number(item.quantity) || 0) * (Number(item.unitPrice) || 0))
    subtotal = cents(subtotal + line)
    tax = cents(tax + cents((line * (Number(item.taxRate) || 0)) / 100))
  }
  const discount = cents(invoice.discount)
  const total = cents(subtotal + tax - discount)
  const paid = cents((invoice.payments || []).reduce((n, p) => n + (p.amount || 0), 0))
  const balance = cents(total - paid)
  let state
  if (invoice.status === "void") state = "void"
  else if (invoice.status === "draft") state = "draft"
  else if (invoice.status === "paid" || balance <= 0) state = "paid"
  else if (isOverdue(invoice.dueDate, now)) state = "overdue"
  else if (paid > 0) state = "partly_paid"
  else state = "sent"
  return { subtotal, tax, discount, total, paid, balance, state }
}

/** The currency every deal shares, or the fallback when they differ or there are none. */
export function commonCurrency(deals, fallback = "USD") {
  const set = new Set((deals || []).map((d) => d.currency || fallback))
  return set.size === 1 ? [...set][0] : fallback
}

const sumValues = (list) => cents(list.reduce((n, d) => n + (Number(d.value) || 0), 0))
const weightOf = (deal) => ((Number(deal.value) || 0) * (deal.probability ?? STAGE_PROBABILITY[deal.stage] ?? 0)) / 100

/** A board column with its totals recomputed from its deals. */
export const withTotals = (stage, deals) => ({ stage, deals, total: sumValues(deals), weighted: cents(deals.reduce((n, d) => n + cents(weightOf(d)), 0)) })

/**
 * Moves a deal to `index` of `stage`. Returns { stages, order, renumbered }: the new columns (totals recomputed),
 * the `order` to save for the moved deal, and `renumbered` ([{ _id, order }] for other deals) that must be saved too.
 * The order goes between its new neighbours; when there is no room (orders can’t go below 0, or the neighbours tie)
 * the whole destination column is renumbered in steps of 1000, so the position survives a reload.
 */
export function moveDeal(stages, dealId, stage, index) {
  const from = stages.find((s) => s.deals.some((d) => d._id === dealId))
  const deal = from?.deals.find((d) => d._id === dealId)
  if (!deal || !stages.some((s) => s.stage === stage)) return { stages, order: deal?.order ?? 0, renumbered: [] }
  const target = stages.find((s) => s.stage === stage)
  const rest = target.deals.filter((d) => d._id !== dealId)
  const at = Math.max(0, Math.min(index, rest.length))
  const before = rest[at - 1]?.order
  const after = rest[at]?.order
  let order
  if (before !== undefined && after !== undefined) order = (before + after) / 2
  else if (before !== undefined) order = before + 1
  else if (after !== undefined) order = after / 2
  else order = 0
  const noRoom = after !== undefined && (before === undefined ? !(order < after) : !(order > before && order < after))
  const renumbered = []
  let list = rest
  if (noRoom) {
    order = at * 1000
    list = rest.map((d, i) => {
      const next = (i < at ? i : i + 1) * 1000
      if (d.order !== next) renumbered.push({ _id: d._id, order: next })
      return { ...d, order: next }
    })
  }
  const moved = { ...deal, stage, order, probability: stage === deal.stage ? deal.probability : STAGE_PROBABILITY[stage] }
  const next = stages.map((s) => {
    if (s.stage === stage) return withTotals(s.stage, [...list.slice(0, at), moved, ...list.slice(at)])
    if (s.stage === from.stage) return withTotals(s.stage, s.deals.filter((d) => d._id !== dealId))
    return s
  })
  return { stages: next, order, renumbered }
}

/** Deals won and lost in the quarter of `now`, with counts and values. */
export function quarterSummary(stages, now = new Date()) {
  const quarter = Math.floor(now.getMonth() / 3)
  const inQuarter = (deal) => {
    const at = new Date(deal.closedAt)
    return !Number.isNaN(at.getTime()) && at.getFullYear() === now.getFullYear() && Math.floor(at.getMonth() / 3) === quarter
  }
  const pick = (name) => {
    const deals = (stages.find((s) => s.stage === name)?.deals || []).filter(inQuarter)
    return { count: deals.length, total: sumValues(deals) }
  }
  return { won: pick("won"), lost: pick("lost") }
}

/** Open pipeline value and its probability-weighted forecast (won and lost excluded). */
export function openForecast(stages) {
  const open = stages.filter((s) => s.stage !== "won" && s.stage !== "lost")
  return { total: cents(open.reduce((n, s) => n + s.total, 0)), weighted: cents(open.reduce((n, s) => n + s.weighted, 0)) }
}

/** The due date a new invoice gets: the issue date plus the client’s payment terms, as a date input value. */
export function defaultDueDate(issue, termsDays = 30) {
  const date = new Date(`${issue}T00:00:00`)
  if (Number.isNaN(date.getTime())) return ""
  date.setDate(date.getDate() + (Number.isFinite(Number(termsDays)) ? Number(termsDays) : 30))
  return toDateInput(date.toISOString())
}
