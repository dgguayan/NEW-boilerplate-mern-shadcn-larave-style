import { describe, expect, it } from "vitest"

import {
  ageingBucket, clientsDrill, dealsDrill, documentsDrill, insightsRange, invoicesDrill, matchClient, matchDeal, matchInvoice, matchProject,
  messageReportsDrill, pickDrill, projectsDrill, tasksDrill, auditDrill, typeOfFile,
} from "./drill.js"

const NOW = new Date("2026-06-30T12:00:00Z")
const day = (iso) => new Date(`${iso}T00:00:00Z`).toISOString()
const OWNER = "a".repeat(24)
const GONE = "b".repeat(24)

describe("pickDrill", () => {
  it("keeps only the named, non-empty params", () => {
    const params = new URLSearchParams("status=lead&owner=&q=x&tier=key")
    expect(pickDrill(params, ["status", "owner", "tier", "team"])).toEqual({ status: "lead", tier: "key" })
  })
  it("returns null when none are present", () => {
    expect(pickDrill(new URLSearchParams("q=x"), ["status"])).toBeNull()
  })
})

describe("clientsDrill", () => {
  const known = { ownerIds: new Set([OWNER]), teamIds: new Set(), tags: new Set(["vip"]) }
  it("applies valid values and accepts risk as at_risk", () => {
    const { filters, ignored } = clientsDrill({ status: "active", tier: "key", health: "risk", owner: OWNER, tag: "vip", noContactDays: "30" }, known)
    expect(filters).toEqual({ status: "active", tier: "key", health: "at_risk", owner: OWNER, tag: "vip", noContactDays: 30 })
    expect(ignored).toEqual([])
  })
  it("ignores unknown values, a deleted owner and an unknown team", () => {
    const { filters, ignored } = clientsDrill({ status: "nope", owner: GONE, team: OWNER, health: "bad" }, known)
    expect(filters).toEqual({})
    expect(ignored.sort()).toEqual(["health", "owner", "status", "team"])
  })
  it("matches clients on the applied filters; churned clients are out of health and silence", () => {
    const client = { status: "active", tier: "key", ownerId: OWNER, tags: ["vip"], health: { band: "at_risk" }, lastContactAt: null }
    expect(matchClient({ status: "active", owner: OWNER, tag: "vip", health: "at_risk", noContactDays: 30 }, client, NOW)).toBe(true)
    expect(matchClient({ tier: "standard" }, client, NOW)).toBe(false)
    expect(matchClient({ health: "at_risk" }, { ...client, status: "churned" }, NOW)).toBe(false)
    expect(matchClient({ noContactDays: 30 }, { ...client, lastContactAt: "2026-06-25T00:00:00Z" }, NOW)).toBe(false)
    expect(matchClient({ noContactDays: 30 }, { ...client, lastContactAt: "2026-05-01T00:00:00Z" }, NOW)).toBe(true)
  })
})

describe("invoices", () => {
  const known = { clientIds: new Set([OWNER]), currencies: new Set(["USD"]) }
  const invoice = (over) => ({
    status: "sent", clientId: OWNER, currency: "USD", issueDate: "2026-06-01T00:00:00Z", dueDate: day("2026-05-01"),
    totals: { state: "overdue", balance: 100 }, ...over,
  })
  it("parses status aliases, ageing, dates and currency", () => {
    const { filters, ignored } = invoicesDrill({ status: "overdue", ageing: "31-60", currency: "usd", issuedFrom: "2026-06-01", issuedTo: "bad" }, known)
    expect(filters).toEqual({ status: "overdue", ageing: "31-60", currency: "USD", issuedFrom: "2026-06-01" })
    expect(ignored).toEqual(["issuedTo"])
  })
  it("ignores a client or currency that has no invoices", () => {
    expect(invoicesDrill({ client: GONE, currency: "EUR" }, known).ignored.sort()).toEqual(["client", "currency"])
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
  it("status=overdue is any overdue bucket; unpaid is every sent invoice with a balance", () => {
    expect(matchInvoice({ status: "overdue" }, invoice(), NOW)).toBe(true)
    expect(matchInvoice({ status: "overdue" }, invoice({ totals: { state: "sent", balance: 50 } }), NOW)).toBe(false)
    expect(matchInvoice({ status: "unpaid" }, invoice({ totals: { state: "partly_paid", balance: 50 } }), NOW)).toBe(true)
    expect(matchInvoice({ status: "unpaid" }, invoice({ status: "draft", totals: { state: "draft", balance: 50 } }), NOW)).toBe(false)
    expect(matchInvoice({ status: "unpaid" }, invoice({ status: "paid", totals: { state: "paid", balance: 0 } }), NOW)).toBe(false)
    expect(matchInvoice({ status: "sent" }, invoice(), NOW)).toBe(true)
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
    const { filters, ignored } = dealsDrill({ stage: "proposal", outcome: "won", owner: GONE, closedFrom: "2026-01-01", closedTo: "2026-03-31" }, { ownerIds: new Set([OWNER]), clientIds: new Set() })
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
    const { filters, ignored } = projectsDrill({ status: "active", category: "x", priority: "high", overdue: "1", dueFrom: "2026-01-01" }, { clientIds: new Set() })
    expect(filters).toEqual({ status: "active", priority: "high", overdue: true, dueFrom: "2026-01-01" })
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
    expect(documentsDrill({ type: "image" }).filters).toEqual({ type: "image" })
    expect(documentsDrill({ type: "movie" }).ignored).toEqual(["type"])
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
