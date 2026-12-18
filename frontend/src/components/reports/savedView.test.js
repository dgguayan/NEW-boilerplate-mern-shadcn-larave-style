import { describe, expect, it } from "vitest"

import { effectiveParams, explicitOf, filterChips, openReportParams, runBodyOf, viewSummary } from "./savedView.js"
import { offKeys, rangeLabel, readReportParams, resetParams, writeReportParams } from "./params.js"

const ID = "64b7f0c2a1b2c3d4e5f60718"
const config = { dataset: "deals", measure: "count", range: { preset: "last7" }, compare: "previous", filters: { stage: "open", owner: "u1" } }
const url = (text) => new URLSearchParams(text)
const view = (text, cfg = config) => {
  const search = url(text)
  return { search, params: readReportParams(search), explicit: explicitOf(search) }
}

describe("explicitOf", () => {
  it("counts only what is in the address", () => {
    expect(explicitOf(url(`tab=saved&report=${ID}`))).toEqual({ range: false, compare: false, filters: [], off: [], any: false })
    expect(explicitOf(url(`tab=saved&report=${ID}&range=last90&owner=u2&compare=none`))).toEqual({ range: true, compare: true, filters: ["owner"], off: [], any: true })
    expect(explicitOf(url("range=custom&from=2026-01-01&to=2026-01-31")).range).toBe(true)
  })
})

describe("saved filters the reader switched off", () => {
  const off = `tab=saved&report=${ID}&off=owner,stage`
  it("counts as a choice and is read from the address", () => {
    expect(explicitOf(url(off))).toMatchObject({ off: ["owner", "stage"], any: true })
    expect(explicitOf(url(`tab=saved&report=${ID}&off=bad key,_x`)).off).toEqual([])
    expect(offKeys(null)).toEqual([])
  })
  it("leaves them out of what is shown and what is run, and says so to the server", () => {
    const { params, explicit } = view(off)
    expect(effectiveParams(config, params, explicit)).toMatchObject({ owner: "", extra: {} })
    expect(runBodyOf(config, params, explicit)).toEqual({ range: { preset: "last7" }, compare: "previous", filters: {}, omit: ["owner", "stage"] })
  })
  it("keeps the other saved filters", () => {
    const { params, explicit } = view(`tab=saved&report=${ID}&off=stage`)
    expect(effectiveParams(config, params, explicit)).toMatchObject({ owner: "u1", extra: {} })
    expect(runBodyOf(config, params, explicit).filters).toEqual({ owner: "u1" })
  })
  it("a reader's value for the same filter wins over switching it off", () => {
    const { params, explicit } = view(`tab=saved&report=${ID}&off=owner&owner=u2`)
    expect(runBodyOf(config, params, explicit).filters).toEqual({ stage: "open", owner: "u2" })
  })
  it("writes and clears off in the address, and a tag named none is just a tag", () => {
    const start = url(`tab=saved&report=${ID}`)
    const one = writeReportParams(start, { off: "owner" })
    expect(one.toString()).toBe(`tab=saved&report=${ID}&off=owner`)
    expect(writeReportParams(one, { off: "owner,stage" }).get("off")).toBe("owner,stage")
    expect(writeReportParams(one, { owner: "u2" }).toString()).toBe(`tab=saved&report=${ID}&owner=u2`)
    const tag = writeReportParams(start, { tag: "none" })
    expect(tag.get("tag")).toBe("none")
    expect(readReportParams(tag).tag).toBe("none")
    expect(explicitOf(tag)).toMatchObject({ filters: ["tag"], off: [] })
    expect(runBodyOf({ ...config, filters: {} }, readReportParams(tag), explicitOf(tag)).filters).toEqual({ tag: "none" })
    expect(writeReportParams(new URLSearchParams("tab=revenue"), { off: "owner" }).toString()).toBe("tab=revenue")
  })
  it("reset brings every saved filter back", () => {
    expect(resetParams(url(off)).toString()).toBe(`tab=saved&report=${ID}`)
  })
})

describe("filter chips", () => {
  const entry = { filters: [{ key: "stage", label: "Stage", kind: "enum", options: [{ value: "open", label: "Open" }] }, { key: "overdue", label: "Overdue", kind: "flag" }] }
  it("lists the saved filters the bar has no field for, with the catalog's words", () => {
    const { params, explicit } = view(`tab=saved&report=${ID}`)
    const shown = effectiveParams({ ...config, filters: { stage: "open", overdue: true, owner: "u1" } }, params, explicit)
    expect(filterChips(shown.extra, entry, {})).toEqual([{ key: "stage", label: "Stage", value: "Open" }, { key: "overdue", label: "Overdue", value: "Yes" }])
  })
  it("drops a chip once it is switched off", () => {
    const { params, explicit } = view(`tab=saved&report=${ID}&off=stage`)
    const shown = effectiveParams({ ...config, filters: { stage: "open", overdue: true } }, params, explicit)
    expect(filterChips(shown.extra, entry, {}).map((c) => c.key)).toEqual(["overdue"])
  })
})

describe("the summary", () => {
  it("never prints the word custom", () => {
    const { params, explicit } = view(`tab=saved&report=${ID}&range=custom`)
    const shown = effectiveParams(config, params, explicit)
    expect(shown.range).toBe("last90")
    expect(viewSummary(shown, explicit)).toBe("Last 90 days, compared with the previous period. Changed from the report’s own settings.")
  })
})

