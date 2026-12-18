import { DateTime } from 'luxon';
import { MAX_ANALYTICS_DAYS } from '../analytics.service.js';

export const PRESETS = ['today', 'last7', 'last30', 'last90', 'thisMonth', 'lastMonth', 'thisQuarter', 'lastQuarter', 'thisYear', 'lastYear', 'ytd', 'custom'];
export const INTERVALS = ['day', 'week', 'month', 'quarter', 'year'];
export const DEFAULT_PRESET = 'last90';

const fail = (message) => Object.assign(new Error(message), { status: 422 });

/**
 * The calendar day a date-only value names ("2026-11-04"), or null when there is none. A day is never read as an instant:
 * older records keep theirs as "2026-11-04T00:00:00.000Z", which is still 4 November, also west of Greenwich.
 */
export function calendarDay(value) {
  const text = (value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : String(value ?? '')).trim();
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(text)?.[1];
  return day && DateTime.fromISO(day, { zone: 'UTC' }).isValid ? day : null;
}

const parseDay = (value, zone, name) => {
  const day = DateTime.fromISO(calendarDay(value) || '', { zone });
  if (!day.isValid) throw fail(`The “${name}” date isn’t valid.`);
  return day.startOf('day');
};

const label = (start, end, zone) => {
  const first = DateTime.fromJSDate(start, { zone });
  const last = DateTime.fromJSDate(end, { zone }).minus({ days: 1 });
  const sameYear = first.year === last.year;
  const from = first.toFormat(sameYear ? 'MMM d' : 'MMM d, yyyy');
  return first.hasSame(last, 'day') ? last.toFormat('MMM d, yyyy') : `${from} – ${last.toFormat('MMM d, yyyy')}`;
};

// Start and (exclusive) end of a preset, as zoned DateTimes.
function presetSpan(preset, now) {
  const today = now.startOf('day');
  const tomorrow = today.plus({ days: 1 });
  switch (preset) {
    case 'today': return [today, tomorrow];
    case 'last7': return [tomorrow.minus({ days: 7 }), tomorrow];
    case 'last30': return [tomorrow.minus({ days: 30 }), tomorrow];
    case 'last90': return [tomorrow.minus({ days: 90 }), tomorrow];
    case 'thisMonth': return [now.startOf('month'), now.startOf('month').plus({ months: 1 })];
    case 'lastMonth': return [now.startOf('month').minus({ months: 1 }), now.startOf('month')];
    case 'thisQuarter': return [now.startOf('quarter'), now.startOf('quarter').plus({ quarters: 1 })];
    case 'lastQuarter': return [now.startOf('quarter').minus({ quarters: 1 }), now.startOf('quarter')];
    case 'thisYear': return [now.startOf('year'), now.startOf('year').plus({ years: 1 })];
    case 'lastYear': return [now.startOf('year').minus({ years: 1 }), now.startOf('year')];
    case 'ytd': return [now.startOf('year'), tomorrow];
    default: return null;
  }
}

/**
 * Resolve a preset or custom range in the viewer's zone. `end` is exclusive; a custom `to`
 * includes that whole day. `previous` is the comparison span, or null.
 */
export function resolveRange({ preset, from, to, compare } = {}, zone = 'UTC', now = new Date()) {
  const here = DateTime.fromJSDate(now, { zone });
  if (!here.isValid) throw fail('Unknown time zone.');
  let start;
  let end;
  if (from || to || preset === 'custom') {
    if (!from || !to) throw fail('A custom range needs both a start and an end date.');
    start = parseDay(from, zone, 'from');
    end = parseDay(to, zone, 'to').plus({ days: 1 });
  } else {
    const span = presetSpan(preset || DEFAULT_PRESET, here);
    if (!span) throw fail('Unknown range.');
    [start, end] = span;
  }
  if (!(start < end)) throw fail('The range end must be after its start.');
  const days = Math.round((end.toMillis() - start.toMillis()) / 86_400_000);
  if (days > MAX_ANALYTICS_DAYS) throw fail(`The range can span at most ${MAX_ANALYTICS_DAYS} days.`);

  let previous = null;
  if (compare === 'previous') previous = { start: start.minus({ days }), end: start };
  else if (compare === 'year') previous = { start: start.minus({ years: 1 }), end: end.minus({ years: 1 }) };
  return {
    start: start.toJSDate(),
    end: end.toJSDate(),
    previous: previous && { start: previous.start.toJSDate(), end: previous.end.toJSDate() },
    label: label(start.toJSDate(), end.toJSDate(), zone),
  };
}

// The local-start date of the bucket holding `date`.
export const bucketKey = (date, interval, zone) => DateTime.fromJSDate(date, { zone }).startOf(interval).toISODate();

/** Buckets covering [start, end). Weeks start Monday; keys are the bucket's local start date. */
export function buckets(start, end, interval, zone = 'UTC') {
  if (!INTERVALS.includes(interval)) throw fail('Unknown interval.');
  if (!DateTime.now().setZone(zone).isValid) throw fail('Unknown time zone.');
  const unit = `${interval}s`;
  const list = [];
  let cursor = DateTime.fromJSDate(start, { zone }).startOf(interval);
  while (cursor.toMillis() < end.getTime()) {
    const next = cursor.plus({ [unit]: 1 });
    list.push({ key: cursor.toISODate(), start: cursor.toJSDate(), end: next.toJSDate() });
    cursor = next;
  }
  return list;
}
