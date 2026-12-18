import { DateTime } from "luxon"

import { DEAL_STAGES, isOverdue, SOURCES, STATUSES, TIERS } from "../clients/format.js"

// What a report link puts in the address of another page, read into filters that page can apply.
// Each parser returns `{ filters, ignored }`: a value the page can't use (a mistyped status, a person
// who has been deleted, a client with no invoices) is left out and named in `ignored`, so the page
// shows everything it can plus one notice instead of an empty table.

export const DRILL_NOTICE = "Some report filters couldn’t be applied here."

const DAY_MS = 86_400_000
const HEX = /^[0-9a-f]{24}$/i
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** The named params that are present and not empty, or null when there are none. */
export function pickDrill(params, keys) {
  const found = {}
  for (const key of keys) {
    const value = (params.get(key) || "").trim()
    if (value) found[key] = value
  }
  return Object.keys(found).length ? found : null
}

// A rule returns the cleaned value, or undefined when the value can't be used.
const oneOf = (list, aliases = {}) => (value) => {
  const text = aliases[value] ?? value
  return list.includes(text) ? text : undefined
}
const day = (value) => (ISO_DAY.test(value) && DateTime.fromISO(value).isValid ? value : undefined)
// A reference to a record: a real id, and (when the page knows who exists) one of them.
const ref = (known) => (value) => (HEX.test(value) && (!known || known.has(value)) ? value : undefined)
const flag = (value) => (["1", "true"].includes(value) ? true : undefined)

function build(raw, rules) {
  const filters = {}
  const ignored = []
  for (const [key, value] of Object.entries(raw || {})) {
    const clean = rules[key]?.(value)
    if (clean === undefined) ignored.push(key)
    else filters[key] = clean
  }
  return { filters, ignored }
}

const dayOf = (value) => (value ? new Date(value).toISOString().slice(0, 10) : null)
const inDays = (value, from, to) => {
  if (!from && !to) return true
  const at = dayOf(value)
  return Boolean(at) && (!from || at >= from) && (!to || at <= to)
}
const same = (a, b) => String(a ?? "") === String(b ?? "")

/* ── Clients directory ─────────────────────────────────── */

export const CLIENT_DRILL_KEYS = ["status", "tier", "source", "owner", "team", "tag", "health", "noContactDays"]

/** `known`: `ownerIds`, `teamIds` and `tags` are sets of what exists (null skips the check). */
export function clientsDrill(raw, known = {}) {
  const tags = known.tags && new Set([...known.tags].map((t) => t.toLowerCase()))
  return build(raw, {
    status: oneOf(STATUSES),
    tier: oneOf(TIERS),
    source: oneOf(SOURCES),
    owner: ref(known.ownerIds),
    team: ref(known.teamIds),
    tag: (value) => (!tags || tags.has(value.toLowerCase()) ? value : undefined),
    // The report names the worst band "risk" in some places; the Clients page calls it at_risk.
    health: oneOf(["healthy", "attention", "at_risk"], { risk: "at_risk" }),
    noContactDays: (value) => (/^\d{1,4}$/.test(value) && Number(value) > 0 ? Number(value) : undefined),
  })
}

export function matchClient(filters, client, now = new Date()) {
  const { status, tier, source, owner, team, tag, health, noContactDays } = filters
  if (status && client.status !== status) return false
  if (tier && client.tier !== tier) return false
  if (source && client.source !== source) return false
  if (owner && !same(client.ownerId, owner)) return false
  if (team && !same(client.teamId, team)) return false
  if (tag && !(client.tags || []).some((t) => t.toLowerCase() === tag.toLowerCase())) return false
  // The reports leave churned clients out of health and silence, so the list does too.
  if ((health || noContactDays) && client.status === "churned") return false
  if (health && client.health?.band !== health) return false
  if (noContactDays) {
    const last = client.lastContactAt ? new Date(client.lastContactAt).getTime() : null
    if (last !== null && Math.floor((now.getTime() - last) / DAY_MS) < noContactDays) return false
  }
  return true
}

/* ── Invoices ──────────────────────────────────────────── */

export const INVOICE_DRILL_KEYS = ["status", "client", "currency", "ageing", "issuedFrom", "issuedTo"]
export const AGEING = ["current", "1-30", "31-60", "61-90", "90+"]
// draft, sent, paid and void are an invoice's own status; the rest are what the table shows or what a report counts together.
const INVOICE_STATUS_DRILLS = ["draft", "sent", "paid", "void", "partly_paid", "overdue", "unpaid"]

