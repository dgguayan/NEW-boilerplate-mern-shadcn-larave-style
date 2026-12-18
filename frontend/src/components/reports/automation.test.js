import { describe, expect, it } from "vitest"
import {
  alertBlock, alertBody, alertToDraft, canAutomate, canShareLinks, conditionText, emptyAlert, emptySchedule, formatInZone, linkStatus, nextRunText,
  runNowOutcome, scheduleBlock, scheduleBody, scheduleText, scheduleToDraft, SHARE_WARNING, shareNotes, shareBody, shortenedWidgets, lastRunText, alertState, RANGE_CHOICES, scheduleState, notificationLink,
  afterRunNow, changedBody, missingRecipients, unknownOutcome, UNKNOWN_OUTCOME,
} from "./automation.js"

const catalog = {
  datasets: [
    { key: "clients", label: "Clients", module: "clients", kind: "dataset", dateFields: ["createdAt"], defaultDateField: "createdAt", measures: [{ key: "count", label: "Clients", format: "number", money: false }], filters: [{ key: "tier" }] },
    { key: "invoices", label: "Invoices", module: "clients", kind: "dataset", dateFields: ["issuedAt", "paidAt"], defaultDateField: "paidAt", measures: [{ key: "collected", label: "Collected", format: "money", money: true }, { key: "count", label: "Invoices", format: "number", money: false }], filters: [{ key: "currency", moneyOnly: true }] },
    { key: "pipelineFunnel", label: "Pipeline by stage", module: "clients", kind: "special", dateFields: [], filters: [] },
  ],
}

describe("who is offered what", () => {
  it("every role may schedule and alert; only managers and administrators share", () => {
    expect(["user", "manager", "admin", "superadmin"].map(canAutomate)).toEqual([true, true, true, true])
    expect(["user", "manager", "admin", "superadmin"].map(canShareLinks)).toEqual([false, true, true, true])
    expect(canAutomate(undefined)).toBe(false)
  })
})

describe("the schedule form", () => {
  const draft = (patch = {}) => ({ ...emptySchedule("Asia/Manila"), recipients: ["u1"], ...patch })

  it("starts weekly on Monday at 8, in the given zone, with nobody chosen", () => {
    expect(emptySchedule("Asia/Manila")).toEqual({ frequency: "weekly", weekday: 1, monthDay: 1, hour: 8, timeZone: "Asia/Manila", recipients: [] })
  })

  it("blocks saving with no recipient, a bad hour, a bad day or no zone", () => {
    expect(scheduleBlock(draft())).toBe("")
    expect(scheduleBlock(draft({ recipients: [] }))).toMatch(/at least one person/)
    expect(scheduleBlock(draft({ hour: 24 }))).toMatch(/hour/)
    expect(scheduleBlock(draft({ hour: "" }))).toMatch(/hour/)
    expect(scheduleBlock(draft({ timeZone: "" }))).toMatch(/time zone/)
    expect(scheduleBlock(draft({ frequency: "weekly", weekday: 8 }))).toMatch(/weekday/)
    expect(scheduleBlock(draft({ frequency: "monthly", monthDay: 29 }))).toMatch(/1 and 28/)
    expect(scheduleBlock(draft({ frequency: "monthly", monthDay: 28 }))).toBe("")
    expect(scheduleBlock(draft({ frequency: "daily", weekday: 99, monthDay: 99 }))).toBe("")
  })

  it("sends only the day that its frequency uses, and the target on create", () => {
    expect(scheduleBody(draft(), { savedReportId: "r1" })).toEqual({ savedReportId: "r1", frequency: "weekly", weekday: 1, hour: 8, timeZone: "Asia/Manila", recipients: ["u1"] })
    expect(scheduleBody(draft({ frequency: "monthly", monthDay: "15" }), { dashboardId: "d1" })).toEqual({ dashboardId: "d1", frequency: "monthly", monthDay: 15, hour: 8, timeZone: "Asia/Manila", recipients: ["u1"] })
    expect(scheduleBody(draft({ frequency: "daily", hour: "6" }))).toEqual({ frequency: "daily", hour: 6, timeZone: "Asia/Manila", recipients: ["u1"] })
  })

  it("reads a stored schedule back into the form", () => {
    const stored = { frequency: "monthly", weekday: null, monthDay: 3, hour: 9, timeZone: "UTC", recipients: [{ id: "a", name: "A" }, { id: "b", name: null }] }
    expect(scheduleToDraft(stored)).toEqual({ frequency: "monthly", weekday: 1, monthDay: 3, hour: 9, timeZone: "UTC", recipients: ["a", "b"] })
  })

  it("says when it sends, in words and with its time zone", () => {
    expect(scheduleText({ frequency: "daily", hour: 8, timeZone: "UTC" })).toBe("Every day at 8:00 AM (UTC)")
    expect(scheduleText({ frequency: "weekly", weekday: 5, hour: 17, timeZone: "Asia/Manila" })).toBe("Every Friday at 5:00 PM (Asia/Manila)")
    expect(scheduleText({ frequency: "monthly", monthDay: 1, hour: 0, timeZone: "UTC" })).toBe("On day 1 of every month at 12:00 AM (UTC)")
  })
})

