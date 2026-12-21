import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { VIEWS as SERVER } from "../../../../backend/services/reports/views.js"
import { cardConfig, cardSaveBlock } from "./builder.js"
import { pivot, tableOf } from "./format.js"
import { cardBody } from "./params.js"
import { configView, drawing, isAsOfView, isListView, viewDef, viewDefaults, viewFor, viewLossNote, viewNeeds, VIEWS } from "./views.jsx"

describe("the registry", () => {
  it("gives every view a title and something that makes it differ: rows, columns, a series, a value key, or the as-of date", () => {
    for (const [key, view] of Object.entries(VIEWS)) {
      expect(view.title, key).toBeTruthy()
      expect(Boolean(view.rowsOf || view.columns || view.series || view.valueKey || view.asOf), key).toBe(true)
      expect(view.dataset, key).toBeTruthy()
      if (view.kind === "list") {
        expect(view.columns.length, key).toBeGreaterThan(0)
        expect(typeof view.rowKey, key).toBe("function")
        for (const column of view.columns) expect(typeof column.csv, `${key} ${column.header}`).toBe("function")
      } else {
        expect(view.chart, key).toBeTruthy()
        expect(view.allowTypes, key).toContain(view.chart === "table" ? "bar" : view.chart)
      }
    }
  })

  it("matches the list the backend accepts: the same keys, the same report for each, and the same “as of now” views", () => {
    expect(Object.keys(VIEWS).sort()).toEqual(Object.keys(SERVER).sort())
    for (const [key, view] of Object.entries(VIEWS)) {
      expect(view.dataset, key).toBe(SERVER[key].dataset)
      expect(Boolean(view.asOf), key).toBe(Boolean(SERVER[key].asOf))
      expect(Boolean(view.special), key).toBe(!SERVER[key].asOf) // every view but the as-of ones sits on a special report
    }
  })

  it("draws a list from exactly the lists the server keeps for it", () => {
    for (const [key, view] of Object.entries(VIEWS)) {
      if (!view.rowsOf) continue
      const kept = SERVER[key]
      // A result holding only what the server keeps for this view still gives rows...
      const result = { rows: [{ label: "A", key: "a", value: 1, user: { id: "1" }, project: { id: "1" } }], meta: {} }
      for (const list of kept.lists) result[list] = [{ client: { name: "A" }, reason: "R", count: 1, revenue: 2 }]
      for (const list of kept.meta) result.meta[list] = [{ weekday: 1, count: 1, name: "A", utilization: 0.5 }]
      expect(view.rowsOf(result).length, key).toBeGreaterThan(0)
      // ...and a result holding every other list gives none.
      const others = { rows: [], meta: {} }
      for (const [otherKey, other] of Object.entries(SERVER)) {
        if (otherKey === key) continue
        for (const list of other.lists) if (!kept.lists.includes(list)) others[list] = [{ client: { name: "A" }, reason: "R", count: 1 }]
        for (const list of other.meta) if (!kept.meta.includes(list)) others.meta[list] = [{ weekday: 1, count: 1, name: "A", utilization: 0.5 }]
      }
      expect(view.rowsOf(others), key).toEqual([])
    }
  })

  it("gives two views of one special report different rows from the same result", () => {
    const result = { rows: [], topClients: [{ client: { id: "1", name: "In range" }, revenue: 1 }], topLifetime: [{ client: { id: "2", name: "All time" }, revenue: 9 }], atRisk: [{ client: { id: "3", name: "Risky" } }], noContact: [{ client: { id: "4", name: "Silent" } }] }
    expect(VIEWS["revenue.topClients"].rowsOf(result)[0].client.name).toBe("In range")
    expect(VIEWS["revenue.topLifetime"].rowsOf(result)[0].client.name).toBe("All time")
    expect(VIEWS["clients.atRisk"].rowsOf(result)[0].client.name).toBe("Risky")
    expect(VIEWS["clients.noContact"].rowsOf(result)[0].client.name).toBe("Silent")
    const calendar = { meta: { perWeekday: [{ weekday: 2, count: 4 }], perCategory: [{ name: "Meetings", count: 3 }], resources: [{ name: "Boardroom", utilization: 0.456 }] } }
    expect(VIEWS["calendar.weekday"].rowsOf(calendar)).toEqual([{ key: "2", label: "Tuesday", value: 4 }])
    expect(VIEWS["calendar.category"].rowsOf(calendar)).toEqual([{ key: "Meetings", label: "Meetings", value: 3 }])
    expect(VIEWS["calendar.resources"].rowsOf(calendar)).toEqual([{ key: "Boardroom", label: "Boardroom", value: 46 }])
    // The two revenue charts differ by series alone.
    expect(VIEWS["revenue.collectedVsInvoiced"].series.map((s) => s.key)).toEqual(["invoiced", "collected"])
    expect(VIEWS["revenue.outstanding"].series.map((s) => s.key)).toEqual(["outstanding"])
  })

  it("lays the public rows out too: no ids to key by, no names for lost reasons", () => {
    expect(VIEWS["revenue.topClients"].rowKey({ client: { name: "A" } }, 3)).toBe(3)
    expect(VIEWS["calendar.resources"].rowsOf({ meta: { resources: [{ name: "Room", utilization: 1 }] } })[0].key).toBe("Room")
    expect(VIEWS["pipeline.lostReasons"].rowsOf({ lostReasons: [{ count: 2 }] })[0].label).toBe("Hidden")
  })
})

