import { describe, expect, it } from "vitest"

import {
  appendWidget, cardConfig, dateFieldLabel, describeFilter, describeFilterParts, filterOptions, noteDay, pinChoices, settleDelay, unknownName, cardSaveBlock, changeDraft, chartOptions, configToDraft, datasetGroups, emptyDraft, hintFor, isMoneyDraft,
  placeNotes, queryOf, sameDraft, visibilityNote, widgetsForSave,
} from "./builder.js"

const catalog = {
  seesMoney: true,
  datasets: [
    {
      key: "deals", label: "Deals", module: "clients", kind: "dataset", dateFields: ["createdAt", "closedAt"], defaultDateField: "createdAt",
      dimensions: [{ key: "stage", label: "Stage", kind: "enum" }, { key: "owner", label: "Owner", kind: "ref" }, { key: "client", label: "Client", kind: "ref" }],
      measures: [{ key: "count", label: "Deals", format: "number", money: false }, { key: "value", label: "Deal value", format: "money", money: true }],
      filters: [
        { key: "stage", label: "Stage", kind: "enum", options: [{ value: "lead", label: "Lead" }, { value: "won", label: "Won" }] },
        { key: "owner", label: "Owner", kind: "reference", ref: "User" },
        { key: "client", label: "Client", kind: "reference", ref: "Client" },
        { key: "currency", label: "Currency", kind: "enum", options: [{ value: "USD", label: "USD" }], moneyOnly: true },
      ],
    },
    {
      key: "projects", label: "Projects", module: "projects", kind: "dataset", dateFields: ["createdAt"], defaultDateField: "createdAt",
      dimensions: [{ key: "status", label: "Status", kind: "enum" }],
      measures: [{ key: "count", label: "Projects", format: "number", money: false }],
      filters: [{ key: "overdue", label: "Overdue", kind: "flag" }, { key: "client", label: "Client", kind: "reference", ref: "Client" }],
    },
    { key: "forecast", label: "Forecast", module: "clients", kind: "special", dateFields: [], defaultDateField: null, dimensions: [], measures: [] },
  ],
}
const noMoney = { seesMoney: false, datasets: [catalog.datasets[1]] }

describe("datasetGroups", () => {
  it("groups by module in catalog order and keeps specials apart from datasets", () => {
    const groups = datasetGroups(catalog)
    expect(groups.map((g) => g.module)).toEqual(["clients", "projects"])
    expect(groups[0].items.map((i) => i.key)).toEqual(["deals", "forecast"])
  })
  it("offers nothing the catalog does not list", () => {
    expect(datasetGroups(noMoney).flatMap((g) => g.items.map((i) => i.key))).toEqual(["projects"])
  })
})

describe("changeDraft", () => {
  it("picks the date field, and the single measure when there is only one", () => {
    const draft = changeDraft(catalog, emptyDraft(), { dataset: "projects" })
    expect(draft).toMatchObject({ dataset: "projects", measure: "count", dateField: "createdAt", groupBy: [], interval: "" })
  })
  it("leaves the measure empty when there is a choice", () => {
    expect(changeDraft(catalog, emptyDraft(), { dataset: "deals" }).measure).toBe("")
  })
  it("resets everything that depended on the old dataset", () => {
    let draft = changeDraft(catalog, emptyDraft(), { dataset: "deals" })
    draft = changeDraft(catalog, draft, { measure: "value", groupBy: ["stage", "owner"], interval: "month", dateField: "closedAt", filters: { owner: "u1" }, chart: "stackedBar" })
    expect(draft).toMatchObject({ measure: "value", groupBy: ["stage", "owner"], interval: "month", dateField: "closedAt", filters: { owner: "u1" }, chart: "stackedBar" })
    const next = changeDraft(catalog, draft, { dataset: "projects" })
    expect(next).toMatchObject({ dataset: "projects", measure: "count", groupBy: [], interval: "", dateField: "createdAt", filters: {} })
    expect(next.chart).toBe("kpi")
  })
  it("drops a group that the dataset cannot be grouped by, a repeat, and anything past two", () => {
    const base = changeDraft(catalog, emptyDraft(), { dataset: "deals", measure: "count" })
    expect(changeDraft(catalog, base, { groupBy: ["bogus", "stage"] }).groupBy).toEqual(["stage"])
    expect(changeDraft(catalog, base, { groupBy: ["stage", "stage"] }).groupBy).toEqual(["stage"])
    expect(changeDraft(catalog, base, { groupBy: ["stage", "owner", "client"] }).groupBy).toEqual(["stage", "owner"])
  })
  it("clears an interval when the dataset has no date field to bucket by", () => {
    const forecast = changeDraft(catalog, emptyDraft(), { dataset: "forecast", interval: "month", groupBy: ["stage"] })
    expect(forecast).toMatchObject({ measure: "value", interval: "", groupBy: [], dateField: "" })
  })
  it("drops empty filters, keeps one a curated card brought along, and forgets them all with a new dataset", () => {
    const base = changeDraft(catalog, emptyDraft(), { dataset: "deals", measure: "count" })
    const filtered = changeDraft(catalog, base, { filters: { owner: "u1", client: "", status: "completed" } })
    expect(filtered.filters).toEqual({ owner: "u1", status: "completed" })
    expect(changeDraft(catalog, filtered, { dataset: "projects" }).filters).toEqual({})
  })
  it("moves the chart to one that fits the grouping", () => {
    const base = changeDraft(catalog, emptyDraft(), { dataset: "deals", measure: "count" })
    expect(base.chart).toBe("kpi")
    expect(changeDraft(catalog, base, { groupBy: ["stage"] }).chart).toBe("bar")
    expect(changeDraft(catalog, base, { groupBy: ["stage"], chart: "donut" }).chart).toBe("donut")
    const timed = changeDraft(catalog, base, { groupBy: ["stage"], chart: "donut", interval: "week" })
    expect(timed.chart).toBe("line")
  })
  it("forgets an unknown dataset", () => {
    expect(changeDraft(noMoney, changeDraft(catalog, emptyDraft(), { dataset: "deals", measure: "value" }), {}).dataset).toBe("")
  })
})

