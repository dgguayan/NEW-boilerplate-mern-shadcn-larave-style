// What a dashboard's range and filters bar does to each widget. The bar's choices live in the address, under the names the
// Reports page already uses (`range`, `from`, `to`, `compare`, `owner`, `team`, `client`, `tag`, `currency`) plus `off`. A
// dashboard can also store a range and filters of its own; those are what the bar starts from. Pure, so it is tested without a browser.
import { entryOf } from "./builder.js"
import { calendarRange } from "./days.js"
import { COMPARES, FILTER_KEYS, offKeys, PRESETS } from "./params.js"
import { isAsOfView } from "./views.jsx"

const DAY = /^\d{4}-\d{2}-\d{2}$/
const FILTER_LABELS = { owner: "Owner", team: "Team", client: "Client", tag: "Tag", currency: "Currency" }
const PRESET_KEYS = PRESETS.filter((p) => p.value !== "custom").map((p) => p.value)

const clean = (value) => (typeof value === "string" ? value.trim() : "")
const sameRange = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

function storedRange(range) {
  if (range?.preset && PRESET_KEYS.includes(range.preset)) return { preset: range.preset }
  const days = calendarRange(range)
  return days?.from && DAY.test(days.from) && DAY.test(days.to) ? { from: days.from, to: days.to } : null
}

function storedFilters(filters) {
  const out = {}
  for (const key of FILTER_KEYS) {
    const value = typeof filters?.[key] === "string" ? filters[key].trim() : ""
    if (value) out[key] = key === "currency" ? value.toUpperCase() : value
  }
  return out
}

/**
 * The dashboard's range, comparison and filters as they apply now: the address's choices over what the dashboard stores.
 * `range` is null when every widget keeps its own. `range=own` in the address switches a stored range off, `off=owner` a stored filter.
 */
export function readOverride(searchParams, dashboard) {
  const kept = storedRange(dashboard?.range)
  const stored = storedFilters(dashboard?.filters)
  const rangeParam = clean(searchParams.get("range"))
  const from = clean(searchParams.get("from"))
  const to = clean(searchParams.get("to"))
  let range = kept
  if (rangeParam === "own") range = null
  else if (rangeParam === "custom") range = DAY.test(from) && DAY.test(to) ? { from, to } : kept
  else if (PRESET_KEYS.includes(rangeParam)) range = { preset: rangeParam }
  const compareParam = clean(searchParams.get("compare"))
  const compare = range && COMPARES.some((c) => c.value === compareParam) ? compareParam : ""
  const off = offKeys(searchParams.get("off") || "")
  const filters = Object.fromEntries(Object.entries(stored).filter(([key]) => !off.includes(key)))
  for (const key of FILTER_KEYS) {
    const value = clean(searchParams.get(key))
    if (value) filters[key] = key === "currency" ? value.toUpperCase() : value
  }
  // "Custom range" is chosen but its days are not both there yet: the widgets wait, the bar shows the two day fields.
  const custom = rangeParam === "custom" ? { from: DAY.test(from) ? from : "", to: DAY.test(to) ? to : "" } : null
  return { range, compare, filters, custom, active: Boolean(range) || Object.keys(filters).length > 0 }
}