/** The ageing bucket of an unpaid invoice: "current" until it is overdue (due + 24h <= now), then the days past due. */
export function ageingBucket(dueDate, now = new Date()) {
  if (!isOverdue(dueDate, now)) return "current"
  const days = Math.floor((now.getTime() - (new Date(dueDate).getTime() + DAY_MS)) / DAY_MS)
  if (days < 30) return "1-30"
  if (days < 60) return "31-60"
  if (days < 90) return "61-90"
  return "90+"
}

/** `known`: `clientIds` and `currencies` are sets of what the invoices use. */
export function invoicesDrill(raw, known = {}) {
  return build(raw, {
    status: oneOf(INVOICE_STATUS_DRILLS),
    client: ref(known.clientIds),
    currency: (value) => {
      const code = value.toUpperCase()
      return /^[A-Z]{3}$/.test(code) && (!known.currencies || known.currencies.has(code)) ? code : undefined
    },
    ageing: oneOf(AGEING),
    issuedFrom: day,
    issuedTo: day,
  })
}

export function matchInvoice(filters, invoice, now = new Date()) {
  const { status, client, currency, ageing, issuedFrom, issuedTo } = filters
  const totals = invoice.totals || {}
  const owed = invoice.status === "sent" && totals.balance > 0
  if (status === "overdue" && totals.state !== "overdue") return false
  if (status === "partly_paid" && totals.state !== "partly_paid") return false
  if (status === "unpaid" && !owed) return false
  if (["draft", "sent", "paid", "void"].includes(status) && invoice.status !== status) return false
  if (client && !same(invoice.clientId, client)) return false
  if (currency && (invoice.currency || "USD") !== currency) return false
  if (ageing && !(owed && ageingBucket(invoice.dueDate, now) === ageing)) return false
  return inDays(invoice.issueDate, issuedFrom, issuedTo)
}

/* ── Pipeline ──────────────────────────────────────────── */

export const DEAL_DRILL_KEYS = ["stage", "owner", "client", "outcome", "closedFrom", "closedTo"]

/** `known`: `ownerIds` (people who can own a deal) and `clientIds` (clients with deals). */
export function dealsDrill(raw, known = {}) {
  return build(raw, {
    stage: oneOf(DEAL_STAGES),
    owner: ref(known.ownerIds),
    client: ref(known.clientIds),
    outcome: oneOf(["won", "lost"]),
    closedFrom: day,
    closedTo: day,
  })
}

export function matchDeal(filters, deal) {
  const { stage, owner, client, outcome, closedFrom, closedTo } = filters
  if (stage && deal.stage !== stage) return false
  if (outcome && deal.stage !== outcome) return false
  if (owner && !same(deal.ownerId, owner)) return false
  if (client && !same(deal.clientId, client)) return false
  return inDays(deal.closedAt, closedFrom, closedTo)
}

/* ── Projects ──────────────────────────────────────────── */

export const PROJECT_DRILL_KEYS = ["status", "category", "priority", "client", "overdue", "dueFrom", "dueTo"]

/** `known.clientIds`: ids of the clients the projects belong to. */
export function projectsDrill(raw, known = {}) {
  return build(raw, {
    status: oneOf(["active", "inactive", "archived"]),
    category: oneOf(["development", "design", "marketing", "infrastructure", "research"]),
    priority: oneOf(["low", "medium", "high", "critical"]),
    client: ref(known.clientIds),
    overdue: flag,
    dueFrom: day,
    dueTo: day,
  })
}

export function matchProject(filters, project, now = new Date()) {
  const { status, category, priority, client, overdue, dueFrom, dueTo } = filters
  if (status && project.status !== status) return false
  if (category && project.category !== category) return false
  if (priority && project.priority !== priority) return false
  if (client && !same(project.clientId, client)) return false
  // Open with a deadline in the past, as the reports count it.
  if (overdue && !(!project.completedAt && project.dueDate && new Date(project.dueDate) < now)) return false
  return inDays(project.dueDate, dueFrom, dueTo)
}

/* ── Team work ─────────────────────────────────────────── */

export const TASK_DRILL_KEYS = ["status", "assignee", "overdue"]

/** The assignee is checked by the server (it answers `assigneeUnknown`). */
export function tasksDrill(raw) {
  return build(raw, {
    status: oneOf(["todo", "in_progress", "blocked", "completed"]),
    assignee: ref(null),
    overdue: flag,
  })
}

/* ── Documents ─────────────────────────────────────────── */