describe("times with their zone", () => {
  it("shows an instant in the zone asked for, and names the zone", () => {
    expect(formatInZone("2026-12-21T00:00:00.000Z", "Asia/Manila")).toBe("Mon 21 Dec 2026, 8:00 AM (Asia/Manila)")
    expect(formatInZone("2026-12-21T00:00:00.000Z", "America/New_York")).toBe("Sun 20 Dec 2026, 7:00 PM (America/New_York)")
  })
  it("shows a dash for nothing", () => {
    expect(formatInZone(null, "UTC")).toBe("—")
    expect(formatInZone("nonsense", "UTC")).toBe("—")
  })
  it("falls back to UTC for a zone the browser doesn’t know", () => {
    expect(formatInZone("2026-12-21T00:00:00.000Z", "Not/AZone")).toBe("Mon 21 Dec 2026, 12:00 AM (UTC)")
  })
})

describe("what a schedule row says", () => {
  const base = { active: true, pausedReason: null, timeZone: "UTC", nextRunAt: "2026-12-21T08:00:00.000Z", lastRunAt: null, lastError: null }
  it("shows the next run while active, and never while paused", () => {
    expect(nextRunText(base)).toBe("Mon 21 Dec 2026, 8:00 AM (UTC)")
    expect(nextRunText({ ...base, active: false })).toBe("Paused")
    expect(nextRunText({ ...base, active: false, pausedReason: "report-unavailable" })).toBe("Paused")
  })
  it("says why a schedule paused itself", () => {
    expect(scheduleState({ ...base, active: false, pausedReason: "report-unavailable" })).toMatch(/deleted or isn’t shared with its owner/)
    expect(scheduleState({ ...base, active: false, pausedReason: "owner-inactive" })).toMatch(/owner’s account is inactive/)
    expect(scheduleState({ ...base, active: false, pausedReason: "bad-schedule" })).toMatch(/can’t be worked out/)
    expect(scheduleState({ ...base, active: false })).toBe("Paused. Resume it to send again.")
    expect(scheduleState(base)).toBe("")
  })
  it("shows the last run, or that there has been none, and keeps the last error visible", () => {
    expect(lastRunText(base)).toBe("Not run yet")
    expect(lastRunText({ ...base, lastRunAt: "2026-12-14T08:00:00.000Z" })).toBe("Mon 14 Dec 2026, 8:00 AM (UTC)")
    expect(scheduleState({ ...base, lastError: "Something went wrong for some recipients." })).toBe("Last run: Something went wrong for some recipients.")
  })
})

describe("what Run now reports", () => {
  it("reports what was sent", () => {
    expect(runNowOutcome({ sent: 2, skipped: [], failed: 0, paused: false })).toEqual({ tone: "success", text: "Sent to 2 people." })
    expect(runNowOutcome({ sent: 1, skipped: [], failed: 0, paused: false })).toEqual({ tone: "success", text: "Sent to 1 person." })
  })
  it("names who was skipped for having no access", () => {
    const out = runNowOutcome({ sent: 1, skipped: ["Bob", "Cy"], failed: 0, paused: false })
    expect(out.tone).toBe("warning")
    expect(out.text).toBe("Sent to 1 person. Not sent to Bob, Cy: they can’t open this report.")
  })
  it("says when sending failed for some or for all", () => {
    expect(runNowOutcome({ sent: 1, skipped: [], failed: 1, paused: false })).toEqual({ tone: "error", text: "Sent to 1 person. Couldn’t send to 1 person." })
    expect(runNowOutcome({ sent: 0, skipped: [], failed: 2, paused: false }).text).toBe("Couldn’t send to 2 people.")
  })
  it("says when the schedule paused instead of sending, and why", () => {
    expect(runNowOutcome({ sent: 0, skipped: [], failed: 0, paused: true, pausedReason: "report-unavailable" })).toEqual({ tone: "error", text: "Nothing was sent. The schedule was paused because its report or dashboard is deleted or isn’t shared with its owner any more." })
    expect(runNowOutcome({ sent: 0, skipped: [], failed: 0, paused: true, pausedReason: "owner-inactive" }).text).toMatch(/owner’s account is inactive/)
    expect(runNowOutcome({ sent: 0, skipped: [], failed: 0, paused: true, pausedReason: null }).text).toMatch(/^Nothing was sent\. The schedule was paused\.$/)
  })
  it("never claims success when nothing happened", () => {
    expect(runNowOutcome({ sent: 0, skipped: [], failed: 0, paused: false })).toEqual({ tone: "warning", text: "Nothing was sent." })
  })
})

