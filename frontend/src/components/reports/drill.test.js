import { describe, expect, it } from "vitest"

import {
  clearDrillParams, readDrill, CLIENT_ROW_KEYS, DOCUMENT_ROW_KEYS, INVOICE_ROW_KEYS, DOCUMENT_DRILL_KEYS, INVOICE_DRILL_KEYS, clientsPlan, documentsPlan, invoicesPlan, isFromReports, projectsPlan, reportHref,
  ageingBucket, clientsKnown, dealsDrill, dealsKnown, insightsRange, invoicesKnown, matchClient, matchDeal, matchFile, matchInvoice, matchProject,
  messageReportsDrill, NONE, noticeText, pickDrill, projectsKnown, taskParams, tasksDrill, auditDrill, typeOfFile,
} from "./drill.js"

const NOW = new Date("2026-06-30T12:00:00Z")
const day = (iso) => new Date(`${iso}T00:00:00Z`).toISOString()
const OWNER = "a".repeat(24)
const GONE = "b".repeat(24)

describe("the Reports marker", () => {
  it("is added to a drill link that has filters, and only to those", () => {
    expect(reportHref("/clients?tier=key")).toBe("/clients?tier=key&via=reports")
    expect(reportHref("/clients")).toBe("/clients")
    expect(reportHref(null)).toBeNull()
  })
  it("is required before any param counts as a drill", () => {
    expect(isFromReports(new URLSearchParams("via=reports"))).toBe(true)
    expect(pickDrill(new URLSearchParams("owner=Jane%20Doe&tier=key"), ["owner", "tier"])).toBeNull()
    expect(pickDrill(new URLSearchParams("via=reports&tier=key"), ["owner", "tier"])).toEqual({ tier: "key" })
  })
  it("Clear removes the marker and every drill param, including mapped ones, and keeps the rest", () => {
    const next = clearDrillParams(new URLSearchParams("via=reports&owner=Jane&tags=vip&q=acme&show=leads"), ["owner", "tags", "tier"])
    expect(next.toString()).toBe("q=acme&show=leads")
  })
})

describe("pickDrill", () => {
  it("keeps only the named, non-empty params", () => {
    const params = new URLSearchParams("via=reports&status=lead&owner=&q=x&tier=key")
    expect(pickDrill(params, ["status", "owner", "tier", "team"])).toEqual({ status: "lead", tier: "key" })
  })
  it("returns null when none are present", () => {
    expect(pickDrill(new URLSearchParams("via=reports&q=x"), ["status"])).toBeNull()
  })
})

describe("clients", () => {
  const known = clientsKnown([{ ownerId: OWNER, ownerName: "Jane Doe", teamId: OWNER, tags: ["VIP"] }])
  it("applies valid values and accepts risk as at_risk", () => {
    const { patch, filters, ignored } = clientsPlan({ status: "active", tier: "key", health: "risk", owner: OWNER, tag: "vip", noContactDays: "30", sentiment: "happy" }, known)
    expect(filters).toEqual({ health: "at_risk", noContactDays: 30, sentiment: "happy" })
    expect(patch).toEqual({ owner: "Jane Doe", tag: null, tags: "VIP" })
    expect(ignored).toEqual([])
  })
  it("ignores unknown values, a deleted owner and an unknown team", () => {
    const { filters, ignored } = clientsPlan({ status: "nope", owner: GONE, team: GONE, health: "bad", noContactDays: "-1" }, known)
    expect(filters).toEqual({})
    expect(ignored.sort()).toEqual(["health", "noContactDays", "owner", "status", "team"])
  })
  it("matches clients on the applied filters; churned clients are out of health and silence", () => {
    const client = { status: "active", tier: "key", ownerId: OWNER, tags: ["vip"], health: { band: "at_risk" }, lastContactAt: null }
    expect(matchClient({ status: "active", owner: OWNER, tag: "vip", health: "at_risk", noContactDays: 30 }, client, NOW)).toBe(true)
    expect(matchClient({ tier: "standard" }, client, NOW)).toBe(false)
    expect(matchClient({ health: "at_risk" }, { ...client, status: "churned" }, NOW)).toBe(false)
    expect(matchClient({ noContactDays: 30 }, { ...client, lastContactAt: "2026-06-25T00:00:00Z" }, NOW)).toBe(false)
    expect(matchClient({ noContactDays: 30 }, { ...client, lastContactAt: "2026-05-01T00:00:00Z" }, NOW)).toBe(true)
  })
  it("no owner, no team and no tag are groups of their own", () => {
    const bare = { status: "active", tags: [] }
    expect(matchClient({ owner: NONE, team: NONE, tag: NONE }, bare, NOW)).toBe(true)
    expect(matchClient({ owner: NONE }, { ...bare, ownerId: OWNER }, NOW)).toBe(false)
    expect(clientsPlan({ owner: NONE, team: NONE, tag: NONE }, known).filters).toEqual({ owner: NONE, team: NONE, tag: NONE })
  })
})