describe("filters from the catalog", () => {
  const deals = (patch) => changeDraft(catalog, emptyDraft(), { dataset: "deals", measure: "count", ...patch })
  it("offers what the entry lists", () => {
    expect(filterOptions(catalog.datasets[0], deals({})).map((f) => f.key)).toEqual(["stage", "owner", "client"])
    expect(filterOptions(catalog.datasets[1], changeDraft(catalog, emptyDraft(), { dataset: "projects" })).map((f) => f.key)).toEqual(["overdue", "client"])
    expect(filterOptions(null, emptyDraft())).toEqual([])
  })
  it("offers a money-only filter only with a money measure, and clears it when the measure stops being money", () => {
    const money = deals({ measure: "value", filters: { currency: "USD", stage: "won" } })
    expect(filterOptions(catalog.datasets[0], money).map((f) => f.key)).toContain("currency")
    expect(money.filters).toEqual({ currency: "USD", stage: "won" })
    const count = changeDraft(catalog, money, { measure: "count" })
    expect(filterOptions(catalog.datasets[0], count).map((f) => f.key)).not.toContain("currency")
    expect(count.filters).toEqual({ stage: "won" })
  })
  it("keeps a flag as true and writes nothing for an unchecked one", () => {
    const base = changeDraft(catalog, emptyDraft(), { dataset: "projects" })
    expect(queryOf(catalog, changeDraft(catalog, base, { filters: { overdue: true } })).filters).toEqual({ overdue: true })
    expect(queryOf(catalog, changeDraft(catalog, base, { filters: { overdue: "" } })).filters).toEqual({})
  })
})

describe("describeFilter", () => {
  const entry = catalog.datasets[0]
  const names = { User: new Map([["u1", "Maria Santos"]]), Client: new Map([["c1", "Acme"]]), Team: new Map() }
  it("uses the catalog's labels, never the raw value", () => {
    expect(describeFilter(entry, "stage", "won", names)).toBe("Stage: Won")
    expect(describeFilter(entry, "owner", "u1", names)).toBe("Owner: Maria Santos")
    expect(describeFilter(catalog.datasets[1], "overdue", true, names)).toBe("Overdue: Yes")
  })
  it("names a person or client that is not in the loaded list neutrally", () => {
    expect(describeFilter(entry, "client", "6b24ed680aba027a53db2e90", names)).toBe("Client: Unknown client")
    expect(describeFilter(entry, "owner", "6b24ed680aba027a53db2e90", names)).toBe("Owner: Unknown owner")
    expect(unknownName("Assignee")).toBe("Unknown assignee")
  })
  it("keeps a label that contains a colon whole", () => {
    const odd = { filters: [{ key: "x", label: "Re: plan", kind: "flag" }] }
    expect(describeFilterParts(odd, "x", true, {})).toEqual({ label: "Re: plan", value: "Yes" })
  })
  it("tidies a key the entry does not list", () => {
    expect(describeFilter(entry, "noContactDays", 30, names)).toBe("No contact days: 30")
  })
})