/** The address after the bar changes (`patch` has `range`, `from`, `to`, `compare` or a filter key; "" clears it). Anything the dashboard already stores is not repeated. */
export function writeOverride(searchParams, patch, dashboard) {
  const now = readOverride(searchParams, dashboard)
  const kept = storedRange(dashboard?.range)
  const stored = storedFilters(dashboard?.filters)
  const next = new URLSearchParams()

  let range = now.range
  let custom = now.custom
  if ("range" in patch) {
    if (patch.range === "") {
      range = null
      custom = null
    } else if (patch.range === "custom") custom = { from: patch.from ?? "", to: patch.to ?? "" }
    else {
      range = { preset: patch.range }
      custom = null
    }
  } else if ("from" in patch || "to" in patch) {
    const base = custom || (range?.from ? { from: range.from, to: range.to } : { from: "", to: "" })
    custom = { from: "from" in patch ? patch.from : base.from, to: "to" in patch ? patch.to : base.to }
  }
  if (custom) {
    next.set("range", "custom")
    if (custom.from) next.set("from", custom.from)
    if (custom.to) next.set("to", custom.to)
    if (DAY.test(custom.from) && DAY.test(custom.to)) range = { from: custom.from, to: custom.to }
  } else if (range === null) {
    if (kept) next.set("range", "own")
  } else if (!sameRange(range, kept)) next.set("range", range.preset || "custom")

  const compare = "compare" in patch ? patch.compare : now.compare
  if (compare && range) next.set("compare", compare)

  const off = []
  for (const key of FILTER_KEYS) {
    const value = key in patch ? clean(patch[key]) : now.filters[key] || ""
    if (value) {
      if (stored[key] !== value) next.set(key, value)
    } else if (stored[key]) off.push(key)
  }
  if (off.length) next.set("off", off.join(","))
  return next
}

/** Every setting the bar reads, so a link that resets it can drop them all. */
export const OVERRIDE_KEYS = ["range", "from", "to", "compare", "off", ...FILTER_KEYS]

/** What the dashboard stores for these settings (the body of a PATCH). */
export const storedOverride = (override) => ({ range: override.range, filters: override.filters })

/** Whether the bar shows something other than what the dashboard stores. */
export function differsFromStored(override, dashboard) {
  return !sameRange(override.range, storedRange(dashboard?.range)) || JSON.stringify(override.filters) !== JSON.stringify(storedFilters(dashboard?.filters))
}

/** "Last 30 days", "Jan 1 to Jan 31" or "" for the bar's range. */
export function overrideRangeLabel(range) {
  if (!range) return ""
  if (range.preset) return PRESETS.find((p) => p.value === range.preset)?.label || ""
  return `${range.from} to ${range.to}`
}

/**
 * How one widget runs on the dashboard. `config` is the widget's own (inline) or its saved report's. The bar's range replaces the
 * widget's range (with its comparison), except for an "as of now" widget, which has none. A bar filter applies only where the widget's
 * dataset has it; the rest are named in `ignored`. Returns the card's `query`, the `params` its export is labelled with, and the notes.
 */
export function widgetPlan(config, override, catalog) {
  const asOf = isAsOfView(config.view)
  const own = { ...config }
  const entry = entryOf(catalog, config.dataset)
  const supported = new Set((entry?.filters || []).map((f) => f.key))
  const ignored = []
  const filters = { ...(config.filters || {}) }
  for (const [key, value] of Object.entries(override.filters)) {
    if (supported.has(key)) filters[key] = value
    else ignored.push(FILTER_LABELS[key] || key)
  }
  const useRange = Boolean(override.range) && !asOf
  const range = useRange ? override.range : calendarRange(own.range)
  const compare = useRange ? override.compare || undefined : own.compare
  const { view, ...rest } = own
  const query = { ...rest, ...(view && { view }), ...(range && { range }), compare, filters }
  if (!compare) delete query.compare
  if (!range) delete query.range
  const params = {
    range: asOf ? "today" : range?.from ? "custom" : range?.preset || "last90",
    from: range?.from || "",
    to: range?.to || "",
    compare: compare || "",
    asOf,
    ...Object.fromEntries(FILTER_KEYS.filter((key) => filters[key] != null && filters[key] !== "").map((key) => [key, String(filters[key])])),
  }
  return { query, params, asOf, ignored, ranged: useRange }
}

/** The quiet line under a widget: "As of now", and which bar filters do not apply to it. */
export function widgetNotes(plan) {
  const notes = []
  if (plan.asOf) notes.push("As of now")
  if (plan.ignored.length) notes.push(`${plan.ignored.join(", ")} ${plan.ignored.length === 1 ? "filter doesn’t" : "filters don’t"} apply here.`)
  return notes
}

/** The body `runSaved` takes for a card body: the widget's effective range and comparison (`null` for none), its filters and the zone. */
export const savedRunBody = (body) => ({ ...(body.range && { range: body.range }), compare: body.compare || null, filters: body.filters || {}, zone: body.zone })
