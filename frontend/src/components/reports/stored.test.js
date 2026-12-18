import { describe, expect, it, onTestFinished, vi } from "vitest"
import { asOfText, bannerText, formatDay, publicFailure, rangeText, stripLinks, storedCard, storedCurrencies, storedLayout } from "./stored.js"

const money = (rows, extra = {}) => ({ rows, totals: {}, meta: { measure: "collected", format: "money", dims: ["date"], interval: "month", currencies: ["USD", "EUR"], currency: "USD", ...extra } })
const row = (label, value, currency, drill) => ({ keys: { date: { value: label, label } }, value, currency, ...(drill && { drill }) })

describe("links never survive into a stored card", () => {
  it("removes drill links and ids at any depth, and keeps everything else", () => {
    const out = stripLinks({ rows: [{ drill: "/clients?x=1", id: "a", _id: "b", client: { id: "c", name: "Acme" }, value: 3 }], topClients: [{ client: { id: "z", name: "Zed" }, revenue: 5 }] })
    expect(JSON.stringify(out)).not.toMatch(/drill|"id"|_id|clients\?x/)
    expect(out.rows[0]).toEqual({ client: { name: "Acme" }, value: 3 })
    expect(out.topClients[0].client.name).toBe("Zed")
  })
  it("draws lost reasons with no link, though the registry gives them one", () => {
    const card = storedCard({ view: "pipeline.lostReasons", title: "Why lost", result: { rows: [], totals: {}, meta: {}, lostReasons: [{ reason: "Price", count: 4 }] } })
    expect(card.kind).toBe("chart")
    expect(card.rows).toEqual([{ key: "Price", label: "Price", value: 4, change: null, previous: null, drill: null }])
  })
  it("draws a list with no record links even if the rows carried ids", () => {
    const card = storedCard({ view: "revenue.topClients", result: { rows: [], totals: {}, meta: { currency: "USD", currencies: ["USD"] }, topClients: [{ client: { id: "c1", name: "Acme" }, revenue: 100 }] } })
    expect(card.kind).toBe("list")
    expect(card.rows[0].client).toEqual({ name: "Acme" })
    expect(card.rowKey(card.rows[0], 0)).toBe(0)
  })
})

describe("separate currencies", () => {
  const result = money([row("Jan", 100, "USD"), row("Jan", 90, "EUR"), row("Feb", 50, "USD")])
  it("shows one currency at a time and never adds two together", () => {
    const usd = storedCard({ chart: "bar", title: "T", result })
    expect(usd.currency).toBe("USD")
    expect(usd.rows.map((r) => r.value)).toEqual([100, 50])
    const eur = storedCard({ chart: "bar", title: "T", result, currency: "EUR" })
    expect(eur.rows.map((r) => r.value)).toEqual([90])
  })
  it("falls back to the first listed currency, and offers a picker only for several", () => {
    const first = storedCard({ chart: "bar", title: "T", result: money([row("Jan", 1, "EUR")], { currency: undefined, currencies: ["EUR"] }) })
    expect(first.currency).toBe("EUR")
    expect(storedCurrencies(first)).toEqual([])
    expect(storedCurrencies(storedCard({ chart: "bar", title: "T", result }))).toEqual(["USD", "EUR"])
    expect(storedCard({ chart: "bar", title: "T", result }).others).toEqual(["EUR"])
  })
  it("keeps the as-of project views apart by currency too", () => {
    const rows = [{ keys: { status: { value: "~0", label: "Active" } }, value: 3, currency: "USD" }, { keys: { status: { value: "~0", label: "Active" } }, value: 8, currency: "EUR" }]
    const out = storedCard({ view: "projects.byStatus", title: "By status", result: { rows, totals: {}, meta: { measure: "budget", format: "money", dims: ["status"], currencies: ["USD", "EUR"], currency: "USD" } } })
    expect(out.rows.map((r) => r.value)).toEqual([3])
  })
})

describe("totals and numbers", () => {
  it("prints a headline only when the share kept one", () => {
    expect(storedCard({ chart: "kpi", title: "N", result: { rows: [], totals: { value: 42 }, meta: { format: "number" } } })).toMatchObject({ kind: "number", headline: "42" })
    expect(storedCard({ chart: "kpi", title: "N", result: { rows: [], totals: {}, meta: { format: "number" } } }).kind).toBe("empty")
    expect(storedCard({ chart: "kpi", title: "N", result: { rows: [], totals: { value: 0 }, meta: { format: "number" }, }, view: "pipeline.funnel" }).kind).not.toBe("number")
  })
  it("says a list is shortened when rows were cut", () => {
    const card = storedCard({ view: "projects.budget", result: { rows: [{ project: { title: "A" }, client: { name: "C" }, budget: 1, spent: 1, usedPct: 100, invoiced: 0, overBudget: false }], totals: {}, meta: { currency: "USD", currencies: ["USD"] }, rowsTruncated: true } })
    expect(card.shortened).toBe(true)
    expect(storedCard({ chart: "bar", result: money([row("Jan", 1, "USD")]) }).shortened).toBe(false)
  })
  it("shows an unavailable widget as unavailable, with the right words for money", () => {
    expect(storedCard({ title: "X", result: { unavailable: true, reason: "money" } })).toMatchObject({ kind: "unavailable", reason: "money" })
    expect(storedCard({ title: "X", unavailable: "access" })).toMatchObject({ kind: "unavailable", reason: "access" })
  })
  it("shows an empty report as empty, not as zeros", () => {
    expect(storedCard({ chart: "bar", title: "E", result: money([]) }).kind).toBe("empty")
  })
})

