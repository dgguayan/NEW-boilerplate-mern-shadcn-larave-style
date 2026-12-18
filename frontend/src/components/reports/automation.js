// What the schedule, alert and share dialogs send, and what the Automations rows say. Pure, so it is tested without a browser.
import { DateTime } from "luxon"

import { entryOf, measureOptions } from "./builder.js"
import { formatValue } from "./format.js"
import { reportHref } from "./drill.js"
import { changeGoal, isMoneyGoal } from "./goalView.js"
import { PRESETS } from "./params.js"

const ROLES = ["user", "manager", "admin", "superadmin"]

/** Every signed-in role may schedule and set alerts (the server keeps money from role `user`). */
export const canAutomate = (role) => ROLES.includes(role)
/** Share links are for managers and administrators. */
export const canShareLinks = (role) => ROLES.indexOf(role) >= 1

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

// ---------------------------------------------------------------- times, always with their zone

const zoneOk = (zone) => Boolean(zone) && DateTime.local().setZone(zone).isValid

/** "Mon 21 Dec 2026, 8:00 AM (Asia/Manila)": the instant in the zone given, and the zone named. "—" for nothing. */
export function formatInZone(value, zone = "UTC") {
  const name = zoneOk(zone) ? zone : "UTC"
  const at = value ? DateTime.fromISO(String(value), { zone: name }) : null
  if (!at?.isValid) return "—"
  return `${at.setLocale("en-US").toFormat("ccc d LLL yyyy, h:mm a")} (${name})`
}

const hourText = (hour) => DateTime.fromObject({ hour: Number(hour) || 0 }, { zone: "UTC" }).setLocale("en-US").toFormat("h:mm a")

// ---------------------------------------------------------------- schedules

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((label, i) => ({ value: i + 1, label }))
export const FREQUENCIES = [{ value: "daily", label: "Every day" }, { value: "weekly", label: "Every week" }, { value: "monthly", label: "Every month" }]

export const emptySchedule = (zone) => ({ frequency: "weekly", weekday: 1, monthDay: 1, hour: 8, timeZone: zone, recipients: [] })

const whole = (value, min, max) => value !== "" && value !== null && value !== undefined && Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max

/** "" when the schedule can be saved, else what is missing. */
export function scheduleBlock(draft) {
  if (!whole(draft.hour, 0, 23)) return "Choose an hour from 0 to 23."
  if (!draft.timeZone) return "Choose a time zone."
  if (draft.frequency === "weekly" && !whole(draft.weekday, 1, 7)) return "Choose a weekday."
  if (draft.frequency === "monthly" && !whole(draft.monthDay, 1, 28)) return "Choose a day of the month between 1 and 28."
  if (!draft.recipients.length) return "Choose at least one person to send it to."
  return ""
}

/** The body of POST (with a target) and PATCH (without). Only the day its frequency uses is sent. */
export function scheduleBody(draft, target) {
  return {
    ...(target || {}),
    frequency: draft.frequency,
    ...(draft.frequency === "weekly" && { weekday: Number(draft.weekday) }),
    ...(draft.frequency === "monthly" && { monthDay: Number(draft.monthDay) }),
    hour: Number(draft.hour),
    timeZone: draft.timeZone,
    recipients: draft.recipients,
  }
}

export const scheduleToDraft = (schedule) => ({
  frequency: schedule.frequency, weekday: schedule.weekday || 1, monthDay: schedule.monthDay || 1, hour: schedule.hour, timeZone: schedule.timeZone, recipients: schedule.recipients.map((r) => r.id),
})

/** "Every Friday at 5:00 PM (Asia/Manila)" */
export function scheduleText(schedule) {
  const when = `${hourText(schedule.hour)} (${schedule.timeZone})`
  if (schedule.frequency === "daily") return `Every day at ${when}`
  if (schedule.frequency === "weekly") return `Every ${WEEKDAYS.find((d) => d.value === schedule.weekday)?.label || "week"} at ${when}`
  return `On day ${schedule.monthDay} of every month at ${when}`
}

const PAUSE_REASON = {
  "report-unavailable": "its report or dashboard is deleted or isn’t shared with its owner any more",
  "owner-inactive": "its owner’s account is inactive",
  "bad-schedule": "its time can’t be worked out",
}

export const nextRunText = (schedule) => (schedule.active ? formatInZone(schedule.nextRunAt, schedule.timeZone) : "Paused")
export const lastRunText = (schedule) => (schedule.lastRunAt ? formatInZone(schedule.lastRunAt, schedule.timeZone) : "Not run yet")

/** Why a schedule is paused, and the last error it kept: "" when there is nothing to say. */
export function scheduleState(schedule) {
  const parts = []
  if (!schedule.active) {
    const reason = PAUSE_REASON[schedule.pausedReason]
    parts.push(reason ? `Paused: ${reason}.${schedule.pausedReason === "bad-schedule" ? " Edit the time, then resume it." : ""}` : "Paused. Resume it to send again.")
  }
  if (schedule.lastError) parts.push(`Last run: ${schedule.lastError}`)
  return parts.join(" ")
}

