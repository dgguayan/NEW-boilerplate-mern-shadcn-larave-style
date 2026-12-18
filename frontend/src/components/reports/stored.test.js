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
    expect(storedCard({ chart: "bar", title: "T", result }).others).toEqual([])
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

// ---- each currency keeps its own amount (fix round 1)
const eachView = (await import("./views.jsx"))
describe("the picked currency prints its own amount", () => {
  const amounts = (card) => card.rows.map((r) => r.value)
  it("a number reads totals.byCurrency, not the first currency", () => {
    const result = { rows: [], totals: { value: 1000, byCurrency: { USD: 1000, EUR: 50 } }, meta: { measure: "collected", format: "money", currency: "USD", currencies: ["USD", "EUR"] } }
    const usd = storedCard({ chart: "number", title: "T", result })
    const eur = storedCard({ chart: "number", title: "T", result, currency: "EUR" })
    expect(storedCurrencies(usd)).toEqual(["USD", "EUR"])
    expect(usd.headline).toBe("$1,000.00")
    expect(eur.headline).toBe("€50.00")
  })
  it("starts on the biggest currency (the first listed), not on whichever the totals list first", () => {
    const result = { rows: [], totals: { value: 1000, byCurrency: { EUR: 50, USD: 1000 } }, meta: { measure: "collected", format: "money", currencies: ["USD", "EUR"] } }
    const card = storedCard({ chart: "number", title: "T", result })
    expect(card.currency).toBe("USD")
    expect(card.headline).toBe("$1,000.00")
  })
  it("a plain chart and two groupings filter rows by currency", () => {
    const grouped = (label, split, value, currency) => ({ keys: { date: { value: label, label }, status: { value: split, label: split } }, value, currency })
    const result = money([grouped("Jan", "paid", 100, "USD"), grouped("Jan", "open", 40, "USD"), grouped("Jan", "paid", 7, "EUR"), grouped("Jan", "open", 3, "EUR")], { dims: ["date", "status"] })
    const eur = storedCard({ chart: "stackedBar", title: "T", result, currency: "EUR" })
    expect(eur.rows).toHaveLength(1)
    expect(eur.rows[0].paid).toBe(7)
    expect(eur.rows[0].open).toBe(3)
    expect(storedCard({ chart: "bar", title: "T", result: money([row("Jan", 100, "USD"), row("Jan", 9, "EUR")]), currency: "EUR" }).rows.map((r) => r.value)).toEqual([9])
  })
  it("a special report holds one currency: no picker, its own meta.currency, and 'Also in' as text", () => {
    const result = { rows: [], totals: {}, meta: { currency: "USD", currencies: ["USD", "EUR"] }, topClients: [{ client: { name: "Acme" }, revenue: 1000 }] }
    const card = storedCard({ view: "revenue.topClients", result, currency: "EUR" })
    expect(storedCurrencies(card)).toEqual([])
    expect(card.currency).toBe("USD")
    expect(card.others).toEqual(["EUR"])
  })
  it("a list whose rows carry currencies keeps only the picked one", () => {
    const rows = [{ keys: {}, value: 1000, currency: "USD", label: "a" }, { keys: {}, value: 50, currency: "EUR", label: "b" }]
    const card = storedCard({ view: "revenue.topClients", result: { rows: [], totals: {}, meta: { currency: "USD", currencies: ["USD", "EUR"] }, topClients: rows.map((r) => ({ client: { name: r.label }, revenue: r.value, currency: r.currency })) }, currency: "EUR" })
    expect(card.rows.map((r) => r.revenue)).toEqual([50])
  })
  it("every view and every money shape: a picker is offered only when both currencies are held, and the amounts differ per currency", () => {
    const keys = Object.keys(eachView.VIEWS || {})
    for (const key of keys) {
      const rowOf = (currency, value) => ({ keys: { date: { value: "Jan", label: "Jan" } }, value, currency, label: "x", key: "x", client: { name: "x" }, revenue: value, collected: value, outstanding: value, amount: value, total: value })
      const result = { rows: [rowOf("USD", 1000), rowOf("EUR", 50)], totals: {}, meta: { format: "money", currency: "USD", currencies: ["USD", "EUR"] } }
      const usd = storedCard({ view: key, title: "T", result, currency: "USD" })
      const eur = storedCard({ view: key, title: "T", result, currency: "EUR" })
      if (usd.kind === "chart" && usd.unit === "money") expect([key, amounts(usd), amounts(eur)]).toEqual([key, [1000], [50]])
      if (storedCurrencies(usd).length) expect(storedCurrencies(eur)).toEqual(["USD", "EUR"])
    }
  })
  it("never offers a picker when only one currency has rows", () => {
    const result = money([row("Jan", 100, "USD")], { currencies: ["USD", "EUR"] })
    const card = storedCard({ chart: "bar", title: "T", result })
    expect(storedCurrencies(card)).toEqual([])
    expect(card.others).toEqual(["EUR"])
  })
})

describe("stored cards follow the saved chart and grouping", () => {
  it("a funnel view saved as a bar is drawn as a bar", () => {
    const view = Object.keys(eachView.VIEWS || {}).find((k) => eachView.viewDef(k)?.chart === "funnel")
    if (!view) return
    const result = { rows: [{ keys: { stage: { value: "a", label: "A" } }, value: 3 }], totals: {}, meta: { dims: ["stage"] } }
    expect(storedCard({ view, chart: "bar", title: "T", result }).type).toBe("bar")
  })
  it("a view grouped another way does not keep its own first column", () => {
    const view = Object.keys(eachView.VIEWS || {}).find((k) => eachView.viewDef(k)?.firstColumn && eachView.viewDef(k)?.groupBy)
    if (!view) return
    const other = eachView.viewDef(view).groupBy.join() === "status" ? "priority" : "status"
    const result = { rows: [{ keys: { [other]: { value: "a", label: "A" } }, value: 3 }], totals: {}, meta: { dims: [other] } }
    expect(storedCard({ view, chart: "bar", title: "T", result }).firstColumn).not.toBe(eachView.viewDef(view).firstColumn)
  })
})