describe("invoices", () => {
  const known = invoicesKnown([{ clientId: OWNER, clientName: "Acme", currency: "USD" }])
  const invoice = (over) => ({
    status: "sent", clientId: OWNER, currency: "USD", issueDate: "2026-06-01T00:00:00Z", dueDate: day("2026-05-01"),
    totals: { state: "overdue", balance: 100 }, ...over,
  })
  it("parses status aliases, ageing, dates and currency", () => {
    const { filters, ignored } = invoicesPlan({ status: "overdue", ageing: "31-60", currency: "usd", issuedFrom: "2026-06-01", issuedTo: "bad" }, known)
    expect(filters).toEqual({ ageing: "31-60", currency: "USD", issuedFrom: "2026-06-01" })
    expect(ignored).toEqual(["issuedTo"])
  })
  it("ignores a client or currency that has no invoices", () => {
    expect(invoicesPlan({ client: GONE, currency: "EUR" }, known).ignored.sort()).toEqual(["client", "currency"])
  })
  it("uses the shared overdue rule for ageing: due + 24h <= now", () => {
    // due 30 Jun 00:00 is overdue only from 1 Jul 00:00.
    expect(ageingBucket(day("2026-06-30"), new Date("2026-06-30T23:59:00Z"))).toBe("current")
    expect(ageingBucket(day("2026-06-29"), new Date("2026-06-30T12:00:00Z"))).toBe("1-30")
    expect(ageingBucket(day("2026-05-20"), NOW)).toBe("31-60")
    expect(ageingBucket(day("2026-04-20"), NOW)).toBe("61-90")
    expect(ageingBucket(day("2026-01-01"), NOW)).toBe("90+")
  })
  it("ageing=31-60 keeps only unpaid sent invoices 31 to 60 days past due", () => {
    expect(matchInvoice({ ageing: "31-60" }, invoice({ dueDate: day("2026-05-20") }), NOW)).toBe(true)
    expect(matchInvoice({ ageing: "31-60" }, invoice({ dueDate: day("2026-06-20") }), NOW)).toBe(false)
    expect(matchInvoice({ ageing: "31-60" }, invoice({ dueDate: day("2026-05-20"), totals: { state: "paid", balance: 0 } }), NOW)).toBe(false)
  })
  it("unpaid is every sent invoice with a balance; sent and paid are what an invoice was set to", () => {
    expect(matchInvoice({ unpaid: true }, invoice({ totals: { state: "partly_paid", balance: 50 } }), NOW)).toBe(true)
    expect(matchInvoice({ unpaid: true }, invoice({ status: "draft", totals: { state: "draft", balance: 50 } }), NOW)).toBe(false)
    expect(matchInvoice({ unpaid: true }, invoice({ status: "paid", totals: { state: "paid", balance: 0 } }), NOW)).toBe(false)
    const settled = invoice({ totals: { state: "paid", balance: 0 } }) // sent, and paid in full since
    expect(matchInvoice({ invoiceStatus: "sent" }, settled, NOW)).toBe(true)
    expect(matchInvoice({ invoiceStatus: "paid" }, settled, NOW)).toBe(false)
    expect(matchInvoice({ invoiceStatus: "issued" }, settled, NOW)).toBe(true)
    expect(matchInvoice({ invoiceStatus: "issued" }, invoice({ status: "void" }), NOW)).toBe(false)
  })
  it("a payment filter needs one payment made that way on those days, and never counts a void invoice", () => {
    const paid = invoice({ payments: [{ method: "card", paidAt: day("2026-06-05") }, { method: "cash", paidAt: day("2026-06-20") }] })
    const on = (method, from, to) => matchInvoice({ method, paidFrom: from, paidTo: to, zone: "UTC" }, paid, NOW)
    expect(on("card", "2026-06-01", "2026-06-10")).toBe(true)
    expect(on("cash", "2026-06-01", "2026-06-10")).toBe(false)
    expect(matchInvoice({ method: "card" }, { ...paid, status: "void" }, NOW)).toBe(false)
  })
  it("leaves out a trashed client's invoices, as the reports do", () => {
    expect(matchInvoice({}, invoice({ clientTrashed: true }), NOW)).toBe(false)
  })
  it("filters on client, currency and the issue day", () => {
    expect(matchInvoice({ client: GONE }, invoice(), NOW)).toBe(false)
    expect(matchInvoice({ currency: "EUR" }, invoice(), NOW)).toBe(false)
    expect(matchInvoice({ issuedFrom: "2026-06-01", issuedTo: "2026-06-01" }, invoice(), NOW)).toBe(true)
    expect(matchInvoice({ issuedFrom: "2026-06-02" }, invoice(), NOW)).toBe(false)
  })
})

