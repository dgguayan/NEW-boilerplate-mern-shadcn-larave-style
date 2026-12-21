import { describe, expect, it } from "vitest"

import { currencyOf, readCard } from "./readCard.js"
import { VIEWS } from "./views.jsx"

const month = (value, label, extra) => ({ keys: { date: { value, label } }, ...extra })
const EUR_FIRST = { currency: "EUR", currencies: ["EUR", "USD"] }

// One payload per special report, shaped as the server sends it, with two currencies of different size where it holds money.
// `byCurrency` deliberately holds another figure than `value` where the server's does (a project budget's holds budgets).
const PAYLOADS = {
  revenueSummary: {
    rows: [month("2026-10-01", "Oct 2026", { invoiced: 900, collected: 400, outstanding: 700, value: 400 }), month("2026-11-01", "Nov 2026", { invoiced: 300, collected: 500, outstanding: 500, value: 500 })],
    totals: { value: 900, invoiced: 1200, collected: 900, outstanding: 500, byCurrency: { EUR: 900, USD: 70 } },
    topClients: [{ client: { id: "a", name: "Acme" }, revenue: 600 }, { client: { id: "b", name: "Bolt" }, revenue: 300 }],
    topLifetime: [{ client: { id: "a", name: "Acme" }, revenue: 4000 }],
    meta: { ...EUR_FIRST, interval: "month" },
  },
  pipelineFunnel: {
    rows: [{ stage: "lead", label: "Lead", count: 5, value: 800, values: { EUR: 800, USD: 20 } }, { stage: "won", label: "Won", count: 2, value: 300, values: { EUR: 300 } }],
    totals: { value: 1100, deals: 7, winRate: 40, avgCycleDays: 12, avgDealValue: 150, avgDealValueByCurrency: { EUR: 150 } },
    lostReasons: [{ reason: "Price", count: 3 }, { reason: "No reason given", count: 1 }],
    meta: EUR_FIRST,
  },
  clientLifecycle: {
    rows: [month("2026-11-01", "Nov 2026", { new: 4, churned: 1, reactivated: 2, net: 3, value: 3 })],
    totals: { new: 4, churned: 1, reactivated: 2, net: 3, value: 3 }, meta: { interval: "month", historyStart: "2026-01-01" },
  },
  clientHealth: {
    rows: [{ band: "risk", label: "At risk", count: 2, value: 2 }], totals: { value: 9, clients: 9, atRisk: 2, noContact: 1 },
    atRisk: [{ client: { id: "a", name: "Acme" }, score: 20, ownerName: "Ann" }, { client: { id: "b", name: "Bolt" }, score: 30, ownerName: null }],
    noContact: [{ client: { id: "a", name: "Acme" }, lastContactAt: null, days: null }], meta: { noContactDays: 30 },
  },
  projectBudget: {
    rows: [{ project: { id: "p", title: "Site" }, client: { id: "a", name: "Acme" }, currency: "EUR", budget: 5000, spent: 1000, usedPct: 20, invoiced: 400, label: "Site", value: 1000, values: { EUR: 1000 }, count: 1 }],
    totals: { value: 1000, budget: 5000, spent: 1000, projects: 1, byCurrency: { EUR: 5000, USD: 3000 } }, meta: EUR_FIRST,
  },
  teamWorkload: {
    rows: [{ user: { id: "u", name: "Ann" }, label: "Ann", open: 3, overdue: 1, blocked: 1, completed: 6, value: 3, count: 3 }],
    totals: { value: 3, open: 3, overdue: 1, blocked: 1, completed: 6 }, meta: {},
  },
  calendar: {
    rows: [{ week: "2026-11-02", label: "Week of Nov 2", value: 8, count: 8 }], totals: { value: 8, events: 8 },
    meta: { perWeekday: [{ weekday: 1, count: 5 }, { weekday: 2, count: 3 }], perCategory: [{ name: "Call", count: 8 }], resources: [{ id: "r", name: "Room", utilization: 0.456 }] },
  },
  projects: {
    rows: [{ keys: { status: { value: "active", label: "Active" } }, value: 6 }, { keys: { status: { value: "archived", label: "Archived" } }, value: 2 }],
    totals: { value: 8 }, meta: { measure: "count", format: "number", dims: ["status"] },
  },
  // Specials drawn with no view of their own.
  forecast: { rows: [{ month: "2026-12-01", label: "Dec 2026", values: { EUR: 250, USD: 30 }, value: 250, count: 2 }], totals: { value: 250, byCurrency: { EUR: 250, USD: 30 } }, meta: EUR_FIRST },
  invoiceAgeing: { rows: [{ bucket: "1-30", label: "1-30 days", value: 90, values: { EUR: 90, USD: 4 }, count: 1 }], totals: { value: 90, byCurrency: { EUR: 90, USD: 4 } }, meta: EUR_FIRST },
  docShares: { rows: [{ key: "active", label: "Active", value: 3, count: 3 }, { key: "revoked", label: "Revoked", value: 1, count: 1 }], totals: { value: 4, active: 3, expired: 0, revoked: 1 }, meta: {} },
}