/** What Run now did, from the API's `{ sent, skipped: [names], failed, paused, pausedReason }`. */
export function runNowOutcome({ sent = 0, skipped = [], failed = 0, paused = false, pausedReason = null }) {
  if (paused) {
    const reason = PAUSE_REASON[pausedReason]
    return { tone: "error", text: `Nothing was sent. The schedule was paused${reason ? ` because ${reason}` : ""}.` }
  }
  const parts = []
  if (sent > 0) parts.push(`Sent to ${plural(sent, "person", "people")}.`)
  if (skipped.length) parts.push(`Not sent to ${skipped.join(", ")}: they can’t open this report.`)
  if (failed > 0) parts.push(`Couldn’t send to ${plural(failed, "person", "people")}.`)
  if (!parts.length) return { tone: "warning", text: "Nothing was sent." }
  return { tone: failed > 0 ? "error" : skipped.length ? "warning" : "success", text: parts.join(" ") }
}

// ---------------------------------------------------------------- alerts

export const RANGE_CHOICES = PRESETS.filter((p) => p.value !== "custom")
export const CONDITIONS = [{ value: "above", label: "Goes above" }, { value: "below", label: "Falls below" }, { value: "changeBy", label: "Changes by (percent)" }]
export const CHECKS = [{ value: "hour", label: "Every hour" }, { value: "day", label: "Every day" }]

export const emptyAlert = (zone) => ({
  name: "", dataset: "", measure: "", dateField: "", filters: {}, range: "last90", condition: "above", threshold: "", timeZone: zone, checkEvery: "day", cooldownHours: 24, recipients: [],
})

const clean = (filters = {}) => Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== "" && value !== null && value !== undefined))

/** The form’s dataset/measure choices: the same rules as a goal (a single number, one currency for money). */
export const changeAlert = changeGoal

/** "" when the alert can be saved, else what is missing. */
export function alertBlock(catalog, draft) {
  if (!draft.name.trim()) return "Give the alert a name."
  if (!draft.dataset || !draft.measure) return "Pick what to measure."
  if (entryOf(catalog, draft.dataset)?.kind === "special") return "Pick a measure that gives one number, not a report with several rows."
  if (isMoneyGoal(catalog, draft) && !/^[A-Z]{3}$/.test(String(draft.filters.currency || ""))) return "Choose one currency for a money alert."
  const threshold = Number(draft.threshold)
  if (draft.threshold === "" || draft.threshold === null || !Number.isFinite(threshold)) return "Enter a number for the threshold."
  if (draft.condition === "changeBy" && !(threshold > 0)) return "A change threshold is a percentage above 0."
  if (!whole(draft.cooldownHours, 0, 720)) return "Wait between 0 and 720 hours before it can alert again."
  if (!RANGE_CHOICES.some((r) => r.value === draft.range)) return "Choose a range that moves with time, such as the last 30 days."
  if (!draft.recipients.length) return "Choose at least one person to notify."
  return ""
}

/** The body of POST and PATCH /reports/alerts. The range is a preset, so it moves with time. */
export function alertBody(draft) {
  return {
    name: draft.name.trim(),
    config: { dataset: draft.dataset, measure: draft.measure, ...(draft.dateField && { dateField: draft.dateField }), filters: clean(draft.filters), range: { preset: draft.range } },
    condition: draft.condition,
    threshold: Number(draft.threshold),
    timeZone: draft.timeZone || "UTC",
    checkEvery: draft.checkEvery,
    cooldownHours: Number(draft.cooldownHours),
    recipients: draft.recipients,
  }
}

export const alertToDraft = (alert) => ({
  name: alert.name, dataset: alert.config.dataset, measure: alert.config.measure, dateField: alert.config.dateField || "", filters: { ...alert.config.filters },
  range: alert.config.range?.preset || "last90", condition: alert.condition, threshold: String(alert.threshold), timeZone: alert.timeZone, checkEvery: alert.checkEvery,
  cooldownHours: alert.cooldownHours, recipients: alert.recipients.map((r) => r.id),
})

/** The query that shows the value the alert would read now: its range, in its zone. */
export const alertNowQuery = (draft) => ({ dataset: draft.dataset, measure: draft.measure, ...(draft.dateField && { dateField: draft.dateField }), filters: clean(draft.filters), range: { preset: draft.range }, zone: draft.timeZone || "UTC" })

/** "Above $10,000.00", "Below 3", "Changes by 12.5% or more": the measure's own unit. */
export function conditionText(alert, catalog) {
  if (alert.condition === "changeBy") return `Changes by ${alert.threshold}% or more`
  const format = measureOptions(entryOf(catalog, alert.config?.dataset)).find((m) => m.key === alert.config?.measure)?.format
  const value = formatValue(alert.threshold, format, alert.config?.filters?.currency)
  return `${alert.condition === "above" ? "Above" : "Below"} ${value}`
}