describe("deals", () => {
  it("parses stage, outcome and closed dates; an unknown owner is ignored", () => {
    const { filters, ignored } = dealsDrill({ stage: "proposal", outcome: "won", owner: GONE, closedFrom: "2026-01-01", closedTo: "2026-03-31" }, dealsKnown([], [{ id: OWNER }]))
    expect(filters).toEqual({ stage: "proposal", outcome: "won", closedFrom: "2026-01-01", closedTo: "2026-03-31" })
    expect(ignored).toEqual(["owner"])
  })
  it("matches a deal by stage, outcome and the closing day", () => {
    const deal = { stage: "won", ownerId: OWNER, clientId: OWNER, closedAt: "2026-02-10T10:00:00Z" }
    expect(matchDeal({ outcome: "won", closedFrom: "2026-02-01", closedTo: "2026-02-28" }, deal)).toBe(true)
    expect(matchDeal({ outcome: "lost" }, deal)).toBe(false)
    expect(matchDeal({ closedFrom: "2026-03-01" }, deal)).toBe(false)
    expect(matchDeal({ closedFrom: "2026-01-01" }, { ...deal, stage: "lead", closedAt: null })).toBe(false)
  })
})

describe("projects", () => {
  it("parses status, category, priority, overdue and due dates", () => {
    const { patch, filters, ignored } = projectsPlan({ status: "active", category: "x", priority: "high", overdue: "1", dueFrom: "2026-01-01" }, projectsKnown([]))
    expect(filters).toEqual({ overdue: true, dueFrom: "2026-01-01" })
    expect(patch).toEqual({ category: null })
    expect(ignored).toEqual(["category"])
  })
  it("overdue means not completed with a due date in the past", () => {
    const project = { status: "active", clientId: OWNER, dueDate: "2026-06-01T00:00:00Z", completedAt: null }
    expect(matchProject({ overdue: true }, project, NOW)).toBe(true)
    expect(matchProject({ overdue: true }, { ...project, completedAt: "2026-06-02T00:00:00Z" }, NOW)).toBe(false)
    expect(matchProject({ overdue: true }, { ...project, dueDate: null }, NOW)).toBe(false)
    expect(matchProject({ client: OWNER, dueTo: "2026-05-31" }, project, NOW)).toBe(false)
  })
})