// What each view reads out of its payload: [kind, unit, currency, series labels, the first series' values (or the list's names)].
const EXPECTED = {
  "revenue.collectedVsInvoiced": ["chart", "money", "EUR", ["Invoiced", "Collected"], [900, 300]],
  "revenue.outstanding": ["chart", "money", "EUR", ["Outstanding"], [700, 500]],
  "revenue.topClients": ["list", "money", "EUR", [], ["Acme", "Bolt"]],
  "revenue.topLifetime": ["list", "money", "EUR", [], ["Acme"]],
  "pipeline.funnel": ["chart", "number", "EUR", ["Pipeline funnel"], [5, 2]],
  "pipeline.lostReasons": ["chart", "number", "EUR", ["Lost reasons"], [3, 1]],
  "clients.lifecycle": ["chart", "number", null, ["New", "Churned", "Reactivated", "Net change"], [4]],
  "clients.atRisk": ["list", "number", null, [], ["Acme", "Bolt"]],
  "clients.noContact": ["list", "number", null, [], ["Acme"]],
  "projects.budget": ["list", "money", "EUR", [], ["Acme"]],
  "teams.workload": ["list", "number", null, [], ["Ann"]],
  "calendar.weekday": ["chart", "number", null, ["Events by weekday"], [5, 3]],
  "calendar.category": ["chart", "number", null, ["Events by category"], [8]],
  "calendar.resources": ["chart", "percent", null, ["Resource use"], [46]],
  "projects.byStatus": ["chart", "number", null, ["Projects by status"], [6, 2]],
  "projects.byCategory": ["chart", "number", null, ["Projects by category"], [6, 2]],
  "projects.overdue": ["table", "number", null, ["Overdue projects"], [6, 2]],
}

const firstValues = (card) => (card.kind === "list" ? card.rows.map((r) => r.client?.name ?? r.label) : card.rows.map((r) => r[card.series[0].key]))

describe("every special report is read the same way live and stored", () => {
  it("covers every view", () => expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(VIEWS).sort()))
  for (const [view, [kind, unit, currency, series, values]] of Object.entries(EXPECTED)) {
    it(view, () => {
      const result = PAYLOADS[VIEWS[view].dataset]
      for (const stored of [false, true]) {
        const card = readCard(result, { view, stored })
        expect([stored, card.kind, card.unit, card.series.map((s) => s.label), firstValues(card)]).toEqual([stored, kind, unit, series, values])
        // A count has no currency; a stored card says so, a live one keeps the report's own for its notes.
        expect(card.currency).toBe(stored && unit !== "money" ? null : currency)
        expect(card.empty).toBe(false)
      }
      const copy = readCard(result, { view, stored: true, currency: "USD" })
      expect([copy.currency, copy.choices]).toEqual([unit === "money" ? "EUR" : null, []]) // only one currency was kept
      expect(copy.others).toEqual(unit === "money" ? ["USD"] : [])
    })
  }
  for (const [key, unit, currency, value] of [["forecast", "money", "EUR", 250], ["invoiceAgeing", "money", "EUR", 90], ["docShares", "number", null, 3]]) {
    it(`${key}, which has no view`, () => {
      for (const stored of [false, true]) {
        const card = readCard(PAYLOADS[key], { title: "T", stored })
        expect([card.unit, card.currency, card.rows[0].value, card.series]).toEqual([unit, currency, value, [{ key: "value", label: "T" }]])
      }
    })
  }
  it("a special report as one number prints its own total, not the totals by currency", () => {
    const headline = (key, stored) => readCard(PAYLOADS[key], { title: "T", chart: "number", stored }).headline
    for (const stored of [false, true]) {
      expect(headline("projectBudget", stored)).toBe("€1,000.00")
      expect(headline("revenueSummary", stored)).toBe("€900.00")
      expect(headline("forecast", stored)).toBe("€250.00")
      expect(headline("docShares", stored)).toBe("4")
    }
  })
})