describe("an unknown view", () => {
  it("falls back to the plain drawing with no crash", () => {
    for (const key of ["gone.view", "", undefined, null, 7, "toString", "__proto__"]) {
      expect(viewDef(key)).toBe(null)
      expect(isListView(key)).toBe(false)
      expect(isAsOfView(key)).toBe(false)
      expect(viewLossNote(key)).toBe("")
      expect(drawing(key, { title: "Own" })).toMatchObject({ title: "Own", series: undefined, rowsOf: undefined, special: undefined })
    }
    expect(configView({ dataset: "clients", view: "gone.view" })).toBe(undefined)
  })

  it("is not drawn on another report", () => {
    expect(viewFor("revenue.topClients", "revenueSummary")).toBeTruthy()
    expect(viewFor("revenue.topClients", "clients")).toBe(null)
    expect(configView({ dataset: "clients", view: "revenue.topClients" })).toBe(undefined)
    expect(configView({ dataset: "revenueSummary", view: "revenue.topClients" })).toBe("revenue.topClients")
  })
})

describe("drawing", () => {
  it("takes the view's drawing for what the card leaves out, and the card's own props over it", () => {
    expect(drawing("pipeline.funnel", {})).toMatchObject({ title: "Pipeline funnel", chart: "funnel", valueKey: "count", unit: "number", special: "pipelineFunnel" })
    expect(drawing("pipeline.funnel", { title: "Mine", chart: "bar", special: "other" })).toMatchObject({ title: "Mine", chart: "bar", special: "other", valueKey: "count" })
    expect(drawing("projects.byStatus", {}).special).toBe(undefined) // a dataset view: the card names its own query
  })
})

// The cards that could not be saved before, each as the tab builds it: the query it asks with, and its view.
const range = { preset: "last90" }
const special = (dataset, extra = {}) => ({ dataset, measure: "value", range, zone: "UTC", filters: {}, ...extra })
const NOW = { dateField: "_asOf", range: { preset: "today" }, zone: "UTC", filters: {} }
const CARDS = [
  ["Overview: Revenue vs invoiced", "revenue.collectedVsInvoiced", special("revenueSummary", { interval: "month" })],
  ["Revenue: Collected vs invoiced", "revenue.collectedVsInvoiced", special("revenueSummary", { interval: "month" })],
  ["Revenue: Outstanding at month end", "revenue.outstanding", special("revenueSummary", { interval: "month" })],
  ["Revenue: Top clients by revenue", "revenue.topClients", special("revenueSummary", { interval: "month" })],
  ["Revenue: Top clients, all time", "revenue.topLifetime", special("revenueSummary", { interval: "month" })],
  ["Pipeline: Pipeline funnel", "pipeline.funnel", special("pipelineFunnel")],
  ["Pipeline: Lost reasons", "pipeline.lostReasons", special("pipelineFunnel")],
  ["Clients: New, churned and reactivated", "clients.lifecycle", special("clientLifecycle", { interval: "month" })],
  ["Clients: Clients at risk", "clients.atRisk", special("clientHealth")],
  ["Clients: No recent contact", "clients.noContact", special("clientHealth", { filters: { noContactDays: 30 } })],
  ["Projects: Budget vs spent", "projects.budget", special("projectBudget")],
  ["Teams: Workload", "teams.workload", special("teamWorkload")],
  ["Calendar: Events by weekday", "calendar.weekday", special("calendar")],
  ["Calendar: Events by category", "calendar.category", special("calendar")],
  ["Calendar: Resource use", "calendar.resources", special("calendar")],
  ["Overview: Projects by status", "projects.byStatus", { dataset: "projects", measure: "count", groupBy: ["status"], ...NOW }],
  ["Projects: Projects by status", "projects.byStatus", { dataset: "projects", measure: "count", groupBy: ["status"], ...NOW }],
  ["Projects: Projects by category", "projects.byCategory", { dataset: "projects", measure: "count", groupBy: ["category"], ...NOW }],
  ["Projects: Overdue projects", "projects.overdue", { dataset: "projects", measure: "count", groupBy: ["client"], filters: { overdue: true }, ...NOW }],
]