describe("settleDelay", () => {
  it("waits 400 ms between previews, but not for the first one or when there is nothing to show", () => {
    expect(settleDelay("", '{"a":1}')).toBe(0)
    expect(settleDelay('{"a":1}', "")).toBe(0)
    expect(settleDelay('{"a":1}', '{"a":2}')).toBe(400)
  })
})

describe("pinChoices", () => {
  const list = [{ id: "a", name: "Full one", widgetCount: 24, isDefault: true }, { id: "b", name: "Roomy", widgetCount: 3 }]
  it("marks a full dashboard and starts on one with room", () => {
    const { options, initial } = pinChoices(list)
    expect(options).toEqual([{ id: "a", name: "Full one", full: true }, { id: "b", name: "Roomy", full: false }])
    expect(initial).toBe("b")
  })
  it("starts on the default when it has room, and on a new dashboard when all are full", () => {
    expect(pinChoices([{ id: "a", name: "A", widgetCount: 1, isDefault: true }, { id: "b", name: "B", widgetCount: 0 }]).initial).toBe("a")
    expect(pinChoices([list[0]]).initial).toBe("")
    expect(pinChoices([]).initial).toBe("")
  })
})

describe("chartOptions", () => {
  const ready = (patch) => changeDraft(catalog, emptyDraft(), { dataset: "deals", measure: "count", ...patch })
  it("offers totals as a number or table", () => expect(chartOptions(catalog, ready({}))).toEqual(["kpi", "table"]))
  it("offers parts of a whole for one grouping", () => expect(chartOptions(catalog, ready({ groupBy: ["stage"] }))).toEqual(["bar", "donut", "funnel", "table"]))
  it("offers stacking only for two groupings or a time series", () => {
    expect(chartOptions(catalog, ready({ groupBy: ["stage", "owner"] }))).toEqual(["stackedBar", "bar", "table"])
    expect(chartOptions(catalog, ready({ interval: "month" }))).toEqual(["line", "area", "bar", "table"])
    expect(chartOptions(catalog, ready({ interval: "month", groupBy: ["stage"] }))).toEqual(["line", "area", "bar", "stackedBar", "table"])
  })
})

describe("hintFor and queryOf", () => {
  it("says what is missing and sends nothing until the required steps are done", () => {
    expect(hintFor(catalog, emptyDraft())).toBe("Choose a dataset to see a preview.")
    expect(queryOf(catalog, emptyDraft())).toBeNull()
    const picked = changeDraft(catalog, emptyDraft(), { dataset: "deals" })
    expect(hintFor(catalog, picked)).toBe("Choose a measure to see a preview.")
    expect(queryOf(catalog, picked)).toBeNull()
  })
  it("builds the query the API takes", () => {
    const draft = changeDraft(catalog, emptyDraft({ preset: "last30" }), { dataset: "deals", measure: "value", groupBy: ["stage"], interval: "month", dateField: "closedAt", filters: { owner: "u1" }, compare: "previous" })
    expect(hintFor(catalog, draft)).toBe("")
    expect(queryOf(catalog, draft)).toEqual({
      dataset: "deals", measure: "value", groupBy: ["stage"], dateField: "closedAt", interval: "month", filters: { owner: "u1" }, range: { preset: "last30" }, compare: "previous",
    })
  })
  it("sends a special report with the measure the engine expects and nothing it cannot use", () => {
    const draft = changeDraft(catalog, emptyDraft(), { dataset: "forecast" })
    expect(queryOf(catalog, draft)).toEqual({ dataset: "forecast", measure: "value", filters: {}, range: { preset: "last90" } })
  })
  it("leaves out a date field the dataset does not have and an empty grouping", () => {
    const query = queryOf(catalog, changeDraft(catalog, emptyDraft(), { dataset: "projects" }))
    expect(query).toEqual({ dataset: "projects", measure: "count", groupBy: [], dateField: "createdAt", filters: {}, range: { preset: "last90" } })
  })
  it("flags a money measure", () => {
    expect(isMoneyDraft(catalog, changeDraft(catalog, emptyDraft(), { dataset: "deals", measure: "value" }))).toBe(true)
    expect(isMoneyDraft(catalog, changeDraft(catalog, emptyDraft(), { dataset: "deals", measure: "count" }))).toBe(false)
  })
})