describe("the alert form", () => {
  const good = () => ({ ...emptyAlert("UTC"), name: "Big invoices", dataset: "clients", measure: "count", recipients: ["u1"], threshold: "10" })

  it("starts as a daily check, 24 hours between alerts, on the last 90 days", () => {
    expect(emptyAlert("Asia/Manila")).toMatchObject({ condition: "above", checkEvery: "day", cooldownHours: 24, range: "last90", timeZone: "Asia/Manila", recipients: [] })
  })
  it("offers only moving presets for the range: no custom range, which can’t move with time", () => {
    expect(RANGE_CHOICES.map((r) => r.value)).not.toContain("custom")
    expect(RANGE_CHOICES.map((r) => r.value)).toContain("last30")
  })
  it("blocks saving until it can work", () => {
    expect(alertBlock(catalog, good())).toBe("")
    expect(alertBlock(catalog, { ...good(), name: " " })).toMatch(/name/)
    expect(alertBlock(catalog, { ...good(), dataset: "" })).toMatch(/what to measure/i)
    expect(alertBlock(catalog, { ...good(), dataset: "pipelineFunnel", measure: "value" })).toMatch(/one number/)
    expect(alertBlock(catalog, { ...good(), threshold: "" })).toMatch(/threshold/)
    expect(alertBlock(catalog, { ...good(), threshold: "abc" })).toMatch(/threshold/)
    expect(alertBlock(catalog, { ...good(), recipients: [] })).toMatch(/at least one person/)
    expect(alertBlock(catalog, { ...good(), cooldownHours: 721 })).toMatch(/0 and 720/)
    expect(alertBlock(catalog, { ...good(), range: "custom" })).toMatch(/range/)
  })
  it("a money alert needs one currency, and a change alert needs a percentage above zero", () => {
    const money = { ...good(), dataset: "invoices", measure: "collected" }
    expect(alertBlock(catalog, money)).toMatch(/one currency/)
    expect(alertBlock(catalog, { ...money, filters: { currency: "USD" } })).toBe("")
    expect(alertBlock(catalog, { ...good(), condition: "changeBy", threshold: "0" })).toMatch(/above 0/)
    expect(alertBlock(catalog, { ...good(), condition: "changeBy", threshold: "-5" })).toMatch(/above 0/)
    expect(alertBlock(catalog, { ...good(), condition: "changeBy", threshold: "15" })).toBe("")
  })
  it("sends the single-number query, the moving range and the numbers as numbers", () => {
    expect(alertBody({ ...good(), dateField: "createdAt", filters: { tier: "key", status: "" }, cooldownHours: "12", checkEvery: "hour" })).toEqual({
      name: "Big invoices",
      config: { dataset: "clients", measure: "count", dateField: "createdAt", filters: { tier: "key" }, range: { preset: "last90" } },
      condition: "above", threshold: 10, timeZone: "UTC", checkEvery: "hour", cooldownHours: 12, recipients: ["u1"],
    })
  })
  it("reads a stored alert back into the form", () => {
    const stored = { name: "A", config: { dataset: "invoices", measure: "collected", filters: { currency: "EUR" }, range: { preset: "last30" } }, condition: "below", threshold: 5, timeZone: "UTC", checkEvery: "day", cooldownHours: 24, recipients: [{ id: "u1", name: "U" }] }
    expect(alertToDraft(stored)).toEqual({ name: "A", dataset: "invoices", measure: "collected", dateField: "", filters: { currency: "EUR" }, range: "last30", condition: "below", threshold: "5", timeZone: "UTC", checkEvery: "day", cooldownHours: 24, recipients: ["u1"] })
  })
})