describe("what a saved report runs with", () => {
  it("is its own range, comparison and filters until the reader chooses", () => {
    const { params, search } = view(`tab=saved&report=${ID}`)
    expect(runBodyOf(config, params, explicitOf(search))).toEqual({ range: { preset: "last7" }, compare: "previous", filters: { stage: "open", owner: "u1" } })
  })
  it("honours a fixed custom range and a missing comparison", () => {
    const custom = { ...config, range: { from: "2026-01-01", to: "2026-01-31" }, compare: undefined }
    const { params, search } = view(`tab=saved&report=${ID}`)
    expect(runBodyOf(custom, params, explicitOf(search))).toMatchObject({ range: { from: "2026-01-01", to: "2026-01-31" }, compare: null })
  })
  it("sends the reader's choices and nothing else of the page", () => {
    const { params, search } = view(`tab=saved&report=${ID}&range=last30&owner=u2`)
    expect(runBodyOf(config, params, explicitOf(search))).toEqual({ range: { preset: "last30" }, compare: "previous", filters: { stage: "open", owner: "u2" } })
  })
  it("treats the default range as a choice once it is in the address, and none as no comparison", () => {
    const { params, search } = view(`tab=saved&report=${ID}&range=last90&compare=none`)
    expect(runBodyOf(config, params, explicitOf(search))).toMatchObject({ range: { preset: "last90" }, compare: null })
  })
  it("sends a custom range the reader chose", () => {
    const { params, search } = view(`tab=saved&report=${ID}&range=custom&from=2026-02-01&to=2026-02-10`)
    expect(runBodyOf(config, params, explicitOf(search)).range).toEqual({ from: "2026-02-01", to: "2026-02-10" })
  })
})

describe("what is shown", () => {
  it("shows the report's own settings, with saved filters the bar has no field for kept apart", () => {
    const { params, search } = view(`tab=saved&report=${ID}`)
    const shown = effectiveParams(config, params, explicitOf(search))
    expect(shown).toMatchObject({ range: "last7", compare: "previous", owner: "u1", extra: { stage: "open" } })
  })
  it("shows a reader's choice over the report's", () => {
    const { params, search } = view(`tab=saved&report=${ID}&range=thisYear&compare=none&owner=u2`)
    expect(effectiveParams(config, params, explicitOf(search))).toMatchObject({ range: "thisYear", compare: "", owner: "u2" })
  })
  it("shows a saved fixed range as custom", () => {
    const shown = effectiveParams({ ...config, range: { from: "2026-01-01", to: "2026-01-31" } }, view(`tab=saved&report=${ID}`).params, explicitOf(url(`tab=saved&report=${ID}`)))
    expect(shown).toMatchObject({ range: "custom", from: "2026-01-01", to: "2026-01-31" })
  })
  it("says what is in effect and whether the reader changed it", () => {
    const own = view(`tab=saved&report=${ID}`)
    expect(viewSummary(effectiveParams(config, own.params, own.explicit), own.explicit)).toBe("Last 7 days, compared with the previous period. The report’s own settings.")
    const changed = view(`tab=saved&report=${ID}&range=last30&compare=none`)
    expect(viewSummary(effectiveParams(config, changed.params, changed.explicit), changed.explicit)).toBe("Last 30 days. Changed from the report’s own settings.")
  })
})

describe("an “as of now” report", () => {
  const asOf = { dataset: "projects", measure: "count", range: { preset: "today" }, filters: {} }
  it("says so in place of a range, and only filters can change it", () => {
    const own = view(`tab=saved&report=${ID}`)
    expect(viewSummary({ ...effectiveParams(asOf, own.params, own.explicit), asOf: true }, own.explicit)).toBe("As of now, whatever the date range. The report’s own settings.")
    const filtered = view(`tab=saved&report=${ID}&owner=u2`)
    expect(viewSummary({ ...effectiveParams(asOf, filtered.params, filtered.explicit), asOf: true }, filtered.explicit)).toBe("As of now, whatever the date range. Changed from the report’s own settings.")
    // The range is not what it runs on, so choosing one is not a change.
    const ranged = view(`tab=saved&report=${ID}&range=last7`)
    expect(viewSummary({ ...effectiveParams(asOf, ranged.params, ranged.explicit), asOf: true }, ranged.explicit)).toMatch(/The report’s own settings/)
    expect(rangeLabel({ asOf: true, range: "last7" })).toBe("As of now")
  })
})

describe("the address while a saved report is open", () => {
  it("keeps the default range once the reader picks it, and no comparison as none", () => {
    const start = url(`tab=saved&report=${ID}`)
    expect(writeReportParams(start, { range: "last90" }).toString()).toBe(`tab=saved&report=${ID}&range=last90`)
    expect(writeReportParams(start, { compare: "" }).toString()).toBe(`tab=saved&report=${ID}&compare=none`)
    expect(writeReportParams(url(`tab=saved&report=${ID}&range=last90&compare=none`), { owner: "u2" }).toString()).toBe(`tab=saved&report=${ID}&range=last90&compare=none&owner=u2`)
  })
  it("picking a comparison replaces none", () => {
    expect(writeReportParams(url(`tab=saved&report=${ID}&compare=none`), { compare: "year" }).toString()).toBe(`tab=saved&report=${ID}&compare=year`)
  })
  it("resets to the report's own settings", () => {
    expect(resetParams(url(`tab=saved&report=${ID}&range=last90&compare=none&owner=u2`)).toString()).toBe(`tab=saved&report=${ID}`)
  })
  it("does not keep defaults on other tabs", () => {
    expect(writeReportParams(url("tab=revenue"), { range: "last90" }).toString()).toBe("tab=revenue")
  })
  it("opens a report with none of an earlier tab's range, comparison or filters", () => {
    expect(openReportParams(ID).toString()).toBe(`tab=saved&report=${ID}`)
  })
})