/** Why an alert can’t be read or isn’t running: "" when there is nothing to say. */
export function alertState(alert) {
  if (alert.unavailable === "money") return "You can’t see this alert’s figures: it needs access to money figures."
  if (alert.unavailable) return "You no longer have access to this alert’s data."
  if (!alert.active) return alert.lastError ? `Off. Last check: ${alert.lastError}` : "Off"
  return alert.lastError ? `Last check: ${alert.lastError}` : ""
}

// ---------------------------------------------------------------- share links

export const SHARE_DAYS = [{ value: 1, label: "1 day" }, { value: 7, label: "7 days" }, { value: 30, label: "30 days" }]
export const SHARE_WARNING = "Anyone with this link can read these figures until it expires."

/** What the owner is told before choosing Create link. `money` is true, false, or null when it can’t be told. */
export function shareNotes({ money }) {
  const notes = ["Names of people and clients in the figures are visible to anyone with the link."]
  if (money === true) notes.push("This report holds money figures, and they will be visible too.")
  else if (money === null) notes.push("It may include money figures, and they would be visible too.")
  notes.push("It is a snapshot of today’s figures: it doesn’t change, and you can turn it off at any time.")
  notes.push("Nothing is shared until you choose Create link.")
  return notes
}

export const shareBody = (target, days, timeZone) => ({ ...target, days, timeZone })

export const shortenedWidgets = (count) => (count > 0 ? `${plural(count, "widget was", "widgets were")} left out because you can’t open ${count === 1 ? "its" : "their"} figures.` : "")

/** One line for a link’s state in the list. */
export function linkStatus(link, zone) {
  if (link.status === "revoked") return "Turned off"
  if (link.status === "expired") return `Expired ${formatInZone(link.expiresAt, zone)}`
  if (link.status === "unavailable") return "Not working: the report, or your access to it, has changed."
  return `Expires ${formatInZone(link.expiresAt, zone)}`
}

/** Whether a report or dashboard holds money, from its config(s) and the catalog: true, false, or null when unknown. */
export function holdsMoney(catalog, configs) {
  if (!catalog || !configs) return null
  let unknown = false
  for (const config of configs) {
    const entry = entryOf(catalog, config?.dataset)
    if (!entry) { unknown = true; continue }
    if (entry.money || measureOptions(entry).find((m) => m.key === config.measure)?.money) return true
  }
  return unknown ? null : false
}

// ---------------------------------------------------------------- notifications

/**
 * Where a notification opens. A scheduled report opens the link it carries (its snapshot, or Reports for a skipped or paused notice);
 * an alert opens the records behind its figure, marked as coming from Reports like any other drill.
 */
export const notificationLink = (item) => {
  // A notice that says something stopped or was skipped carries only "/reports": it belongs next to the lists that show why.
  if (item.link === "/reports") return "/reports?tab=saved"
  return item.type === "report_alert" ? reportHref(item.link) : item.link
}

// ---------------------------------------------------------------- telling the panel

export const AUTOMATIONS_CHANGED = "reports:automations-changed"
/** A schedule, alert or link was made or changed from a menu elsewhere: the Automations panel, if it is on screen, reads its lists again. */
export const announceAutomationsChanged = () => window.dispatchEvent(new Event(AUTOMATIONS_CHANGED))

// ---------------------------------------------------------------- fix round

// Compared whatever the key order: a filter switched away and back must not look like a change.
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v)
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
const settled = (body) => ({ ...body, ...(body.recipients && { recipients: [...body.recipients].sort() }) })

/**
 * What to PATCH: only the fields whose value differs from `before`, both made by the same body builder. Sending the whole form would clear an
 * alert’s cooldown (the server restarts it whenever its config is sent) and run it at once. `{}` means nothing changed.
 */
export function changedBody(before, after) {
  const a = settled(before)
  const b = settled(after)
  return Object.fromEntries(Object.entries(b).filter(([key, value]) => !same(value, a[key])))
}

/** People chosen but absent from the member list (deactivated since), as removable rows with the name stored with the schedule or alert. */
export function missingRecipients(members, ids, known = []) {
  if (!members) return []
  const present = new Set(members.map((m) => m.id))
  return ids.filter((id) => !present.has(id)).map((id) => ({ id, name: known.find((k) => k.id === id)?.name || "A former member" }))
}

/** The schedule as Run now left it: a run that paused it says so in the dialog too, so Pause is not offered on a paused schedule. */
export const afterRunNow = (schedule, result) => (result?.paused ? { ...schedule, active: false, pausedReason: result.pausedReason ?? null } : schedule)

export const UNKNOWN_OUTCOME = "The server didn’t answer in time, so we can’t tell whether this worked. It may take a couple of minutes to appear. The lists have been reloaded: check Automations in Saved before trying again."
/** A request that never got an answer (a timeout, a lost connection): its outcome is unknown, not a failure. A cancelled one is neither. */
export const unknownOutcome = (err) => (err?.response ? [502, 503, 504].includes(err.response.status) : err?.code !== "ERR_CANCELED" && err?.name !== "CanceledError")