describe("team tasks, documents, audit and message reports", () => {
  it("tasks: status, assignee and overdue", () => {
    expect(tasksDrill({ status: "blocked", assignee: OWNER, overdue: "1" })).toEqual({ filters: { status: "blocked", assignee: OWNER, overdue: true }, ignored: [] })
    expect(tasksDrill({ status: "x", assignee: "nope" }).ignored.sort()).toEqual(["assignee", "status"])
  })
  it("documents: the type group of an extension", () => {
    expect(typeOfFile("PDF")).toBe("pdf")
    expect(typeOfFile("xlsx")).toBe("spreadsheet")
    expect(typeOfFile("weird")).toBe("other")
    const file = { kind: "file", file: { ext: "pdf" }, owner: { id: OWNER }, createdAt: "2026-06-01T12:00:00Z" }
    expect(matchFile({ type: "pdf", owner: OWNER, createdFrom: "2026-06-01", createdTo: "2026-06-01" }, file)).toBe(true)
    expect(matchFile({ type: "image" }, file)).toBe(false)
    expect(matchFile({ files: true }, { kind: "folder" })).toBe(false)
  })
  it("audit: category, result, person and days", () => {
    const { filters, ignored } = auditDrill({ category: "client", status: "failure", user: OWNER, from: "2026-01-01", to: "x" }, { actorIds: new Set([OWNER]) })
    expect(filters).toEqual({ category: "client", status: "failure", actorId: OWNER, from: "2026-01-01" })
    expect(ignored).toEqual(["to"])
    expect(auditDrill({ user: GONE }, { actorIds: new Set([OWNER]) }).ignored).toEqual(["user"])
  })
  it("message reports: status and reason", () => {
    expect(messageReportsDrill({ status: "removed", reason: "spam" })).toEqual({ filters: { status: "removed", reason: "spam" }, ignored: [] })
    expect(messageReportsDrill({ status: "all", reason: "zzz" }).ignored.sort()).toEqual(["reason", "status"])
  })
})

describe("insightsRange", () => {
  const now = new Date("2026-06-30T12:00:00Z")
  it("understands the calendar page's own presets, the report presets and a custom range", () => {
    expect(insightsRange(new URLSearchParams("range=last30"), now, "UTC").own).toBe("last30")
    const week = insightsRange(new URLSearchParams("range=last7"), now, "UTC")
    expect(week.own).toBeUndefined()
    expect(week.label).toBe("Last 7 days")
    expect([week.start.toISODate(), week.end.toISODate()]).toEqual(["2026-06-24", "2026-07-01"])
    const month = insightsRange(new URLSearchParams("range=lastMonth"), now, "UTC")
    expect([month.start.toISODate(), month.end.toISODate()]).toEqual(["2026-05-01", "2026-06-01"])
    const custom = insightsRange(new URLSearchParams("range=custom&from=2026-02-01&to=2026-02-28"), now, "UTC")
    expect([custom.start.toISODate(), custom.end.toISODate()]).toEqual(["2026-02-01", "2026-03-01"])
  })
  it("returns null for nothing or rubbish so the page keeps its default", () => {
    expect(insightsRange(new URLSearchParams(""), now, "UTC")).toBeNull()
    expect(insightsRange(new URLSearchParams("range=custom&from=bad"), now, "UTC")).toBeNull()
    expect(insightsRange(new URLSearchParams("range=zzz"), now, "UTC")).toBeNull()
  })
})