describe("the save rule for the cards that were hidden", () => {
  it.each(CARDS)("%s can be saved and pinned", (_name, view, body) => {
    const draw = drawing(view, {})
    expect(cardSaveBlock({ body, rowsOf: draw.rowsOf, valueKey: draw.valueKey ?? "value", special: draw.special, series: draw.series, view })).toBe("")
    const { config } = cardConfig({ body, chart: "bar", view })
    expect(config.view).toBe(view)
    expect(JSON.stringify(config)).not.toContain("_asOf")
    expect(Object.keys(config.filters).every((key) => !key.startsWith("_"))).toBe(true)
  })

  it("still blocks the same cards when the view is missing or not theirs", () => {
    const [, view, body] = CARDS.find(([name]) => name === "Revenue: Top clients by revenue")
    const draw = drawing(view, {})
    expect(cardSaveBlock({ body, rowsOf: draw.rowsOf, special: draw.special })).toMatch(/custom columns/)
    expect(cardSaveBlock({ body, rowsOf: draw.rowsOf, special: draw.special, view: "gone.view" })).toMatch(/custom columns/)
    expect(cardSaveBlock({ body: { ...body, dataset: "clients" }, rowsOf: draw.rowsOf, view })).toMatch(/custom columns/)
    expect(cardConfig({ body, chart: "bar", view: "gone.view" }).config.view).toBe(undefined)
  })

  it("lets only the one hidden date through, and only for an as-of view with its fixed range", () => {
    const body = { dataset: "projects", measure: "count", groupBy: ["status"], ...NOW }
    expect(cardSaveBlock({ body, view: "projects.byStatus" })).toBe("")
    expect(cardSaveBlock({ body })).toMatch(/as of now/)
    expect(cardSaveBlock({ body: { ...body, range: { preset: "last30" } }, view: "projects.byStatus" })).toMatch(/as of now/)
    expect(cardSaveBlock({ body: { ...body, filters: { _x: "1" } }, view: "projects.byStatus" })).toMatch(/as of now/)
    expect(cardSaveBlock({ body: { ...body, groupBy: ["_x"] }, view: "projects.byStatus" })).toMatch(/as of now/)
  })

  it("saves an as-of card with no date field, interval or comparison, and a fixed range", () => {
    const body = { dataset: "projects", measure: "count", groupBy: ["status"], ...NOW, compare: "previous", interval: "month" }
    expect(cardConfig({ body, chart: "donut", view: "projects.byStatus" })).toEqual({
      config: { dataset: "projects", measure: "count", groupBy: ["status"], range: { preset: "today" }, filters: {}, view: "projects.byStatus" },
      chart: "donut",
    })
  })

  it("asks the server the same question a tab does", () => {
    const base = { range, zone: "UTC", filters: {} }
    expect(cardBody({ special: "revenueSummary", query: { interval: "month" }, base })).toMatchObject({ dataset: "revenueSummary", measure: "value", interval: "month" })
  })
})

// ---------------------------------------------------------------- what a card reads must be what the server shares