describe("plain results", () => {
  const plain = (format, rows, totals, extra) => ({ rows, totals, meta: { measure: "x", format, dims: ["status"], ...extra } })
  const row = (value, n, currency) => ({ keys: { status: { value, label: value } }, value: n, ...(currency && { currency }) })
  const money = plain("money", [row("paid", 1000, "USD"), row("open", 200, "USD"), row("paid", 50, "EUR")], { value: 1200, byCurrency: { USD: 1200, EUR: 50 } }, { currencies: ["USD", "EUR"] })
  it("money: one currency at a time, the picked one's own amounts", () => {
    for (const stored of [false, true]) {
      expect(readCard(money, { title: "T", stored })).toMatchObject({ unit: "money", currency: "USD", choices: ["USD", "EUR"], rows: [{ value: 1000 }, { value: 200 }] })
      expect(readCard(money, { title: "T", stored, currency: "EUR" })).toMatchObject({ currency: "EUR", rows: [{ value: 50 }] })
    }
  })
  it("money as a number: a stored copy reads the picked currency's total; a live card was asked again for it", () => {
    expect(readCard(money, { chart: "number", stored: true, currency: "EUR" }).headline).toBe("€50.00")
    expect(readCard(plain("money", [row("paid", 50, "EUR")], { value: 50, byCurrency: { EUR: 50 } }, { currencies: ["EUR"] }), { chart: "number", currency: "EUR" }).headline).toBe("€50.00")
  })
  it("a stored copy never shows a currency it does not hold", () => {
    expect(readCard(money, { title: "T", stored: true, currency: "GBP" }).currency).toBe("USD")
  })
  it("rows without a currency are left out once there is one to pick", () => {
    const mixed = { ...money, rows: [...money.rows, row("draft", 999)] }
    expect(readCard(mixed, { title: "T", stored: true, currency: "EUR" }).rows.map((r) => r.value)).toEqual([50])
  })
  it("when only one currency's rows survived a cut, that one is shown", () => {
    expect(readCard({ ...money, rows: [row("paid", 4, "EUR")] }, { title: "T", stored: true })).toMatchObject({ currency: "EUR", rows: [{ value: 4 }] })
  })
  it("counts and percents have no currency to pick", () => {
    const counts = readCard(plain("number", [row("a", 3)], { value: 3 }), { title: "T", chart: "number" })
    expect([counts.unit, counts.choices, counts.currency, counts.headline]).toEqual(["number", [], null, "3"])
    expect(readCard(plain("percent", [row("a", 12.5)], { value: 12.5 }), { chart: "number", stored: true }).headline).toBe("12.5%")
  })
  it("compares a single series only, and reads zeros as empty", () => {
    expect(readCard(plain("number", [{ ...row("a", 3), previous: 2 }], {}), { title: "T" }).compared).toBe(true)
    expect(readCard(plain("number", [row("a", 0)], {}), { title: "T" }).empty).toBe(true)
    expect(readCard(null, { view: "clients.atRisk" })).toMatchObject({ rows: [], empty: true })
  })
  it("the currency: the one asked for, else the report's own, else the first it lists", () => {
    expect([currencyOf({ currency: "USD", currencies: ["EUR"] }, "GBP"), currencyOf({ currency: "USD" }), currencyOf({ currencies: ["EUR"] }), currencyOf({}), currencyOf()]).toEqual(["GBP", "USD", "EUR", null, null])
  })
})