describe("plans: what moves onto the table's own filters", () => {
  const JANE = "c".repeat(24)
  const knownClients = clientsKnown([{ ownerId: JANE, ownerName: "Jane Doe", teamId: OWNER, tags: ["VIP"] }])
  it("maps an owner id to the owner's name and a tag to the tags filter; team and health stay for the rows", () => {
    const plan = clientsPlan({ owner: JANE, tag: "vip", team: OWNER, health: "risk", tier: "key" }, knownClients)
    expect(plan.patch).toEqual({ owner: "Jane Doe", tag: null, tags: "VIP" })
    expect(plan.filters).toEqual({ team: OWNER, health: "at_risk" })
    expect(plan.ignored).toEqual([])
  })
  it("leaves an owner already given by name alone, and is done once mapped", () => {
    const plan = clientsPlan({ owner: "Jane Doe", tags: "VIP", tier: "key" }, knownClients)
    expect(plan.patch).toEqual({})
    expect(plan.ignored).toEqual([])
  })
  it("drops a deleted owner, an unknown name and a bad status, and says so", () => {
    const plan = clientsPlan({ owner: GONE, status: "nope", tag: "none" }, knownClients)
    expect(plan.patch).toEqual({ owner: null, status: null, tag: null })
    expect(plan.ignored.sort()).toEqual(["owner", "status", "tag"])
    expect(clientsPlan({ owner: "Nobody" }, knownClients).patch).toEqual({ owner: null })
  })
  it("two owners with one name, or a tag inside another, filter the rows by id instead of the table by name", () => {
    const two = clientsKnown([{ ownerId: JANE, ownerName: "Ann Lee", tags: ["vip"] }, { ownerId: OWNER, ownerName: "ann lee", tags: ["vip-gold"] }])
    expect(clientsPlan({ owner: JANE, tag: "vip" }, two)).toEqual({ patch: { owner: null, ownerId: JANE, tag: null, tagIs: "vip" }, filters: { owner: JANE, tag: "vip" }, ignored: [] })
    expect(clientsPlan({ ownerId: JANE, tagIs: "vip" }, two)).toEqual({ patch: {}, filters: { owner: JANE, tag: "vip" }, ignored: [] })
  })
  it("a project's client by id never opens one that only names the same client in text", () => {
    const known = projectsKnown([{ clientId: OWNER, client: "Acme" }, { clientId: null, client: "Acme" }])
    expect(projectsPlan({ client: OWNER }, known)).toMatchObject({ patch: { client: null, clientId: OWNER }, filters: { client: OWNER } })
    expect(matchProject({ clientText: "Acme" }, { clientId: OWNER, client: "Acme" })).toBe(false)
    expect(matchProject({ clientText: "Acme" }, { clientId: null, client: "Acme" })).toBe(true)
  })
  const knownInvoices = invoicesKnown([{ clientId: OWNER, clientName: "Acme", currency: "USD" }])
  it("invoices: a client id becomes the client's name; unpaid has no status column value so it moves to its own param", () => {
    const plan = invoicesPlan({ client: OWNER, status: "unpaid", ageing: "1-30", currency: "USD" }, knownInvoices)
    expect(plan.patch).toEqual({ client: "Acme", status: null, unpaid: "1" })
    expect(plan.filters).toEqual({ unpaid: true, ageing: "1-30", currency: "USD" })
    expect(invoicesPlan({ status: "overdue", client: "Acme" }, knownInvoices).patch).toEqual({})
    expect(invoicesPlan({ client: GONE }, knownInvoices).ignored).toEqual(["client"])
  })
  it("invoices: unpaid keeps matching sent invoices with a balance", () => {
    const inv = { status: "sent", totals: { state: "partly_paid", balance: 5 }, dueDate: day("2026-07-30") }
    expect(matchInvoice({ unpaid: true }, inv, NOW)).toBe(true)
    expect(matchInvoice({ unpaid: true }, { ...inv, totals: { state: "paid", balance: 0 } }, NOW)).toBe(false)
  })
  it("projects: a client id becomes the project's client name", () => {
    const known = projectsKnown([{ clientId: OWNER, client: "Acme" }])
    const plan = projectsPlan({ client: OWNER, overdue: "1", status: "active" }, known)
    expect(plan.patch).toEqual({ client: "Acme" })
    expect(plan.filters).toEqual({ overdue: true })
  })
  it("documents: the report's type moves off the table's own Type filter", () => {
    expect(documentsPlan({ type: "pdf" })).toEqual({ patch: { type: null, reportType: "pdf" }, filters: { type: "pdf" }, ignored: [] })
    expect(documentsPlan({ reportType: "pdf" }).patch).toEqual({})
    expect(documentsPlan({ type: "movie" })).toMatchObject({ patch: { type: null }, ignored: ["type"] })
  })
})