// A result that notes every field read from it, so a view that reads something the server does not share is caught here
// rather than drawn wrongly on a shared page (a footer that reads a date the share dropped, for one).
function watched(shape, reads, path = "") {
  return new Proxy(shape, {
    get(target, name) {
      if (typeof name !== "string") return target[name]
      const next = path ? `${path}.${name}` : name
      reads.add(next)
      const value = target[name]
      return value && typeof value === "object" ? watched(value, reads, next) : value
    },
  })
}
const ROW = (fields) => Object.fromEntries(fields.map((f) => [f, f === "keys" ? { date: { value: "2026-01-01", label: "Jan" } } : f === "project" || f === "client" ? { id: "1", name: "A", title: "A" } : f === "availability" ? "available" : 1]))
// A result holding exactly what the server shares for a view.
function sharedResult(key) {
  const spec = SERVER[key]
  const result = { rows: [ROW(spec.rows)], totals: {}, truncated: true, rowsTruncated: false, meta: {} }
  for (const list of spec.lists) result[list] = [{ client: { name: "A" }, reason: "R", count: 1, revenue: 2, score: 3, ownerName: "O", lastContactAt: "2026-03-01", days: 4 }]
  for (const name of spec.meta) result.meta[name] = ["perWeekday", "perCategory", "resources"].includes(name) ? [{ weekday: 1, name: "A", count: 1, utilization: 0.5 }] : name === "historyStart" ? "2026-01-01" : name === "currencies" || name === "dims" ? ["USD"] : "USD"
  return result
}

const ROW_LISTS = ["projects.budget", "teams.workload"] // lists drawn from the result's own rows, not from an extra list

describe("what each view reads is what the server shares for it", () => {
  const reading = (key) => {
    const view = VIEWS[key]
    const reads = new Set()
    const result = watched(sharedResult(key), reads)
    const rowReads = new Set()
    if (view.rowsOf) {
      const rows = view.rowsOf(result)
      for (const row of rows) for (const column of view.columns || []) {
        const seen = watched(row, rowReads)
        column.cell(seen, { currency: "USD", meta: {} })
        column.csv(watched(row, rowReads), { currency: "USD", meta: {} })
      }
    }
    view.footer?.(result)
    return { reads, rowReads }
  }

  for (const key of Object.keys(VIEWS)) {
    it(`${key}: reads no result field, meta key or row field the share drops`, () => {
      const spec = SERVER[key]
      const { reads, rowReads } = reading(key)
      const top = [...reads].filter((r) => !r.includes(".")).sort()
      const allowed = ["rows", "truncated", "rowsTruncated", "meta", ...(spec.totals.length ? ["totals"] : []), ...spec.lists]
      for (const name of top) expect(allowed, `${key} reads result.${name}`).toContain(name)
      for (const name of [...reads].filter((r) => r.startsWith("totals.")).map((r) => r.split(".")[1])) expect(spec.totals, `${key} reads totals.${name}`).toContain(name)
      for (const name of [...reads].filter((r) => r.startsWith("meta.")).map((r) => r.split(".")[1])) expect(spec.meta, `${key} reads meta.${name}`).toContain(name)
      // A list that draws the result's rows themselves reads only the row fields the share keeps. `drill` is the one
      // field it may ask for and not get: a link is private, and the row is drawn as plain text without it.
      if (ROW_LISTS.includes(key)) {
        for (const field of [...rowReads].map((r) => r.split(".")[0]).filter((f) => f !== "drill")) expect(spec.rows, `${key} reads row.${field}`).toContain(field)
      }
    })
  }

  it("keeps every series, value key and as-of value on a row field the share keeps", () => {
    for (const [key, view] of Object.entries(VIEWS)) {
      if (view.kind === "list" || (view.rowsOf && !ROW_LISTS.includes(key))) continue // a lifted list has its own fields
      const spec = SERVER[key]
      for (const s of view.series || []) expect(spec.rows, `${key} series ${s.key}`).toContain(s.key)
      if (view.valueKey) expect(spec.rows, `${key} valueKey`).toContain(view.valueKey)
      if (view.asOf) expect(spec.rows).toContain("value")
    }
  })

  it("shows the “no history” note only when the share really has no history start", () => {
    const note = VIEWS["clients.lifecycle"].footer
    expect(JSON.stringify(note(sharedResult("clients.lifecycle")))).toMatch(/start on/)
    expect(JSON.stringify(note({ meta: { historyStart: null } }))).toMatch(/No status changes/)
  })
})

describe("a view's first column follows its own grouping", () => {
  it("is used only while the card is grouped the way the view is", () => {
    expect(drawing("projects.overdue", { groupBy: ["client"] }).firstColumn).toBe("Client")
    expect(drawing("projects.overdue", {}).firstColumn).toBe("Client")
    expect(drawing("projects.overdue", { groupBy: ["status"] }).firstColumn).toBe(undefined)
    expect(drawing("projects.overdue", { groupBy: [] }).firstColumn).toBe(undefined)
    expect(drawing("projects.overdue", { groupBy: ["status"], firstColumn: "Mine" }).firstColumn).toBe("Mine")
  })
})

