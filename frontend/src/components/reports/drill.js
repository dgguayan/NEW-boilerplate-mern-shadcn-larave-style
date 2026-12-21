import { DateTime, IANAZone } from "luxon"

import { DEAL_STAGES, isOverdue, SENTIMENTS, SOURCES, STATUSES, TIERS } from "../clients/format.js"

// What a report link puts in the address of another page, read into filters that page can apply.
// Each parser returns `{ filters, ignored }`: a value the page can't use (a mistyped status, a person
// who has been deleted, a client with no invoices) is left out and named in `ignored`, so the page
// shows everything it can plus one notice instead of an empty table.

export const DRILL_NOTICE = "Some report filters couldn’t be applied here."

// What a report link says its page can't show (`miss` in the address), and what a page found it couldn't use.
const MISS_LABELS = {
  dates: "dates", group: "“Other” group", currency: "currency", owner: "owner", client: "client", team: "team", tag: "tag", status: "status",
  source: "client source", user: "person", folder: "folder", changes: "status changes", linkStatus: "link status", assignee: "assignee",
}
// Some lists need their own sentence.
const MISS_SENTENCES = {
  tasks: "Showing your teams. Tasks from several teams can’t be listed in one place.",
  activity: "The report counts views, downloads and other activity, which isn’t listed here.",
  events: "The report leaves out drafts and cancelled events; this week shows them too.",
}
const missCode = (key) => (/(?:From|To)$|^(?:from|to|expected)$/.test(key) ? "dates" : key.replace(/Id$|Text$/, ""))
const inWords = (list) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`)

/**
 * The toast of a page that can't show exactly what a figure counted, or "" when it can. `raw` is the link's own params
 * (its `miss` list is read here), `ignored` the ones the page couldn't use, `noun` what the page lists.
 */
export function noticeText(raw, ignored = [], noun) {
  const codes = [...new Set([...String(raw?.miss || "").split(",").filter(Boolean), ...ignored.map(missCode)])]
  if (!codes.length) return ""
  const own = codes.filter((code) => MISS_SENTENCES[code]).map((code) => MISS_SENTENCES[code])
  const rest = codes.filter((code) => !MISS_SENTENCES[code])
  if (!rest.length) return own.join(" ")
  if (!noun) return [...own, DRILL_NOTICE].join(" ")
  const applied = Object.keys(raw || {}).some((key) => !["miss", "zone", "files"].includes(key) && !ignored.includes(key))
  const labels = inWords(rest.map((code) => MISS_LABELS[code] || code))
  return [`Showing all ${applied ? "matching " : ""}${noun}. The report’s ${labels} can’t be applied here.`, ...own].join(" ")
}

const DAY_MS = 86_400_000
const HEX = /^[0-9a-f]{24}$/i
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

// Every link a report draws to another page carries `via=reports`. Without it a page reads its own
// address exactly as it always did (a saved view, a bookmarked filter).
export const MARKER = "via"
export const MARKER_VALUE = "reports"
// Once a page has moved the drill onto its own table filters it rewrites the marker to the applied form; from
// then on the table's filters (status, type, owner...) are the user's and are never read as a drill again.
export const APPLIED_VALUE = "reports-applied"
export const isFromReports = (params) => [MARKER_VALUE, APPLIED_VALUE].includes(params.get(MARKER))

const ALONGSIDE = ["zone", "miss"]

/**
 * The drill in an address: `fresh` (just arrived from Reports: every key is read), `applied` (only `ownKeys`, the
 * ones no table column uses, are read), `raw` (those values or null) and `present` (any of `keys` in the address,
 * for the chip).
 */
export function readDrill(params, keys, ownKeys = keys) {
  const fresh = params.get(MARKER) === MARKER_VALUE
  const applied = params.get(MARKER) === APPLIED_VALUE
  // The zone and what a page can't show travel with the filters; neither is one.
  const raw = pickDrill(params, [...(fresh ? keys : ownKeys), ...ALONGSIDE])
  return { fresh, applied, raw: raw && Object.keys(raw).join() !== "zone" ? raw : null, present: Boolean(pickDrill(params, keys)) }
}

/** A drill link with the marker. A link with no filters (an "Other" group, a plain page) is left as it is. */
export const reportHref = (to) => (typeof to === "string" && to.includes("?") ? `${to}&${MARKER}=${MARKER_VALUE}` : to)

/** A copy of the params without the marker and the given drill params (the mapped ones too). */
export function clearDrillParams(params, keys) {
  const next = new URLSearchParams(params)
  next.delete(MARKER)
  for (const key of [...keys, ...ALONGSIDE]) next.delete(key)
  return next
}

/** The named params that are present and not empty, or null when there are none or the link isn't from Reports. */
export function pickDrill(params, keys) {
  if (!isFromReports(params)) return null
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
const yesNo = (value) => (value === "0" ? false : flag(value))
const zoneName = (value) => (IANAZone.isValidZone(value) ? value : undefined)
/** A group with no value: no owner, no date, no tag. */
export const NONE = "~none"
const orNone = (rule) => (value) => (value === NONE ? NONE : rule(value))
const text = (value) => value || undefined
const SENTIMENT = oneOf(SENTIMENTS)
/** `{ <name>From, <name>To }`, each read by `day`. */
const DAYS = (names, rule = (_key, clean) => clean) => Object.fromEntries(names.flatMap((name) => [`${name}From`, `${name}To`]).map((key) => [key, rule(key, day)]))
const dayKeys = (...names) => names.flatMap((name) => [`${name}From`, `${name}To`])

function build(raw, rules) {
  const filters = {}
  const ignored = []
  for (const [key, value] of Object.entries(raw || {})) {
    if (key === "miss") continue // said by the notice
    const clean = key === "zone" ? zoneName(value) : rules[key]?.(value)
    if (clean === undefined) ignored.push(key)
    else filters[key] = clean
  }
  return { filters, ignored }
}

const ownZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
// The day an instant falls on, in the zone the report used (the reader's own unless the link names one).
const dayOf = (value, zone) => (value ? DateTime.fromJSDate(new Date(value), { zone: zone || ownZone() }).toISODate() : null)
const inDays = (value, from, to, zone) => {
  if (!from && !to) return true
  const at = dayOf(value, zone)
  return Boolean(at) && (!from || at >= from) && (!to || at <= to)
}
const same = (a, b) => String(a ?? "") === String(b ?? "")
const sameOrNone = (value, wanted) => (wanted === NONE ? !value : same(value, wanted))

/**
 * Who a page's rows belong to, from `[id, name]` pairs (an id or a name may be missing). `clean` maps an id to its name only
 * where the name stands for that id alone: the table's filter is by name and ignores case, so a shared name would open both.
 */
export function peopleOf(pairs) {
  const ids = new Set()
  const names = new Set()
  const namesOf = new Map()
  const idsOf = new Map()
  const add = (map, key, value) => map.set(key, (map.get(key) || new Set()).add(value))
  for (const [rawId, name] of pairs) {
    const id = rawId ? String(rawId) : ""
    if (id) ids.add(id)
    if (name) names.add(name)
    add(namesOf, id, name || "")
    if (name) add(idsOf, name.toLowerCase(), id)
  }
  const clean = new Map()
  for (const id of ids) {
    const [name, ...more] = namesOf.get(id)
    if (name && !more.length && idsOf.get(name.toLowerCase()).size === 1) clean.set(id, name)
  }
  return { ids, names, clean }
}

/* ── Clients directory ─────────────────────────────────── */

export const CLIENT_ROW_KEYS = ["ownerId", "tagIs", "team", "health", "noContactDays", "sentiment", ...dayKeys("created", "contact")]
export const CLIENT_DRILL_KEYS = ["status", "tier", "source", "owner", "tag", "tags", ...CLIENT_ROW_KEYS]

export function matchClient(filters, client, now = new Date()) {
  const { status, tier, source, owner, team, tag, health, noContactDays, sentiment } = filters
  if (status && client.status !== status) return false
  if (tier && client.tier !== tier) return false
  if (source && client.source !== source) return false
  if (owner && !sameOrNone(client.ownerId, owner)) return false
  if (team && !sameOrNone(client.teamId, team)) return false
  if (tag && !(tag === NONE ? !client.tags?.length : (client.tags || []).includes(tag))) return false
  if (sentiment && client.sentiment !== sentiment) return false
  // The reports leave churned clients out of health and silence, so the list does too.
  if ((health || noContactDays) && client.status === "churned") return false
  if (health && client.health?.band !== health) return false
  if (noContactDays) {
    const last = client.lastContactAt ? new Date(client.lastContactAt).getTime() : null
    if (last !== null && Math.floor((now.getTime() - last) / DAY_MS) < noContactDays) return false
  }
  return inDays(client.createdAt, filters.createdFrom, filters.createdTo, filters.zone)
    && inDays(client.lastContactAt, filters.contactFrom, filters.contactTo, filters.zone)
}

/* ── Invoices ──────────────────────────────────────────── */

export const INVOICE_ROW_KEYS = ["unpaid", "invoiceStatus", "clientId", "currency", "ageing", "method", ...dayKeys("issued", "due", "paid")]
export const INVOICE_DRILL_KEYS = ["status", "client", ...INVOICE_ROW_KEYS]
export const AGEING = ["current", "1-30", "31-60", "61-90", "90+"]
// What the table's own Status column shows. "sent" and "paid" mean something else to a report: what the invoice was set to,
// whatever has been paid since; "issued" is either, and "unpaid" every sent invoice with a balance.
const TABLE_STATES = oneOf(["draft", "void", "partly_paid", "overdue"])
const OWN_STATUSES = { sent: ["sent"], paid: ["paid"], issued: ["sent", "paid"] }
const PAYMENT_METHODS = ["bank_transfer", "card", "cash", "check", "other"]

/** The ageing bucket of an unpaid invoice: "current" until it is overdue (due + 24h <= now), then the days past due. */
export function ageingBucket(dueDate, now = new Date()) {
  if (!isOverdue(dueDate, now)) return "current"
  const days = Math.floor((now.getTime() - (new Date(dueDate).getTime() + DAY_MS)) / DAY_MS)
  if (days < 30) return "1-30"
  if (days < 60) return "31-60"
  if (days < 90) return "61-90"
  return "90+"
}

export function matchInvoice(filters, invoice, now = new Date()) {
  const { unpaid, invoiceStatus, client, currency, ageing, method, issuedFrom, issuedTo, dueFrom, dueTo, paidFrom, paidTo, zone } = filters
  // The page lists a trashed client's invoices too; the reports leave them out.
  if (invoice.clientTrashed) return false
  const owed = invoice.status === "sent" && invoice.totals?.balance > 0
  if (unpaid && !owed) return false
  if (invoiceStatus && !OWN_STATUSES[invoiceStatus].includes(invoice.status)) return false
  if (client && !same(invoice.clientId, client)) return false
  if (currency && (invoice.currency || "USD") !== currency) return false
  if (ageing && !(owed && ageingBucket(invoice.dueDate, now) === ageing)) return false
  // One and the same payment has to be made that way and on those days; a void invoice's payments aren't counted.
  if (method || paidFrom || paidTo) {
    const paid = (p) => (!method || p.method === method) && inDays(p.paidAt, paidFrom, paidTo, zone)
    if (invoice.status === "void" || !(invoice.payments || []).some(paid)) return false
  }
  return inDays(invoice.issueDate, issuedFrom, issuedTo, zone) && inDays(invoice.dueDate, dueFrom, dueTo, zone)
}

// A plan says what a page does with a drill: `patch` rewrites the address (a param with a matching table
// column is set to that column's own value, e.g. an owner id to the owner's name; null removes one), `filters`
// are the ones the table can't express (applied to the rows), `ignored` names what couldn't be used.
function plan(raw, rules) {
  const patch = {}
  const filters = {}
  const ignored = []
  for (const [key, value] of Object.entries(raw || {})) {
    // Said by the notice, once: it leaves the address with the rest of what was applied.
    if (key === "miss") { patch.miss = null; continue }
    const rule = key === "zone" ? filterIf("zone", zoneName) : rules[key]
    const result = rule?.(value)
    if (!result) {
      patch[key] = null
      ignored.push(key)
      continue
    }
    if (result.set) {
      patch[key] = null
      Object.assign(patch, result.set)
    }
    if (result.filter) Object.assign(filters, result.filter)
  }
  return { patch, filters, ignored }
}
const KEEP = {}
const keepIf = (clean) => (value) => (clean(value) === undefined ? undefined : KEEP)
const filterIf = (key, clean) => (value) => {
  const out = clean(value)
  return out === undefined ? undefined : { filter: { [key]: out } }
}
// A person or client named by id becomes their name (the table filters by name); a name stays if it exists. Where the name
// wouldn't pick out exactly that record (two people share it, or there is none) the rows are filtered by id instead.
const byName = (param, { ids, names, clean }) => (value) => {
  if (value === NONE || HEX.test(value)) {
    if (clean?.has(value)) return { set: { [param]: clean.get(value) } }
    return value === NONE || ids?.has(value) ? { set: { [`${param}Id`]: value }, filter: { [param]: value } } : undefined
  }
  return !names || names.has(value) ? KEEP : undefined
}
const byId = (param, { ids }) => filterIf(param, orNone(ref(ids)))
const days = (...names) => DAYS(names, filterIf)

/** What exists among the clients a page has loaded: it decides which of a link's filters can be applied. */
export const clientsKnown = (items) => ({
  // The table's Owner filter lists the owners of the clients it has, so only those can be applied.
  owners: peopleOf(items.map((c) => [c.ownerId, c.ownerName])),
  teamIds: new Set(items.map((c) => c.teamId).filter(Boolean).map(String)),
  tags: new Set(items.flatMap((c) => c.tags || [])),
})

export function clientsPlan(raw, { owners = {}, teamIds, tags } = {}) {
  const all = [...(tags || [])]
  const tagOf = (value) => (all.includes(value) ? value : all.find((t) => t.toLowerCase() === value.toLowerCase()))
  // The table's Tags filter looks for the text anywhere in a client's tags: "vip" would also open "vip-gold".
  const alone = (tag) => all.filter((t) => t.toLowerCase().includes(tag.toLowerCase())).length === 1
  return plan(raw, {
    status: keepIf(oneOf(STATUSES)),
    tier: keepIf(oneOf(TIERS)),
    source: keepIf(oneOf(SOURCES)),
    owner: byName("owner", owners),
    ownerId: byId("owner", owners),
    tag: (value) => {
      const tag = value === NONE ? NONE : tagOf(value)
      if (!tag) return undefined
      return tag !== NONE && alone(tag) ? { set: { tags: tag } } : { set: { tagIs: tag }, filter: { tag } }
    },
    tagIs: filterIf("tag", orNone((value) => (all.includes(value) ? value : undefined))),
    tags: (value) => (tagOf(value) ? KEEP : undefined),
    team: filterIf("team", orNone(ref(teamIds))),
    // The report names the worst band "risk" in some places; the Clients page calls it at_risk.
    health: filterIf("health", oneOf(["healthy", "attention", "at_risk"], { risk: "at_risk" })),
    noContactDays: filterIf("noContactDays", (value) => (/^\d{1,4}$/.test(value) && Number(value) > 0 ? Number(value) : undefined)),
    sentiment: filterIf("sentiment", SENTIMENT),
    ...days("created", "contact"),
  })
}

export const invoicesKnown = (items) => ({
  clients: peopleOf(items.map((i) => [i.clientId, i.clientName])),
  currencies: new Set(items.map((i) => i.currency || "USD")),
})

export function invoicesPlan(raw, { clients = {}, currencies } = {}) {
  const currency = (value) => {
    const code = value.toUpperCase()
    return /^[A-Z]{3}$/.test(code) && (!currencies || currencies.has(code)) ? code : undefined
  }
  return plan(raw, {
    status: (value) => {
      if (value === "unpaid") return { set: { unpaid: "1" }, filter: { unpaid: true } }
      if (OWN_STATUSES[value]) return { set: { invoiceStatus: value }, filter: { invoiceStatus: value } }
      return TABLE_STATES(value) ? KEEP : undefined
    },
    unpaid: filterIf("unpaid", flag),
    invoiceStatus: filterIf("invoiceStatus", oneOf(Object.keys(OWN_STATUSES))),
    client: byName("client", clients),
    clientId: byId("client", clients),
    currency: filterIf("currency", currency),
    ageing: filterIf("ageing", oneOf(AGEING)),
    method: filterIf("method", oneOf(PAYMENT_METHODS)),
    ...days("issued", "due", "paid"),
  })
}

/* ── Pipeline ──────────────────────────────────────────── */

export const DEAL_DRILL_KEYS = ["stage", "owner", "client", "source", "currency", "outcome", "reason", "expected", ...dayKeys("created", "closed", "expected")]
const OUTCOMES = { won: ["won"], lost: ["lost"], closed: ["won", "lost"], open: DEAL_STAGES.filter((stage) => !["won", "lost"].includes(stage)) }

/** `members` can be picked in the page's Owner select; `clients` (or null when they couldn't be loaded) know each client's source. */
export const dealsKnown = (deals, members = [], clients = null) => ({
  ownerIds: new Set([...members.map((m) => String(m.id)), ...deals.map((d) => d.ownerId).filter(Boolean).map(String)]),
  clientIds: new Set(deals.map((d) => String(d.clientId))),
  sources: clients && new Map(clients.map((c) => [String(c._id), c.source])),
})

export function dealsDrill(raw, known = {}) {
  return build(raw, {
    stage: oneOf(DEAL_STAGES),
    owner: orNone(ref(known.ownerIds)),
    client: ref(known.clientIds),
    source: (value) => (known.sources ? oneOf(SOURCES)(value) : undefined),
    currency: (value) => (/^[A-Z]{3}$/.test(value) ? value : undefined),
    outcome: oneOf(Object.keys(OUTCOMES)),
    reason: text,
    expected: oneOf([NONE]),
    ...DAYS(["created", "closed", "expected"]),
  })
}

export function matchDeal(filters, deal, known = {}) {
  const { stage, owner, client, source, currency, outcome, reason, expected, zone } = filters
  if (stage && deal.stage !== stage) return false
  if (outcome && !OUTCOMES[outcome].includes(deal.stage)) return false
  if (owner && !sameOrNone(deal.ownerId, owner)) return false
  if (client && !same(deal.clientId, client)) return false
  if (source && known.sources?.get(String(deal.clientId)) !== source) return false
  if (currency && (deal.currency || "USD") !== currency) return false
  if (reason && (deal.lostReason || "").trim() !== (reason === NONE ? "" : reason)) return false
  if (expected && deal.expectedCloseAt) return false
  return inDays(deal.createdAt, filters.createdFrom, filters.createdTo, zone)
    && inDays(deal.closedAt, filters.closedFrom, filters.closedTo, zone)
    && inDays(deal.expectedCloseAt, filters.expectedFrom, filters.expectedTo, zone)
}

/* ── Projects ──────────────────────────────────────────── */

export const PROJECT_ROW_KEYS = ["clientId", "clientText", "ownerId", "noCategory", "overdue", ...dayKeys("created", "due", "completed")]
export const PROJECT_DRILL_KEYS = ["status", "category", "priority", "client", ...PROJECT_ROW_KEYS]

const ownerOf = (project) => project.createdBy?._id ?? project.createdBy
/** A project is for a client (by id), or names one in plain text. */
export const projectsKnown = (items) => ({
  clients: peopleOf(items.map((p) => [p.clientId, p.client])),
  ownerIds: new Set(items.map(ownerOf).filter(Boolean).map(String)),
})

export function projectsPlan(raw, { clients = {}, ownerIds } = {}) {
  return plan(raw, {
    status: keepIf(oneOf(["active", "inactive", "archived"])),
    category: (value) => (value === NONE ? { set: { noCategory: "1" }, filter: { noCategory: true } } : keepIf(oneOf(["development", "design", "marketing", "infrastructure", "research"]))(value)),
    noCategory: filterIf("noCategory", flag),
    priority: keepIf(oneOf(["low", "medium", "high", "critical"])),
    client: byName("client", clients),
    clientId: byId("client", clients),
    clientText: filterIf("clientText", text),
    ownerId: filterIf("owner", ref(ownerIds)),
    overdue: filterIf("overdue", yesNo),
    ...days("created", "due", "completed"),
  })
}

export function matchProject(filters, project, now = new Date()) {
  const { client, clientText, owner, noCategory, overdue, zone } = filters
  if (client === NONE ? project.clientId || project.client : client && !same(project.clientId, client)) return false
  if (clientText && (project.clientId || project.client !== clientText)) return false
  if (owner && !same(ownerOf(project), owner)) return false
  if (noCategory && project.category) return false
  // Open with a deadline in the past, as the reports count it.
  if (overdue !== undefined && Boolean(!project.completedAt && project.dueDate && new Date(project.dueDate) < now) !== overdue) return false
  return inDays(project.createdAt, filters.createdFrom, filters.createdTo, zone)
    && inDays(project.completedAt, filters.completedFrom, filters.completedTo, zone)
    // A due date is a plain day, kept as midnight UTC.
    && inDays(project.dueDate, filters.dueFrom, filters.dueTo, "UTC")
}

/* ── Team work ─────────────────────────────────────────── */

export const TASK_DRILL_KEYS = ["status", "priority", "assignee", "overdue", "open", ...dayKeys("created", "due", "completed")]

/** The assignee is checked by the server (it answers `assigneeUnknown`). */
export function tasksDrill(raw) {
  return build(raw, {
    status: oneOf(["todo", "in_progress", "blocked", "completed"]),
    priority: oneOf(["low", "medium", "high", "critical"]),
    assignee: orNone(ref(null)),
    overdue: yesNo,
    open: flag,
    ...DAYS(["created", "due", "completed"]),
  })
}

const instant = (value, zone, plus = 0) => DateTime.fromISO(value, { zone: zone || ownZone() }).plus({ days: plus }).toUTC().toISO()

/** What a drill asks the server for beyond the page's own controls (status, overdue, a named assignee). */
export function taskParams(filters) {
  const out = {}
  if (filters.priority) out.priority = filters.priority
  if (filters.open) out.open = true
  if (filters.overdue === false) out.overdue = false
  if (filters.assignee === NONE) out.unassigned = true
  for (const name of ["created", "due", "completed"]) {
    if (filters[`${name}From`]) out[`${name}From`] = instant(filters[`${name}From`], filters.zone)
    if (filters[`${name}To`]) out[`${name}Before`] = instant(filters[`${name}To`], filters.zone, 1)
  }
  return out
}

/* ── Documents ─────────────────────────────────────────── */

export const DOCUMENT_ROW_KEYS = ["reportType", "files", "ownerId", ...dayKeys("created")]
export const DOCUMENT_DRILL_KEYS = ["type", ...DOCUMENT_ROW_KEYS]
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

// The table's own Type filter groups files differently, so the report's type lives under another name.
const FILE_TYPE = oneOf([...Object.keys(FILE_TYPES), "other"])
export const documentsPlan = (raw) => plan(raw, {
  type: (value) => (FILE_TYPE(value) ? { set: { reportType: value }, filter: { type: value } } : undefined),
  reportType: filterIf("type", FILE_TYPE),
  files: filterIf("files", flag),
  ownerId: filterIf("owner", ref(null)),
  ...days("created"),
})

/** Whether an item of the library is one of the files a report link stands for. */
export function matchFile(filters, item) {
  if (item.kind !== "file") return false
  if (filters.type && typeOfFile(item.file?.ext) !== filters.type) return false
  if (filters.owner && !same(item.owner?.id, filters.owner)) return false
  return inDays(item.createdAt, filters.createdFrom, filters.createdTo, filters.zone)
}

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

export const MESSAGE_DRILL_KEYS = ["status", "reason", "from", "to"]
export const messageReportsDrill = (raw) => build(raw, {
  status: oneOf(["open", "dismissed", "removed"]),
  reason: oneOf(["harassment", "spam", "inappropriate", "other"]),
  from: day,
  to: day,
})

/** The days of a drill as instants for the server: `{ from, to }`, whole days in the report's zone, `to` the last moment. */
export const instantsOf = ({ from, to, zone }) => ({
  ...(from && { from: instant(from, zone) }),
  ...(to && { to: DateTime.fromISO(to, { zone: zone || ownZone() }).endOf("day").toUTC().toISO() }),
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