describe("after a report link was applied, the table's filters belong to the table", () => {
  const read = (search, keys, own) => readDrill(new URLSearchParams(search), keys, own)
  it("a fresh link reads every drill key", () => {
    const r = read("via=reports&type=pdf", DOCUMENT_DRILL_KEYS, DOCUMENT_ROW_KEYS)
    expect(r).toMatchObject({ fresh: true, applied: false, raw: { type: "pdf" }, present: true })
  })
  it("documents: picking csv or pdf in the Type select afterwards is not read as a drill", () => {
    for (const type of ["csv", "pdf", "office"]) {
      const r = read(`via=reports-applied&reportType=pdf&type=${type}`, DOCUMENT_DRILL_KEYS, DOCUMENT_ROW_KEYS)
      expect(r.fresh).toBe(false)
      expect(r.raw).toEqual({ reportType: "pdf" })
      expect(documentsPlan(r.raw).patch).toEqual({})
    }
  })
  it("invoices: picking Sent afterwards stays the table's status filter", () => {
    const r = read("via=reports-applied&unpaid=1&status=sent", INVOICE_DRILL_KEYS, INVOICE_ROW_KEYS)
    expect(r.raw).toEqual({ unpaid: "1" })
    expect(invoicesPlan(r.raw, {}).patch).toEqual({})
  })
  it("clients: owner, tier and tags are the table's once applied; health still filters the rows", () => {
    const r = read("via=reports-applied&owner=Jane&tier=key&health=at_risk", ["owner", "tier", "health"], CLIENT_ROW_KEYS)
    expect(r.raw).toEqual({ health: "at_risk" })
  })
  it("survives a re-read and a plain page without the marker reads nothing", () => {
    const again = read("via=reports-applied&reportType=pdf", DOCUMENT_DRILL_KEYS, DOCUMENT_ROW_KEYS)
    expect(again.raw).toEqual({ reportType: "pdf" })
    expect(read("type=pdf", DOCUMENT_DRILL_KEYS, DOCUMENT_ROW_KEYS)).toMatchObject({ fresh: false, applied: false, raw: null, present: false })
  })
  it("the chip has nothing to show once none of the drill's filters remain in the address", () => {
    expect(read("via=reports-applied&q=x", DOCUMENT_DRILL_KEYS, DOCUMENT_ROW_KEYS).present).toBe(false)
    expect(read("via=reports-applied&type=csv", DOCUMENT_DRILL_KEYS, DOCUMENT_ROW_KEYS).present).toBe(true)
  })
  it("Clear works from the applied form too", () => {
    expect(clearDrillParams(new URLSearchParams("via=reports-applied&owner=Jane&unpaid=1&q=x"), ["owner", "unpaid"]).toString()).toBe("q=x")
  })
})

