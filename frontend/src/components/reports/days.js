import { formatDate } from "@/components/clients/format.js"

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** The calendar day a date-only value names, or "". Older records keep theirs as "2026-11-04T00:00:00.000Z", which is still 4 November in every zone. */
export function calendarDay(value) {
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(String(value ?? ""))?.[1]
  const date = day && new Date(`${day}T00:00:00Z`)
  return date && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : ""
}

/** A stored range with its days as days; a preset (or nothing) as it is. */
export function calendarRange(range) {
  const from = calendarDay(range?.from)
  const to = calendarDay(range?.to)
  return from && to ? { from, to } : range
}

const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })

/** A day string (`2026-03-01`) is a UTC day: shown as that day in any zone. A full timestamp is shown the usual way. */
export const formatDay = (value) => (typeof value === "string" && DAY.test(value) ? dayFormat.format(new Date(`${value}T00:00:00Z`)) : formatDate(value))
