import { DateTime } from 'luxon';
import { resolveRange } from './range.js';

// Links from a figure to the records it counts. The frontend reads them in `components/reports/drill.js`; the two share
// these names. A link never opens more than its figure without saying so: what the page can't apply goes in `miss`
// (a comma list), and the page tells the reader.

const OTHER = '__other';
/** A group with no value (no owner, no date): pages that can list those records read it, the rest say they can't. */
export const NONE = '~none';

/** A link into a module page: empty values drop out of the query string. */
export function drillPath(base, params = {}, misses = []) {
  const missing = new Set(misses.filter(Boolean));
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === OTHER) missing.add('group'); // the rest of the groups, folded together: no page can list them
    else if (value != null && value !== '') search.set(key, String(value));
  }
  if (missing.size) search.set('miss', [...missing].join(','));
  const text = search.toString();
  return text ? `${base}?${text}` : base;
}

/** `pick(name)`: the group's own value (a group with none is `NONE`), else the report's filter on that field. */
export const pickFrom = (keys, query = {}) => (name) => {
  if (keys[name] !== undefined) return keys[name] === null ? NONE : keys[name];
  return query.filters?.[name];
};

/** The report's range as inclusive days in its zone, narrowed to the time bucket the figure is for. */
export function drillDays(query = {}, bucket) {
  const zone = query.zone || 'UTC';
  const { start, end } = resolveRange({ ...(query.range || {}) }, zone);
  const from = DateTime.fromJSDate(start, { zone }).toISODate();
  const to = DateTime.fromJSDate(end, { zone }).minus({ days: 1 }).toISODate();
  if (!bucket || !query.interval) return [from, to];
  const last = DateTime.fromISO(bucket, { zone }).plus({ [`${query.interval}s`]: 1 }).minus({ days: 1 }).toISODate();
  return [bucket > from ? bucket : from, last < to ? last : to];
}

/** `{ <name>From, <name>To, zone }` for a range of days. */
export const daysAs = (name, query, bucket) => {
  const [from, to] = drillDays(query, bucket);
  return { [name ? `${name}From` : 'from']: from, [name ? `${name}To` : 'to']: to, zone: query.zone };
};

/**
 * The dates a dataset's figure is bounded by. `names` maps each date field to the name its page knows it by. A field that
 * starts with an underscore stands for "as of now" and bounds nothing.
 */
export function datesOf(names, fallback, keys, query = {}) {
  const field = query.dateField || fallback;
  return field.startsWith('_') ? {} : daysAs(names[field], query, keys.date);
}