describe("small stored-card wording", () => {
  it("a shortened list with no rows says so", () => {
    const card = storedCard({ view: "revenue.topClients", result: { rows: [], totals: {}, rowsTruncated: true, meta: { currency: "USD" }, topClients: [] } })
    expect(card.kind).toBe("empty")
    expect(card.emptyText).toMatch(/shortened/)
  })
  it("an as-of card does not say 'as they are now'", () => {
    const card = storedCard({ view: "projects.byStatus", asOf: true, title: "T", result: { rows: [], totals: {}, meta: {} } })
    expect(card.description || "").not.toMatch(/as they are now/)
  })
})

// ---- fix round 2: the stored card says what the live card says, for every report and chart type
import { formatValue, pivot as livePivot } from "./format.js"
const CHARTS = ["bar", "stackedBar", "line", "area", "donut", "funnel", "table", "kpi"]
describe("a stored card shows what the live card shows", () => {
  // The live card re-runs the report for the picked currency; the stored one reads one payload holding what the live runs returned.
  const plainRow = (label, value, currency) => ({ keys: { date: { value: label, label } }, value, currency })
  const livePlain = (currency) => ({
    rows: [plainRow("Jan", currency === "USD" ? 10 : 7, currency), plainRow("Feb", currency === "USD" ? 20 : 9, currency)],
    totals: { value: currency === "USD" ? 30 : 16 },
    meta: { measure: "x", format: "money", dims: ["date"], interval: "month", currency, currencies: ["USD", "EUR"] },
  })
  const storedPlain = { rows: [...livePlain("USD").rows, ...livePlain("EUR").rows], totals: { value: 30, byCurrency: { USD: 30, EUR: 16 } }, meta: livePlain("USD").meta }
  for (const measure of ["collected", "invoiced", "outstanding", "amount", "budget", "spent"]) {
    for (const chart of CHARTS) {
      it(`${measure} as ${chart}: each currency equals its live run`, () => {
        for (const currency of ["USD", "EUR"]) {
          const live = livePlain(currency)
          const stored = storedCard({ chart, title: "T", result: { ...storedPlain, meta: { ...storedPlain.meta, measure } }, currency })
          expect(stored.currency).toBe(currency)
          if (chart === "kpi") expect(stored.headline).toBe(formatValue(live.totals.value, "money", currency))
          else expect(stored.rows.map((r) => r.value)).toEqual(livePivot(live, { currency }).rows.map((r) => r.value))
        }
      })
    }
  }
  // A special report stores one currency: totals.value is its own figure (spent), byCurrency is something else (budgets).
  const special = (extra = {}) => ({
    rows: [{ label: "P", value: 10, spent: 10, budget: 5000, currency: "USD", key: "p" }],
    totals: { value: 10, spent: 10, budget: 5000, byCurrency: { USD: 5000, EUR: 3000 } }, meta: { currency: "USD", currencies: ["USD", "EUR"] }, ...extra,
  })
  for (const key of Object.keys(eachView.VIEWS)) {
    for (const chart of CHARTS) {
      it(`special view ${key} saved as ${chart}: the headline, currency and rows are the live card’s`, () => {
        const result = special()
        const card = storedCard({ view: key, chart, title: "T", result })
        expect(card.currency === "USD" || card.currency === null).toBe(true)
        if (card.kind === "number") expect(card.headline).toBe(formatValue(10, card.unit, "USD"))
        if (card.kind === "chart" || card.kind === "table") expect(card.rows.every((r) => r.value !== 5000)).toBe(true)
        expect(storedCurrencies(card)).toEqual([])
      })
    }
  }
  it("project budget as a number prints spent, not the budget", () => {
    const card = storedCard({ chart: "kpi", title: "T", result: special() })
    expect(card.headline).toBe("$10.00")
  })
  it("rows without a currency are left out when a picker is shown", () => {
    const result = { ...storedPlain, rows: [...storedPlain.rows, { keys: { date: { value: "Mar", label: "Mar" } }, value: 999 }] }
    expect(storedCard({ chart: "bar", title: "T", result, currency: "EUR" }).rows.map((r) => r.value)).toEqual([7, 9])
  })
  it("when only one currency’s rows survive, that one is shown", () => {
    const result = { rows: [plainRow("Jan", 4, "EUR")], totals: {}, meta: { measure: "x", format: "money", dims: ["date"], currency: "USD", currencies: ["USD", "EUR"] } }
    const card = storedCard({ chart: "bar", title: "T", result })
    expect(card.currency).toBe("EUR")
    expect(card.rows.map((r) => r.value)).toEqual([4])
  })
  it("a view saved as a number shows the total a signed-in snapshot stores, and none when the totals are empty", () => {
    const view = "revenue.collectedVsInvoiced"
    expect(storedCard({ view, chart: "kpi", title: "T", result: { rows: [], totals: { value: 42 }, meta: { format: "number" } } }).headline).toBe("42")
    expect(storedCard({ view, chart: "kpi", title: "T", result: { rows: [], totals: {}, meta: { format: "number" } } }).kind).toBe("empty")
  })
})