describe("report dates are compared by day in the zone the report used", () => {
  // Issued on 4 November as New York writes it (local midnight), and late on 4 November in UTC, which is 5 November in Manila.
  const issued = { status: "sent", issueDate: "2026-11-04T05:00:00.000Z", totals: {} }
  const closed = { stage: "won", closedAt: "2026-11-04T23:30:00.000Z" }
  const on = (d, zone) => ({ issuedFrom: d, issuedTo: d, closedFrom: d, closedTo: d, zone })
  it("invoices by the day they were issued", () => {
    const manila = { ...issued, issueDate: "2026-11-03T16:00:00.000Z" } // 4 November, midnight in Manila
    expect(matchInvoice(on("2026-11-04", "Asia/Manila"), manila)).toBe(true)
    expect(matchInvoice(on("2026-11-03", "Asia/Manila"), manila)).toBe(false)
    expect(matchInvoice(on("2026-11-04", "America/New_York"), issued)).toBe(true)
    expect(matchInvoice(on("2026-11-03", "America/New_York"), issued)).toBe(false)
    expect(matchInvoice(on("2026-11-03", "America/New_York"), manila)).toBe(true)
  })
  it("deals by the day they closed", () => {
    expect(matchDeal(on("2026-11-05", "Asia/Manila"), closed)).toBe(true)
    expect(matchDeal(on("2026-11-04", "Asia/Manila"), closed)).toBe(false)
    expect(matchDeal(on("2026-11-04", "America/New_York"), closed)).toBe(true)
    expect(matchDeal(on("2026-11-03", "America/New_York"), { ...closed, closedAt: "2026-11-04T03:00:00.000Z" })).toBe(true)
  })
  it("a project's due date is a plain date and stays that day in every zone", () => {
    const project = { status: "active", dueDate: "2026-11-04T00:00:00.000Z" }
    for (const zone of ["America/New_York", "Asia/Manila", "UTC"]) {
      expect(matchProject({ dueFrom: "2026-11-04", dueTo: "2026-11-04", zone }, project)).toBe(true)
      expect(matchProject({ dueFrom: "2026-11-03", dueTo: "2026-11-03", zone }, project)).toBe(false)
    }
  })
})

describe("what a page says when it shows more than the figure", () => {
  it("names what the link or the page couldn't apply, once each", () => {
    expect(noticeText({ outcome: "won", miss: "dates" }, [], "deals")).toBe("Showing all matching deals. The report’s dates can’t be applied here.")
    expect(noticeText({ miss: "dates,currency" }, [], "projects")).toBe("Showing all projects. The report’s dates and currency can’t be applied here.")
    expect(noticeText({ owner: GONE, createdFrom: "x", createdTo: "y" }, ["owner", "createdFrom", "createdTo"], "clients")).toBe("Showing all clients. The report’s owner and dates can’t be applied here.")
    expect(noticeText({ miss: "tasks" }, [], "teams")).toBe("Showing your teams. Tasks from several teams can’t be listed in one place.")
    expect(noticeText({ range: "zzz" }, ["range"])).toBe("Some report filters couldn’t be applied here.")
  })
  it("says nothing when everything applies, and the zone is never a filter", () => {
    expect(noticeText({ stage: "won", zone: "UTC" }, [], "deals")).toBe("")
    expect(noticeText(null)).toBe("")
    expect(readDrill(new URLSearchParams("via=reports-applied&zone=UTC"), ["stage"], ["stage"])).toMatchObject({ raw: null, present: false })
  })
  it("a plan drops what was said from the address, and Clear drops the zone", () => {
    expect(projectsPlan({ status: "active", miss: "currency", zone: "UTC" }, {})).toEqual({ patch: { miss: null }, filters: { zone: "UTC" }, ignored: [] })
    expect(clearDrillParams(new URLSearchParams("via=reports&zone=UTC&miss=dates&q=x"), []).toString()).toBe("q=x")
  })
})

describe("team tasks asked of the server", () => {
  it("sends the report's days as instants in its zone, and only what the page has no control for", () => {
    const { filters } = tasksDrill({ status: "blocked", assignee: NONE, overdue: "0", open: "1", completedFrom: "2026-11-04", completedTo: "2026-11-05", zone: "Asia/Manila" })
    expect(taskParams(filters)).toEqual({ unassigned: true, overdue: false, open: true, completedFrom: "2026-11-03T16:00:00.000Z", completedBefore: "2026-11-05T16:00:00.000Z" })
    expect(taskParams({ status: "blocked", assignee: OWNER, overdue: true })).toEqual({})
  })
})