describe("filters a view cannot do without", () => {
  it("names them, so the chip for one cannot be cleared", () => {
    expect(viewNeeds("projects.overdue")).toEqual(["overdue"])
    expect(viewNeeds("clients.noContact")).toEqual([])
    expect(viewNeeds("gone.view")).toEqual([])
    expect(viewNeeds(undefined)).toEqual([])
  })
})

// ---------------------------------------------------------------- fix round 2: money on shared as-of reports and lists

describe("an as-of report on a money measure, as a share carries it", () => {
  const meta = { format: "money", dims: ["status"], currency: "USD", currencies: ["USD", "EUR"] }
  const active = (currency, value, extra = {}) => ({ keys: { status: { value: "~0", label: "Active" }, ...extra }, value, currency })
  it("keeps euros apart from dollars with one grouping", () => {
    const result = { rows: [active("USD", 100), active("EUR", 50)], meta }
    expect(tableOf(result, { currency: "USD" }).rows.map((r) => r.value)).toEqual([100])
    expect(tableOf(result, { currency: "EUR" }).rows.map((r) => r.value)).toEqual([50])
    expect(pivot(result, { currency: "EUR" }).rows.map((r) => r.value)).toEqual([50])
  })
  it("never adds them with two groupings", () => {
    const cat = { category: { value: "~0", label: "Design" } }
    const result = { rows: [active("USD", 100, cat), active("EUR", 50, cat), active("USD", 7, { category: { value: "~1", label: "Dev" } })], meta: { ...meta, dims: ["status", "category"] } }
    const usd = pivot(result, { currency: "USD" })
    expect(usd.rows).toHaveLength(1)
    expect(usd.rows[0].value).toBe(107)
    expect(pivot(result, { currency: "EUR" }).rows[0].value).toBe(50)
  })
  it("is covered by what the server shares for every as-of view and for the lists that print money", () => {
    for (const [key, view] of Object.entries(VIEWS)) {
      if (view.asOf) {
        expect(SERVER[key].rows, key).toContain("currency")
        expect(SERVER[key].meta, key).toEqual(expect.arrayContaining(["currency", "currencies", "format", "dims"]))
      }
    }
    // ReportList itself reads meta.currency and meta.currencies ("Also in EUR"): a list that prints money keeps both.
    for (const key of ["revenue.topClients", "revenue.topLifetime", "projects.budget"]) expect(SERVER[key].meta, key).toEqual(expect.arrayContaining(["currency", "currencies"]))
    for (const key of ["clients.atRisk", "clients.noContact", "teams.workload", "pipeline.lostReasons"]) expect(SERVER[key].meta, key).not.toContain("currencies")
  })
  it("has no other view whose measure the builder can switch: the rest sit on special reports with a fixed measure", () => {
    for (const [key, view] of Object.entries(VIEWS)) if (!view.asOf) expect(view.special, key).toBe(true)
  })
})

describe("a default a view falls back on", () => {
  it("is named for “No recent contact”, the way the server has it", () => {
    expect(viewDefaults("clients.noContact")).toEqual({ noContactDays: 30 })
    expect(viewDefaults("revenue.topClients")).toEqual({})
    expect(viewDefaults("gone.view")).toEqual({})
  })
})

describe("a list that was cut says how much of it is shown", () => {
  const shown = (key, result) => renderToStaticMarkup(createElement("div", null, VIEWS[key].footer(result)))
  const people = (n) => Array.from({ length: n }, (_, i) => ({ client: { name: `C${i}` } }))
  it("at risk and no contact count what is drawn, and the whole", () => {
    expect(shown("clients.atRisk", { atRisk: people(20), totals: { atRisk: 35 } })).toContain("Showing 20 of 35.")
    expect(shown("clients.noContact", { noContact: people(50), totals: { noContact: 51 } })).toContain("Showing 50 of 51.")
  })
  it("a whole list, and a copy stored before the totals were kept, say nothing", () => {
    expect(shown("clients.atRisk", { atRisk: people(5), totals: { atRisk: 5 } })).not.toContain("Showing")
    expect(shown("clients.atRisk", { atRisk: people(20) })).not.toContain("Showing")
  })
})
