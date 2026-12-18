import { formatDate } from "@/components/clients/format.js"

const DAY = /^\d{4}-\d{2}-\d{2}$/
const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })

/** A day string (`2026-03-01`) is a UTC day: shown as that day in any zone. A full timestamp is shown the usual way. */
export const formatDay = (value) => (typeof value === "string" && DAY.test(value) ? dayFormat.format(new Date(`${value}T00:00:00Z`)) : formatDate(value))