describe("what an alert row says", () => {
  const catalogEntry = catalog
  it("writes the condition with the measure's own unit", () => {
    const a = { condition: "above", threshold: 10000, config: { dataset: "invoices", measure: "collected", filters: { currency: "USD" } } }
    expect(conditionText(a, catalogEntry)).toBe("Above $10,000.00")
    expect(conditionText({ ...a, condition: "below", threshold: 3, config: { dataset: "clients", measure: "count", filters: {} } }, catalogEntry)).toBe("Below 3")
    expect(conditionText({ ...a, condition: "changeBy", threshold: 12.5 }, catalogEntry)).toBe("Changes by 12.5% or more")
  })
  it("says why an alert can’t be read or isn’t running", () => {
    expect(alertState({ active: true, unavailable: "money", lastError: null })).toBe("You can’t see this alert’s figures: it needs access to money figures.")
    expect(alertState({ active: true, unavailable: "access", lastError: null })).toBe("You no longer have access to this alert’s data.")
    expect(alertState({ active: false, unavailable: null, lastError: null })).toBe("Off")
    expect(alertState({ active: false, unavailable: null, lastError: "This check failed." })).toBe("Off. Last check: This check failed.")
    expect(alertState({ active: true, unavailable: null, lastError: "Something went wrong." })).toBe("Last check: Something went wrong.")
    expect(alertState({ active: true, unavailable: null, lastError: null })).toBe("")
  })
})

describe("share links", () => {
  it("keeps the warning exactly as briefed", () => {
    expect(SHARE_WARNING).toBe("Anyone with this link can read these figures until it expires.")
  })
  it("says plainly that people’s and clients’ names show, and when money does", () => {
    const plain = shareNotes({ money: false })
    expect(plain.join(" ")).toMatch(/names of people and clients/i)
    expect(plain.join(" ")).not.toMatch(/money/i)
    expect(shareNotes({ money: true }).join(" ")).toMatch(/money figures/i)
    expect(shareNotes({ money: null }).join(" ")).toMatch(/may include money figures/i)
  })
  it("builds the request for one day count and one target", () => {
    expect(shareBody({ savedReportId: "r1" }, 7, "UTC")).toEqual({ savedReportId: "r1", days: 7, timeZone: "UTC" })
    expect(shareBody({ dashboardId: "d1" }, 30, "Asia/Manila")).toEqual({ dashboardId: "d1", days: 30, timeZone: "Asia/Manila" })
  })
  it("says which widgets were left out of a dashboard share", () => {
    expect(shortenedWidgets(0)).toBe("")
    expect(shortenedWidgets(1)).toBe("1 widget was left out because you can’t open its figures.")
    expect(shortenedWidgets(3)).toBe("3 widgets were left out because you can’t open their figures.")
  })
  it("gives each state of a link its own words", () => {
    const at = "2026-12-26T10:00:00.000Z"
    expect(linkStatus({ status: "active", expiresAt: at }, "UTC")).toMatch(/^Expires Sat 26 Dec 2026, 10:00 AM/)
    expect(linkStatus({ status: "expired", expiresAt: at }, "UTC")).toMatch(/^Expired Sat 26 Dec 2026/)
    expect(linkStatus({ status: "revoked", expiresAt: at }, "UTC")).toBe("Turned off")
    expect(linkStatus({ status: "unavailable", expiresAt: at }, "UTC")).toMatch(/^Not working/)
  })
})

describe("where a notification opens", () => {
  it("opens the snapshot a scheduled report carries, or Reports for a notice without one", () => {
    expect(notificationLink({ type: "report_scheduled", link: "/reports/snapshots/abc" })).toBe("/reports/snapshots/abc")
    expect(notificationLink({ type: "report_scheduled", link: "/reports" })).toBe("/reports?tab=saved")
    expect(notificationLink({ type: "report_alert", link: "/reports" })).toBe("/reports?tab=saved")
  })
  it("opens an alert on the records behind it, marked as from Reports; a link with no filters stays as it is", () => {
    expect(notificationLink({ type: "report_alert", link: "/clients/invoices?status=overdue" })).toBe("/clients/invoices?status=overdue&via=reports")
    expect(notificationLink({ type: "report_alert", link: "/clients" })).toBe("/clients")
  })
  it("leaves every other kind alone", () => {
    expect(notificationLink({ type: "team_mention", link: "/teams/1?x=2" })).toBe("/teams/1?x=2")
    expect(notificationLink({ type: "document_shared", link: null })).toBeNull()
  })
})

