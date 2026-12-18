// What a goal card says and what the goal form sends. Pure, so it is tested without a browser.
import { DateTime } from "luxon"
import { datasetGroups, entryOf, measureOptions } from "./builder.js"
import { formatValue } from "./format.js"

export const STATUS = {
  reached: { label: "Reached", tone: "good" },
  onTrack: { label: "On track", tone: "good" },
  behind: { label: "Behind", tone: "bad" },
}
export const PERIODS = [
  { value: "month", label: "Month", preset: "thisMonth" },
  { value: "quarter", label: "Quarter", preset: "thisQuarter" },
  { value: "year", label: "Year", preset: "thisYear" },
]

/** Managers and administrators create goals; the server says no to everyone else. */
export const canCreateGoals = (role) => ["manager", "admin", "superadmin"].includes(role)

/** The row is hidden when there is nothing to show and nothing this viewer could add. */
export const showGoalsRow = (goals, role) => goals === null ? true : goals.length > 0 || canCreateGoals(role)

/** "May 2026", "Q2 2026" or "2026": the period the goal is measuring, in the goal's own time zone. */
export function periodLabel(period, periodStart, zone = "UTC") {
  const start = DateTime.fromISO(String(periodStart), { zone })
  if (!start.isValid) return ""
  if (period === "year") return start.toFormat("yyyy")
  if (period === "quarter") return `Q${start.quarter} ${start.year}`
  return start.toFormat("LLLL yyyy")
}

/** "Time zone: Asia/Manila" when the goal measures in a zone other than the viewer's, else "". */
export const zoneNote = (goalZone, viewerZone) => (goalZone && goalZone !== viewerZone ? `Measured in ${goalZone}` : "")

/** The bar's width, held between 0 and 100 (a goal can be beaten). */
export const barWidth = (pct) => Math.min(100, Math.max(0, Number(pct) || 0))

/** "$8,200 of $10,000" */
export function amountText(current, target) {
  return `${formatValue(current.value, current.format, current.currency)} of ${formatValue(target, current.format, current.currency)}`
}

/** Why the status is what it is, in words: "82% of the target, 60% of the month gone." */
export function statusDetail(current, period) {
  const gone = Math.round((current.elapsed || 0) * 100)
  const pct = Math.round(current.pct || 0)
  if (current.status === "reached") return `${pct}% of the target.`
  return `${pct}% of the target, ${gone}% of the ${period} gone.`
}

/** The points of the past-periods sparkline: oldest first, the last is the period in progress. */
export function sparkRows(history = [], period, zone) {
  return history.map((item, index) => ({ index, value: item.value, target: item.target, label: periodLabel(period, item.periodStart, zone) }))
}

// ---------------------------------------------------------------- the form

/** Datasets a goal can measure: not the reports with several rows. */
export const goalGroups = (catalog) => datasetGroups(catalog).map((g) => ({ ...g, items: g.items.filter((i) => !i.special) })).filter((g) => g.items.length)

export const emptyGoal = () => ({ name: "", dataset: "", measure: "", dateField: "", filters: {}, target: "", period: "month", timeZone: "", visibility: "private", teamId: "" })

const clean = (filters = {}) => Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== "" && value !== null && value !== undefined))

/** Changing the dataset starts the measure, date field and filters over; changing the measure drops a currency it no longer needs. */
export function changeGoal(catalog, draft, patch) {
  const next = { ...draft, ...patch }
  if ("dataset" in patch && patch.dataset !== draft.dataset) {
    const entry = entryOf(catalog, patch.dataset)
    next.measure = ""
    next.dateField = entry?.defaultDateField || ""
    next.filters = {}
  }
  if (next.measure && !isMoneyGoal(catalog, next)) {
    const { currency, ...rest } = next.filters
    const dimension = (entryOf(catalog, next.dataset)?.filters || []).some((f) => f.key === "currency" && !f.moneyOnly)
    if (currency && !dimension) next.filters = rest
  }
  return next
}

export const isMoneyGoal = (catalog, draft) => Boolean(measureOptions(entryOf(catalog, draft.dataset)).find((m) => m.key === draft.measure)?.money)

/** "" when the form can be saved, else what is missing. */
export function goalBlock(catalog, draft) {
  if (!draft.name.trim()) return "Give the goal a name."
  if (!draft.dataset || !draft.measure) return "Pick what to measure."
  if (!(Number(draft.target) > 0)) return "Set a target above zero."
  if (isMoneyGoal(catalog, draft) && !/^[A-Z]{3}$/.test(String(draft.filters.currency || ""))) return "Choose one currency for a money goal."
  if (draft.visibility === "team" && !draft.teamId) return "Pick a team to share with."
  return ""
}

/** The body of POST and PATCH /reports/goals. */
export function goalBody(draft) {
  return {
    name: draft.name.trim(),
    config: { dataset: draft.dataset, measure: draft.measure, ...(draft.dateField && { dateField: draft.dateField }), filters: clean(draft.filters) },
    target: Number(draft.target),
    period: draft.period,
    timeZone: draft.timeZone || "UTC",
    visibility: draft.visibility,
    teamId: draft.visibility === "team" ? draft.teamId : null,
  }
}

/** A stored goal read back into the form. */
export const goalToDraft = (goal) => ({
  name: goal.name, dataset: goal.config.dataset, measure: goal.config.measure, dateField: goal.config.dateField || "", filters: { ...goal.config.filters },
  target: String(goal.target), period: goal.period, timeZone: goal.timeZone, visibility: goal.visibility, teamId: goal.teamId || "",
})

/** The query that shows today's value for the form's choices: this period so far, in the goal's zone. */
export function todayQuery(draft) {
  const { preset } = PERIODS.find((p) => p.value === draft.period) || PERIODS[0]
  return { dataset: draft.dataset, measure: draft.measure, ...(draft.dateField && { dateField: draft.dateField }), filters: clean(draft.filters), range: { preset }, zone: draft.timeZone || "UTC" }
}

/** Whether the form has enough chosen to ask for today's value. */
export const canPreview = (catalog, draft) => Boolean(draft.dataset && draft.measure) && (!isMoneyGoal(catalog, draft) || /^[A-Z]{3}$/.test(String(draft.filters.currency || "")))