describe("configToDraft", () => {
  it("reads a saved config back into the steps", () => {
    const config = { dataset: "deals", measure: "count", groupBy: ["stage"], dateField: "createdAt", interval: "week", filters: { owner: "u1" }, range: { from: "2026-01-01", to: "2026-02-01" } }
    expect(configToDraft(catalog, config, "line")).toMatchObject({ dataset: "deals", measure: "count", groupBy: ["stage"], interval: "week", chart: "line", range: { from: "2026-01-01", to: "2026-02-01" } })
  })
  it("refuses a config this viewer cannot build from", () => {
    expect(configToDraft(noMoney, { dataset: "deals", measure: "count" }, "bar")).toBeNull()
    expect(configToDraft(catalog, { dataset: "deals", measure: "nope" }, "bar")).toBeNull()
    expect(configToDraft(catalog, { dataset: "deals", measure: "count", groupBy: ["nope"] }, "bar")).toBeNull()
  })
  it("round-trips through queryOf", () => {
    const draft = changeDraft(catalog, emptyDraft(), { dataset: "deals", measure: "count", groupBy: ["stage"], chart: "donut", filters: { client: "c1" } })
    const config = queryOf(catalog, draft)
    expect(sameDraft(configToDraft(catalog, config, draft.chart), draft)).toBe(true)
  })
})

describe("sameDraft", () => {
  it("ignores key order and empty filters", () => {
    const a = { ...emptyDraft(), dataset: "deals", filters: { owner: "u1" } }
    expect(sameDraft(a, { filters: { owner: "u1" }, ...a })).toBe(true)
    expect(sameDraft(a, { ...a, chart: "table" })).toBe(false)
  })
})

describe("cardConfig", () => {
  const body = { dataset: "deals", measure: "value", groupBy: ["owner"], limit: 10, range: { preset: "last30" }, compare: "previous", zone: "Asia/Manila", filters: { currency: "USD", client: "" } }
  it("carries the card's own query, range, filters and chart, but not the zone", () => {
    expect(cardConfig({ body, chart: "donut" })).toEqual({
      config: { dataset: "deals", measure: "value", groupBy: ["owner"], limit: 10, range: { preset: "last30" }, compare: "previous", filters: { currency: "USD" } },
      chart: "donut",
    })
  })
  it("carries a special report and a custom range", () => {
    const out = cardConfig({ body: { dataset: "forecast", measure: "value", range: { from: "2026-01-01", to: "2026-03-31" }, zone: "UTC", filters: {} }, chart: "table" })
    expect(out.config).toEqual({ dataset: "forecast", measure: "value", range: { from: "2026-01-01", to: "2026-03-31" }, filters: {} })
    expect(out.chart).toBe("table")
  })
  it("maps the card's number view to the kpi chart", () => {
    expect(cardConfig({ body, chart: "number" }).chart).toBe("kpi")
  })
  it("keeps a date field and interval", () => {
    const out = cardConfig({ body: { ...body, dateField: "closedAt", interval: "month" }, chart: "bar" })
    expect(out.config).toMatchObject({ dateField: "closedAt", interval: "month" })
  })
})

describe("cardSaveBlock", () => {
  const body = { dataset: "projects", measure: "count", groupBy: ["status"], range: { preset: "today" }, filters: {} }
  it("allows a plain card", () => expect(cardSaveBlock({ body })).toBe(""))
  it("blocks a snapshot field the API reserves, wherever it sits", () => {
    expect(cardSaveBlock({ body: { ...body, dateField: "_asOf" } })).toMatch(/as of now/)
    expect(cardSaveBlock({ body: { ...body, groupBy: ["_x"] } })).toMatch(/as of now/)
    expect(cardSaveBlock({ body: { ...body, filters: { _x: "1" } } })).toMatch(/as of now/)
  })
  it("blocks cards that draw something the saved view cannot", () => {
    expect(cardSaveBlock({ body, rowsOf: () => [] })).toMatch(/custom/)
    expect(cardSaveBlock({ body, valueKey: "count" })).toMatch(/custom/)
    expect(cardSaveBlock({ body, special: "revenueSummary", series: [{ key: "a", label: "A" }] })).toMatch(/custom/)
  })
})

