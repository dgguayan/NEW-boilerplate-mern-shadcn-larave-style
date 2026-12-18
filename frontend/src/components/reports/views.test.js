import { describe, expect, it } from "vitest"

import { VIEWS as SERVER } from "../../../../backend/services/reports/views.js"
import { cardConfig, cardSaveBlock } from "./builder.js"
import { cardBody } from "./params.js"
import { configView, drawing, isAsOfView, isListView, viewDef, viewFor, viewLossNote, VIEWS } from "./views.jsx"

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