describe("UTC days", () => {
  it("shows a day string as that day, whatever zone the reader is in", () => {
    expect(formatDay("2026-03-01")).toBe("Mar 1, 2026")
    expect(formatDay("2026-12-31")).toBe("Dec 31, 2026")
  })
  it("still formats a full timestamp in the usual way, and a missing one as a dash", () => {
    expect(formatDay("2026-03-01T12:00:00.000Z")).toMatch(/^Mar [12], 2026$/)
    expect(formatDay(null)).toBe("—")
  })
  // The formatters are made when the module loads, so a western zone is set first and the modules are loaded afresh.
  const inLosAngeles = async () => {
    const zone = process.env.TZ
    process.env.TZ = "America/Los_Angeles"
    onTestFinished(() => { vi.resetModules(); if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone })
    vi.resetModules()
    return import("./stored.js")
  }

  it("draws the at-risk and no-contact lists from day strings without moving them", async () => {
    const { storedCard: card } = await inLosAngeles()
    const out = card({ view: "clients.noContact", result: { rows: [], totals: {}, meta: {}, noContact: [{ client: { name: "Acme" }, lastContactAt: "2026-03-01", days: 40 }] } })
    expect(out.columns[1].cell(out.rows[0])).toBe("Mar 1, 2026")
    expect(out.columns[1].csv(out.rows[0])).toBe("Mar 1, 2026")
  })
  it("writes the lifecycle history note with the UTC day", async () => {
    const { storedCard: card } = await inLosAngeles()
    const out = card({ view: "clients.lifecycle", title: "L", result: { rows: [{ keys: { date: { value: "2026-01-01", label: "Jan" } }, new: 1, churned: 0, reactivated: 0, net: 1 }], totals: {}, meta: { dims: ["date"], interval: "month", historyStart: "2026-03-01" } } })
    expect(JSON.stringify(out.footer(out.result).props.children)).toContain("Mar 1, 2026")
  })
})

describe("range and as-of text", () => {
  it("says ‘As of <date>’ for an as-of report and shows no range", () => {
    expect(asOfText("2026-12-19T10:00:00.000Z", "UTC")).toBe("As of Dec 19, 2026")
    expect(rangeText({ range: null, asOf: true, takenAt: "2026-12-19T10:00:00.000Z", zone: "UTC" })).toBe("As of Dec 19, 2026")
    expect(rangeText({ range: { start: "2026-01-01", end: "2026-03-31", label: "Last 90 days" }, asOf: true, takenAt: "2026-12-19T10:00:00.000Z", zone: "UTC" })).toBe("As of Dec 19, 2026")
  })
  it("shows the range of a dated report, or nothing for a dashboard without one", () => {
    expect(rangeText({ range: { start: "2026-01-01", end: "2026-03-31", label: "Last 90 days" }, asOf: false })).toBe("Last 90 days")
    expect(rangeText({ range: null, asOf: false })).toBe("")
  })
  it("writes the banner as briefed, with times and their zone", () => {
    expect(bannerText({ takenAt: "2026-12-19T10:00:00.000Z", expiresAt: "2026-12-26T10:00:00.000Z", zone: "UTC" })).toBe("Shared report · snapshot from Dec 19, 2026, 10:00 AM UTC · expires Dec 26, 2026, 10:00 AM UTC")
  })
})

describe("why a public link doesn’t open", () => {
  const err = (status) => ({ response: { status } })
  it("reads an expired, a turned-off and an unknown link the same", () => {
    expect(publicFailure(err(404))).toEqual({ kind: "closed", title: "This link doesn’t work", text: "This link has expired or was turned off." })
  })
  it("tells a busy server from a closed link", () => {
    expect(publicFailure(err(429)).kind).toBe("busy")
    expect(publicFailure(err(429)).text).toMatch(/try again/i)
  })
  it("treats anything else as a failure to load, that can be retried", () => {
    expect(publicFailure(err(500)).kind).toBe("error")
    expect(publicFailure({ code: "ERR_NETWORK" }).kind).toBe("error")
  })
})

describe("the dashboard layout of a stored page", () => {
  it("orders widgets top to bottom, then left to right, and keeps each width within the grid (a missing one is full width)", () => {
    const out = storedLayout([{ id: "b", x: 6, y: 0, w: 6 }, { id: "a", x: 0, y: 0, w: 99 }, { id: "c", x: 0, y: 3 }])
    expect(out.map((w) => w.id)).toEqual(["a", "b", "c"])
    expect(out.map((w) => w.span)).toEqual([12, 6, 12])
  })
})