describe("visibilityNote", () => {
  it("explains who sees the report", () => {
    expect(visibilityNote("private")).toBe("Only you can see this report.")
    expect(visibilityNote("team", { teamName: "Design" })).toBe("Everyone on “Design” can open and run it. Only you and administrators can change it.")
    expect(visibilityNote("tenant")).toBe("Everyone in the workspace can open and run it. Only you and administrators can change it.")
  })
  it("warns about money when the report has it", () => {
    expect(visibilityNote("tenant", { money: true })).toMatch(/People who can’t see money figures get a notice instead/)
    expect(visibilityNote("private", { money: true })).toBe("Only you can see this report.")
  })
  it("asks for a team before naming one", () => {
    expect(visibilityNote("team")).toBe("Pick a team. Everyone on it can open and run the report. Only you and administrators can change it.")
  })
})

describe("appendWidget", () => {
  const saved = [
    { id: "a", x: 0, y: 0, w: 6, h: 3, savedReportId: "r1", chart: "bar", title: "One", report: { id: "r1", name: "x" } },
    { id: "b", x: 6, y: 0, w: 6, h: 4, config: { dataset: "deals", measure: "count" }, chart: "line", title: "" },
    { id: "c", x: 0, y: 3, w: 12, h: 2, unavailable: true, reason: "money" },
  ]
  it("appends at the bottom of the grid and resends the existing widgets unchanged, unavailable ones as ids and positions", () => {
    const next = appendWidget(saved, { id: "n", config: { dataset: "projects", measure: "count" }, chart: "donut", title: "Projects" })
    expect(next).toHaveLength(4)
    expect(next[3]).toEqual({ id: "n", config: { dataset: "projects", measure: "count" }, chart: "donut", title: "Projects", x: 0, y: 5, w: 6, h: 3 })
    expect(next[0]).toEqual({ id: "a", x: 0, y: 0, w: 6, h: 3, savedReportId: "r1", chart: "bar", title: "One" })
    expect(next[2]).toEqual({ id: "c", x: 0, y: 3, w: 12, h: 2, unavailable: true })
  })
  it("starts at the top of an empty dashboard", () => {
    expect(appendWidget([], { id: "n", savedReportId: "r1", chart: "bar" })[0]).toMatchObject({ x: 0, y: 0, w: 6, h: 3, savedReportId: "r1" })
  })
  it("refuses a full dashboard", () => {
    const full = Array.from({ length: 24 }, (_, i) => ({ id: `w${i}`, x: 0, y: i, w: 12, h: 1, savedReportId: "r1", chart: "bar" }))
    expect(() => appendWidget(full, { id: "n", savedReportId: "r1", chart: "bar" })).toThrow(/24 widgets/)
    try { appendWidget(full, { id: "n", savedReportId: "r1", chart: "bar" }) } catch (err) { expect(err.code).toBe("dashboard-full") }
  })
  it("leaves the dashboard's own list alone", () => {
    const copy = JSON.stringify(saved)
    appendWidget(saved, { id: "n", savedReportId: "r1", chart: "bar" })
    expect(JSON.stringify(saved)).toBe(copy)
    expect(widgetsForSave(saved)[2]).toEqual({ id: "c", x: 0, y: 3, w: 12, h: 2, unavailable: true })
  })
})

describe("placeNotes", () => {
  const rows = [{ key: "2026-01-01", label: "Jan 2026" }, { key: "2026-02-01", label: "Feb 2026" }, { key: "2026-03-01", label: "Mar 2026" }]
  const note = (id, date) => ({ id, date: `${date}T00:00:00.000Z`, text: id })
  it("puts each note on the bucket that holds its day", () => {
    const { placed, outside } = placeNotes([note("a", "2026-01-15"), note("b", "2026-02-01"), note("c", "2026-03-31"), note("d", "2026-01-02")], rows, "month")
    expect(placed.map((p) => [p.label, p.notes.map((n) => n.id)])).toEqual([["Jan 2026", ["a", "d"]], ["Feb 2026", ["b"]], ["Mar 2026", ["c"]]])
    expect(outside).toBe(0)
  })
  it("counts notes outside the visible range instead of placing them", () => {
    const { placed, outside } = placeNotes([note("a", "2025-12-31"), note("b", "2026-04-01"), note("c", "2026-02-10")], rows, "month")
    expect(placed.map((p) => p.label)).toEqual(["Feb 2026"])
    expect(outside).toBe(2)
  })
  it("places nothing on a chart that is not a time series", () => {
    const { placed, outside } = placeNotes([note("a", "2026-01-15")], [{ key: "won", label: "Won" }], undefined)
    expect(placed).toEqual([])
    expect(outside).toBe(0)
  })
  it("understands week and day buckets", () => {
    const weeks = [{ key: "2026-01-05", label: "Jan 5" }, { key: "2026-01-12", label: "Jan 12" }]
    expect(placeNotes([note("a", "2026-01-11"), note("b", "2026-01-19"), note("c", "2026-01-20")], weeks, "week").outside).toBe(2)
    expect(placeNotes([note("a", "2026-01-11")], weeks, "week").placed[0].label).toBe("Jan 5")
  })
})

