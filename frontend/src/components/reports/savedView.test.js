import { describe, expect, it } from "vitest"

import { effectiveParams, explicitOf, openReportParams, runBodyOf, viewSummary } from "./savedView.js"
import { readReportParams, resetParams, writeReportParams } from "./params.js"

const ID = "64b7f0c2a1b2c3d4e5f60718"
const config = { dataset: "deals", measure: "count", range: { preset: "last7" }, compare: "previous", filters: { stage: "open", owner: "u1" } }
const url = (text) => new URLSearchParams(text)
const view = (text, cfg = config) => {
  const search = url(text)
  return { search, params: readReportParams(search), explicit: explicitOf(search) }
}

describe("explicitOf", () => {
  it("counts only what is in the address", () => {
    expect(explicitOf(url(`tab=saved&report=${ID}`))).toEqual({ range: false, compare: false, filters: [], any: false })
    expect(explicitOf(url(`tab=saved&report=${ID}&range=last90&owner=u2&compare=none`))).toEqual({ range: true, compare: true, filters: ["owner"], any: true })
    expect(explicitOf(url("range=custom&from=2026-01-01&to=2026-01-31")).range).toBe(true)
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