describe("fix round: edits send only what changed", () => {
  const alert = { name: "A", config: { dataset: "clients", measure: "count", filters: {}, range: { preset: "last90" } }, condition: "above", threshold: 3, timeZone: "UTC", checkEvery: "day", cooldownHours: 24, recipients: [{ id: "u1", name: "U" }, { id: "u2", name: "V" }] }
  it("a rename sends only the name: the config stays out, so the cooldown is not reset", () => {
    const draft = { ...alertToDraft(alert), name: "B" }
    expect(changedBody(alertBody(alertToDraft(alert)), alertBody(draft))).toEqual({ name: "B" })
  })
  it("a changed filter sends the whole config, and recipients compare as a set", () => {
    const draft = { ...alertToDraft(alert), filters: { tier: "key" }, recipients: ["u2", "u1"] }
    const out = changedBody(alertBody(alertToDraft(alert)), alertBody(draft))
    expect(Object.keys(out)).toEqual(["config"])
  })
  it("nothing changed sends nothing", () => {
    expect(changedBody(alertBody(alertToDraft(alert)), alertBody(alertToDraft(alert)))).toEqual({})
  })
  it("works for schedules", () => {
    const schedule = { frequency: "weekly", weekday: 1, monthDay: null, hour: 8, timeZone: "UTC", recipients: [{ id: "u1", name: "U" }] }
    expect(changedBody(scheduleBody(scheduleToDraft(schedule)), scheduleBody({ ...scheduleToDraft(schedule), hour: 9 }))).toEqual({ hour: 9 })
  })
})

describe("fix round: recipients no longer in the member list", () => {
  it("lists chosen people who are missing, with their stored name, and nobody else", () => {
    const members = [{ id: "u1", name: "U" }]
    expect(missingRecipients(members, ["u1", "u9"], [{ id: "u9", name: "Gone Person" }])).toEqual([{ id: "u9", name: "Gone Person" }])
    expect(missingRecipients(members, ["u8"], [])).toEqual([{ id: "u8", name: "A former member" }])
    expect(missingRecipients(null, ["u8"], [])).toEqual([])
  })
})

describe("fix round: after Run now paused the schedule", () => {
  const schedule = { id: "s", active: true, pausedReason: null, lastError: null }
  it("shows it paused with the real reason", () => {
    const out = afterRunNow(schedule, { sent: 0, skipped: [], failed: 0, paused: true, pausedReason: "owner-inactive" })
    expect(out).toMatchObject({ active: false, pausedReason: "owner-inactive" })
    expect(scheduleState(out)).toMatch(/owner’s account is inactive/)
  })
  it("leaves an unpaused schedule as it was", () => {
    expect(afterRunNow(schedule, { sent: 1, skipped: [], failed: 0, paused: false })).toBe(schedule)
  })
})

describe("fix round: an answer that never came", () => {
  it("is unknown only when the server did not answer", () => {
    expect(unknownOutcome({ code: "ECONNABORTED", message: "timeout of 10000ms exceeded" })).toBe(true)
    expect(unknownOutcome({ message: "Network Error" })).toBe(true)
    expect(unknownOutcome({ response: { status: 500 } })).toBe(false)
    expect(unknownOutcome({ code: "ERR_CANCELED" })).toBe(false)
    expect(UNKNOWN_OUTCOME).toMatch(/can’t tell/)
  })
})

describe("fix round 2", () => {
  it("a gateway answer is an unknown outcome, a definite refusal is not", () => {
    for (const status of [502, 503, 504]) expect(unknownOutcome({ response: { status } })).toBe(true)
    for (const status of [400, 403, 404, 409, 422, 500]) expect(unknownOutcome({ response: { status } })).toBe(false)
  })
  it("compares configs whatever the key order", () => {
    const a = { name: "A", config: { dataset: "clients", measure: "count", filters: { tier: "key", owner: "u" } } }
    const b = { name: "A", config: { measure: "count", filters: { owner: "u", tier: "key" }, dataset: "clients" } }
    expect(changedBody(a, b)).toEqual({})
  })
})