describe("noteDay", () => {
  it("shows the day a note is on, whatever the viewer's time zone", () => {
    expect(noteDay("2026-09-26T00:00:00.000Z")).toBe("Sep 26, 2026")
    expect(noteDay("2026-01-01T00:00:00.000Z")).toBe("Jan 1, 2026")
  })
})

describe("dateFieldLabel", () => {
  it("writes a field name in sentence case", () => {
    expect(dateFieldLabel("createdAt")).toBe("Created at")
    expect(dateFieldLabel("expectedCloseAt")).toBe("Expected close at")
    expect(dateFieldLabel("dueDate")).toBe("Due date")
  })
})

describe("a report's view in the builder", () => {
  const health = { key: "clientHealth", label: "Client health", module: "clients", kind: "special", dateFields: [], defaultDateField: null, dimensions: [], measures: [], filters: [{ key: "noContactDays", label: "No contact for", kind: "enum", options: [{ value: "30", label: "30 days" }] }] }
  const withHealth = { ...catalog, datasets: [...catalog.datasets, health] }
  const listConfig = { dataset: "clientHealth", measure: "value", range: { preset: "last90" }, filters: { noContactDays: 30 }, view: "clients.noContact" }
  const asOfConfig = { dataset: "projects", measure: "count", groupBy: ["status"], range: { preset: "today" }, filters: {}, view: "projects.byStatus" }

  it("is kept when a saved report is opened, and written back with the query", () => {
    const draft = configToDraft(withHealth, listConfig, "table")
    expect(draft.view).toBe("clients.noContact")
    expect(queryOf(withHealth, draft)).toMatchObject({ dataset: "clientHealth", measure: "value", view: "clients.noContact", filters: { noContactDays: 30 } })
    expect(queryOf(withHealth, configToDraft(withHealth, { ...listConfig, view: undefined }, "table")).view).toBe(undefined)
  })

  it("is let go when this build doesn't know it or it is not this report's", () => {
    expect(configToDraft(withHealth, { ...listConfig, view: "gone.view" }, "table").view).toBe("")
    expect(configToDraft(withHealth, { ...listConfig, view: "revenue.topClients" }, "table").view).toBe("")
  })

  it("survives the edits that keep the same report, and goes with a different dataset", () => {
    const draft = configToDraft(withHealth, listConfig, "table")
    expect(changeDraft(withHealth, draft, { filters: {} }).view).toBe("clients.noContact")
    expect(changeDraft(withHealth, draft, { range: { preset: "last7" } }).view).toBe("clients.noContact")
    expect(changeDraft(withHealth, draft, { dataset: "projects" }).view).toBe("")
    expect(changeDraft(withHealth, draft, { dataset: "forecast" }).view).toBe("")
  })

  it("makes a list view a table, and a changed view an unsaved change", () => {
    const draft = configToDraft(withHealth, listConfig, "table")
    expect(chartOptions(withHealth, draft)).toEqual(["table"])
    expect(sameDraft(draft, { ...draft, view: "" })).toBe(false)
  })

  it("keeps an “as of now” view as the server wants it: today, with no date field, interval or comparison", () => {
    const draft = configToDraft(catalog, asOfConfig, "donut")
    expect(draft.view).toBe("projects.byStatus")
    const out = queryOf(catalog, { ...draft, compare: "previous", interval: "month", dateField: "createdAt", range: { preset: "last7" } })
    expect(out).toEqual({ dataset: "projects", measure: "count", groupBy: ["status"], filters: {}, range: { preset: "today" }, view: "projects.byStatus" })
    // Dropping the view brings the range back.
    const plain = changeDraft(catalog, draft, { view: "", range: { preset: "last90" } })
    expect(queryOf(catalog, plain)).toMatchObject({ range: { preset: "last90" }, dateField: "createdAt" })
    expect(queryOf(catalog, plain).view).toBe(undefined)
  })
})