export const DOCUMENT_DRILL_KEYS = ["type"]
const FILE_TYPES = {
  document: ["docx", "doc", "txt", "md", "rtf"],
  spreadsheet: ["xlsx", "xls", "csv"],
  presentation: ["pptx", "ppt"],
  image: ["png", "jpg", "jpeg", "gif", "webp", "svg"],
  pdf: ["pdf"],
  archive: ["zip", "rar", "7z", "tar", "gz"],
}

/** The group the Reports page counts a file in, from its extension. */
export function typeOfFile(ext) {
  const lower = String(ext || "").toLowerCase()
  return Object.keys(FILE_TYPES).find((type) => FILE_TYPES[type].includes(lower)) || "other"
}

export const documentsDrill = (raw) => build(raw, { type: oneOf([...Object.keys(FILE_TYPES), "other"]) })

/* ── Audit trail and message reports ───────────────────── */

export const AUDIT_DRILL_KEYS = ["category", "status", "user", "from", "to"]

/** `known.actorIds`: the people who appear in the log. `category` is checked against `categories`. */
export function auditDrill(raw, known = {}) {
  const { filters, ignored } = build(raw, {
    category: (value) => (!known.categories || known.categories.includes(value) ? value : undefined),
    status: oneOf(["success", "failure"]),
    user: ref(known.actorIds),
    from: day,
    to: day,
  })
  // The page's own name for the person filter.
  const { user, ...rest } = filters
  return { filters: user ? { ...rest, actorId: user } : rest, ignored }
}

export const MESSAGE_DRILL_KEYS = ["status", "reason"]
export const messageReportsDrill = (raw) => build(raw, {
  status: oneOf(["open", "dismissed", "removed"]),
  reason: oneOf(["harassment", "spam", "inappropriate", "other"]),
})

/* ── Calendar insights ─────────────────────────────────── */

// The insights page's own presets; "last30" and "last90" mean the same there as in Reports.
const OWN_RANGES = ["last30", "last90", "next30", "next90", "year"]
const SPANS = {
  today: (now) => [now.startOf("day"), now.startOf("day").plus({ days: 1 })],
  last7: (now) => [now.startOf("day").plus({ days: 1 }).minus({ days: 7 }), now.startOf("day").plus({ days: 1 })],
  thisMonth: (now) => [now.startOf("month"), now.startOf("month").plus({ months: 1 })],
  lastMonth: (now) => [now.startOf("month").minus({ months: 1 }), now.startOf("month")],
  thisQuarter: (now) => [now.startOf("quarter"), now.startOf("quarter").plus({ quarters: 1 })],
  lastQuarter: (now) => [now.startOf("quarter").minus({ quarters: 1 }), now.startOf("quarter")],
  thisYear: (now) => [now.startOf("year"), now.startOf("year").plus({ years: 1 })],
  lastYear: (now) => [now.startOf("year").minus({ years: 1 }), now.startOf("year")],
  ytd: (now) => [now.startOf("year"), now.startOf("day").plus({ days: 1 })],
}
const SPAN_LABELS = {
  today: "Today", last7: "Last 7 days", thisMonth: "This month", lastMonth: "Last month", thisQuarter: "This quarter",
  lastQuarter: "Last quarter", thisYear: "This year", lastYear: "Last year", ytd: "Year to date",
}

/**
 * The range a report link names for the insights page: `{ own }` for a preset the page has, `{ value, label, start, end }`
 * (zoned DateTimes, end exclusive) for another Reports preset or a custom range, or null to keep the page's default.
 */
export function insightsRange(params, now = new Date(), zone = "UTC") {
  const range = (params.get("range") || "").trim()
  if (OWN_RANGES.includes(range)) return { own: range }
  const here = DateTime.fromJSDate(now, { zone })
  if (SPANS[range]) {
    const [start, end] = SPANS[range](here)
    return { value: range, label: SPAN_LABELS[range], start, end }
  }
  if (range === "custom") {
    const from = day((params.get("from") || "").trim())
    const to = day((params.get("to") || "").trim())
    if (!from || !to) return null
    const start = DateTime.fromISO(from, { zone }).startOf("day")
    const end = DateTime.fromISO(to, { zone }).startOf("day").plus({ days: 1 })
    if (!(start < end)) return null
    const format = (d) => d.toFormat("LLL d, yyyy")
    return { value: "custom", label: `${format(start)} – ${format(end.minus({ days: 1 }))}`, start, end }
  }
  return null
}
