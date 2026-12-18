import mongoose from 'mongoose';
import { DateTime, IANAZone } from 'luxon';
import User from '../../models/User.model.js';
import { Client } from '../../models/Client.model.js';
import { Team } from '../../models/Team.model.js';
import Project from '../../models/Project.model.js';
import DocItem from '../../models/DocItem.model.js';
import { seesMoney } from '../clients/access.js';
import { allowedRole, getEntry } from './catalog.js';
import { bucketKey, buckets, INTERVALS, resolveRange } from './range.js';
import { applyView } from './views.js';

export const MAX_GROUPS = 50;
export const MAX_TIME_MS = 5000;
export const MONEY_DENIED = 'You don’t have access to money figures.';
export const TIMEOUT_MESSAGE = 'This report took too long. Try a shorter range or fewer groups.';
const OTHER = '__other';
// A ref group whose record is missing but that carries a plain-text name: `text:<name>`.
export const TEXT_KEY = 'text:';
const isText = (v) => typeof v === 'string' && v.startsWith(TEXT_KEY);
const TIME_DIM = 'date';

const fail = (message, status, code) => Object.assign(new Error(message), { status, ...(code && { code }) });
const oid = (value) => new mongoose.Types.ObjectId(String(value));
const round = (n, places) => Math.round(n * 10 ** places) / 10 ** places;
const humanize = (v) => String(v).replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());

// The model and the field that names a record, per `ref` type.
const REFS = {
  User: { model: User, field: 'name', missing: 'Former account' },
  Client: { model: Client, field: 'name', missing: 'Deleted' },
  Team: { model: Team, field: 'name', missing: 'Deleted' },
  Project: { model: Project, field: 'title', missing: 'Deleted' },
  DocItem: { model: DocItem, field: 'name', missing: 'Deleted' },
};

export const changeOf = (value, previous) => (previous ? round(((value - previous) / previous) * 100, 1) : null);

export const timeLabel = (key, interval, zone) => {
  const d = DateTime.fromISO(key, { zone });
  if (interval === 'month') return d.toFormat('MMM yyyy');
  if (interval === 'quarter') return `Q${d.quarter} ${d.year}`;
  if (interval === 'year') return String(d.year);
  return d.toFormat('MMM d');
};

// One number from several cells of the same group.
function combine(op, cells) {
  const n = cells.reduce((sum, c) => sum + c.n, 0);
  // The same conversation can be in two cells: distinct values are counted once over all of them, never added up.
  if (op === 'distinct') return { value: new Set(cells.flatMap((c) => c.seen)).size, n };
  if (op === 'min') return { value: Math.min(...cells.map((c) => c.value)), n };
  if (op === 'max') return { value: Math.max(...cells.map((c) => c.value)), n };
  if (op === 'avg') return { value: n ? cells.reduce((sum, c) => sum + c.value * c.n, 0) / n : 0, n };
  return { value: cells.reduce((sum, c) => sum + c.value, 0), n };
}

const accumulator = (measure) => {
  if (measure.op === 'count') return { $sum: 1 };
  // The values themselves are kept: two cells can share one, so their counts don't add up (see combine).
  if (measure.op === 'distinct') return { $addToSet: `$${measure.path}` };
  if (!['sum', 'avg', 'min', 'max'].includes(measure.op)) throw fail('Unknown measure.', 422);
  return { [`$${measure.op}`]: `$${measure.path}` };
};

function filterMatch(entry, filters) {
  const match = {};
  for (const [key, value] of Object.entries(filters)) {
    const dim = entry.dimensions[key];
    if (!dim || value == null || value === '' || !(entry.filters || []).includes(key)) continue;
    if (dim.kind === 'ref') {
      if (!mongoose.isValidObjectId(value)) throw fail(`The “${key}” filter isn’t valid.`, 422);
      match[dim.path] = oid(value);
    } else if (dim.kind === 'bool') match[dim.path] = value === true || value === 'true';
    else match[dim.path] = value;
  }
  return match;
}

export async function aggregate(model, pipeline) {
  try {
    return await model.aggregate(pipeline).option({ maxTimeMS: MAX_TIME_MS });
  } catch (err) {
    if (err?.code === 50 || err?.codeName === 'MaxTimeMSExpired') throw fail(TIMEOUT_MESSAGE, 422);
    throw err;
  }
}

// A field that holds a plain day (a project's due date, kept as midnight UTC) belongs to that day in every zone: the
// report's days are taken as they are named, and the buckets are cut in UTC.
const asPlainDays = (span, zone) => {
  const at = (date) => new Date(`${DateTime.fromJSDate(date, { zone }).toISODate()}T00:00:00Z`);
  return { start: at(span.start), end: at(span.end) };
};

// Aggregate one span into cells: { dims: [raw...], t?: bucketKey, c?: currency, value, n }.
// With `outside` (the groups that are shown, as `{ dims, c }`) the answer is what is in none of them, as “Other” cells.
async function cellsFor(ctx, asked, { dims, interval, outside }) {
  const { entry, measure, dateField, user, money } = ctx;
  const plainDay = (entry.plainDates || []).includes(dateField);
  const zone = plainDay ? 'UTC' : ctx.zone;
  const span = plainDay ? asPlainDays(asked, ctx.zone) : asked;
  const { model, match, pre = [] } = await entry.source(user, { dims, filters: ctx.filters }); // the dims let a source skip joins it doesn't need
  const base = { ...match };
  if (typeof base.tenantId === 'string') base.tenantId = oid(base.tenantId);
  const filters = filterMatch(entry, ctx.filters);
  if (ctx.currency && money) filters[entry.currencyPath] = ctx.currency;
  // A date that exists on the source rows (or can be bounded before `pre` reshapes them) is matched first,
  // so joins and unwinds in `pre` only run on rows inside the range. The exact match below still applies.
  const early = entry.earlyDate?.[dateField];
  const stages = [{ $match: base }, ...(early ? [{ $match: { [early]: { $gte: span.start, $lt: span.end } } }] : []), ...pre, { $match: { [dateField]: { $gte: span.start, $lt: span.end }, ...filters } }];
  const id = {};
  dims.forEach((key, i) => {
    const dim = entry.dimensions[key];
    if (dim.kind === 'tag') {
      stages.push({ $unwind: { path: `$${dim.path}`, preserveNullAndEmptyArrays: true } });
      if (filters[dim.path] !== undefined) stages.push({ $match: { [dim.path]: filters[dim.path] } });
    }
    id[`d${i}`] = `$${dim.path}`;
  });
  if (interval) id.t = { $dateTrunc: { date: `$${dateField}`, unit: interval, timezone: zone, startOfWeek: 'monday' } };
  if (money) id.c = `$${entry.currencyPath}`;
  if (outside) {
    // A record with two small tags is in two of the groups left over, and in “Other” once.
    const { t, c } = id;
    const shown = outside.map((g) => ({ ...Object.fromEntries(dims.map((key, i) => [entry.dimensions[key].path, g.dims[i]])), ...(money && { [entry.currencyPath]: g.c ?? null }) }));
    const rest = { ...(t && { t }), ...(c && { c }) };
    stages.push({ $match: { $nor: shown } }, { $group: { _id: { r: '$_id', ...rest }, v: { $first: measure.path ? `$${measure.path}` : null } } });
    for (const key of Object.keys(id)) delete id[key];
    for (const key of Object.keys(rest)) id[key] = `$_id.${key}`;
    stages.push({ $group: { _id: id, value: accumulator({ ...measure, path: 'v' }), n: { $sum: 1 } } });
  } else stages.push({ $group: { _id: id, value: accumulator(measure), n: { $sum: 1 } } });
  const rows = await aggregate(model, stages);
  return rows.map((row) => ({
    dims: dims.map((_, i) => (outside ? OTHER : row._id[`d${i}`] == null ? null : row._id[`d${i}`])),
    t: row._id.t ? bucketKey(row._id.t, interval, zone) : undefined,
    c: money ? row._id.c ?? undefined : undefined,
    value: measure.op === 'distinct' ? row.value.length : row.value ?? 0,
    ...(measure.op === 'distinct' && { seen: row.value.map(String) }),
    n: row.n,
  }));
}

// `currency` fixes which one the single `value` is in: the earlier period is read in the currency of the current one.
function totalsFrom(ctx, cells, currency) {
  if (!ctx.money) return { value: cells[0]?.value || 0 };
  const byCurrency = {};
  for (const c of cells) if (c.c) byCurrency[c.c] = (byCurrency[c.c] || 0) + c.value;
  const ranked = Object.entries(byCurrency).sort((a, b) => b[1] - a[1]);
  return { value: (currency ? byCurrency[currency] : ranked[0]?.[1]) || 0, byCurrency };
}

const totalCells = (ctx, span) => cellsFor(ctx, span, { dims: [], interval: null });
const topCurrency = (totals) => Object.entries(totals.byCurrency || {}).sort((a, b) => b[1] - a[1])[0]?.[0];

async function labelRefs(user, entry, dims, cells) {
  const wanted = {};
  dims.forEach((key, i) => {
    const dim = entry.dimensions[key];
    if (dim.kind !== 'ref') return;
    wanted[dim.ref] ||= new Set();
    for (const c of cells) if (c.dims[i] && c.dims[i] !== OTHER && !isText(c.dims[i])) wanted[dim.ref].add(String(c.dims[i]));
  });
  const names = {};
  await Promise.all(Object.entries(wanted).map(async ([ref, ids]) => {
    const { model, field } = REFS[ref];
    const found = ids.size ? await model.find({ _id: { $in: [...ids] }, tenantId: user.tenantId }).select(field).lean() : [];
    names[ref] = new Map(found.map((r) => [String(r._id), r[field]]));
  }));
  return names;
}

function labelOf(dim, value, names) {
  if (value === OTHER) return 'Other';
  if (isText(value)) return value.slice(TEXT_KEY.length);
  if (dim.kind === 'ref') return value == null ? dim.nullLabel || 'Unassigned' : names[dim.ref].get(String(value)) || REFS[dim.ref].missing;
  if (dim.kind === 'bool') return value ? 'Yes' : 'No';
  if (value == null) return dim.kind === 'tag' ? 'No tag' : 'None';
  return dim.labels?.[value] || humanize(value);
}

async function runDataset(user, query, entry, range) {
  const zone = query.zone || 'UTC';
  const measure = entry.measures?.[query.measure];
  if (!measure) throw fail('Unknown measure.', 422);
  if (measure.money && !seesMoney(user)) throw fail(MONEY_DENIED, 403, 'money');
  const dims = query.groupBy || [];
  for (const key of dims) if (!entry.dimensions[key]) throw fail(`“${key}” isn’t something this dataset can be grouped by.`, 422);
  if (new Set(dims).size !== dims.length) throw fail('Group by two different fields.', 422);
  const dateField = query.dateField || entry.defaultDateField;
  if (!(entry.dateFields || []).includes(dateField)) throw fail('Unknown date field.', 422);
  const interval = query.interval || null;
  if (interval && !INTERVALS.includes(interval)) throw fail('Unknown interval.', 422);
  const money = !!measure.money; // always split by currency; register() guarantees a currencyPath
  const ctx = { entry, measure, dateField, zone, user, money, filters: query.filters || {}, currency: query.filters?.currency };
  const cap = Math.min(query.limit || MAX_GROUPS, MAX_GROUPS);

  // Without groups or buckets the cells already are the totals: one aggregate instead of two.
  const plain = !dims.length && !interval;
  const [cells, previousCells, totalsAsked, previousTotalsAsked] = await Promise.all([
    cellsFor(ctx, range, { dims, interval }),
    range.previous ? cellsFor(ctx, range.previous, { dims, interval }) : null,
    plain ? null : totalCells(ctx, range),
    !plain && range.previous ? totalCells(ctx, range.previous) : null,
  ]);
  const totals = totalsFrom(ctx, plain ? cells : totalsAsked);
  const before = plain ? previousCells : previousTotalsAsked;
  // Both periods are read in one currency: the one asked for, else the biggest now, else (with nothing now) the biggest before.
  const inCurrency = money ? ctx.currency || topCurrency(totals) || (before && topCurrency(totalsFrom(ctx, before))) : undefined;
  const previousTotals = before ? totalsFrom(ctx, before, inCurrency) : null;

  // Group cap: the top groups by value (per currency), the rest folded into "Other".
  const seriesKey = (c) => JSON.stringify([...c.dims, c.c ?? null]);
  const series = new Map();
  for (const c of cells) {
    if (!series.has(seriesKey(c))) series.set(seriesKey(c), { dims: c.dims, c: c.c, cells: [] });
    series.get(seriesKey(c)).cells.push(c);
  }
  const ranked = [...series.entries()].map(([key, s]) => ({ key, ...s, total: combine(measure.op, s.cells).value }));
  const top = new Set();
  let truncated = false;
  if (dims.length) {
    for (const currency of new Set(ranked.map((s) => s.c))) {
      const group = ranked.filter((s) => s.c === currency).sort((a, b) => b.total - a.total);
      if (group.length > cap) truncated = true;
      for (const s of group.slice(0, cap)) top.add(s.key);
    }
  } else for (const s of ranked) top.add(s.key);
  const fold = (c) => (top.has(seriesKey(c)) ? c : { ...c, dims: dims.map(() => OTHER) });
  // A record can be in several tag groups, so what is left over can't be added up from them: it is asked for as a whole.
  const overlaps = truncated && dims.some((key) => entry.dimensions[key].kind === 'tag');
  const outside = ranked.filter((s) => top.has(s.key)).map(({ dims: d, c }) => ({ dims: d, c }));
  const rest = (list, span) => (overlaps && list ? cellsFor(ctx, span, { dims, interval, outside }).then((other) => [...list.filter((c) => top.has(seriesKey(c))), ...other]) : list);
  const [shownCells, shownBefore] = await Promise.all([rest(cells, range), rest(previousCells, range.previous)]);

  const bucketList = interval ? buckets(range.start, range.end, interval, zone) : null;
  const previousBucketKeys = interval && range.previous ? buckets(range.previous.start, range.previous.end, interval, zone).map((b) => b.key) : null;
  const merge = (list, mapT) => {
    const out = new Map();
    for (const raw of list || []) {
      const c = raw.dims.includes(OTHER) ? raw : fold(raw);
      const t = mapT ? mapT(c.t) : c.t;
      if (interval && t === undefined) continue;
      const key = `${seriesKey(c)}|${t ?? ''}`;
      if (!out.has(key)) out.set(key, { dims: c.dims, c: c.c, t, parts: [] });
      out.get(key).parts.push(c);
    }
    for (const entryCell of out.values()) Object.assign(entryCell, combine(measure.op, entryCell.parts));
    return out;
  };
  const current = merge(shownCells);
  const previous = shownBefore
    ? merge(shownBefore, interval ? (t) => bucketList[previousBucketKeys.indexOf(t)]?.key : null)
    : null;

  // Final series (top groups, then "Other"), each across every bucket when it is a time series.
  const finalSeries = new Map();
  for (const cell of current.values()) finalSeries.set(seriesKey(cell), { dims: cell.dims, c: cell.c });
  if (interval && !finalSeries.size) finalSeries.set('[null]', { dims: [], c: undefined });
  const names = await labelRefs(user, entry, dims, [...current.values()]);
  const orderOf = new Map(ranked.map((s) => [s.key, s.total]));
  const seriesList = [...finalSeries.entries()];
  const onlyCurrency = money && !ctx.currency && Object.keys(totals.byCurrency || {}).length < 2;
  const rows = [];
  for (const [key, s] of seriesList) {
    for (const bucket of bucketList || [{ key: undefined }]) {
      const cellKey = `${key}|${bucket.key ?? ''}`;
      const cell = current.get(cellKey);
      if (!cell && !bucketList) continue;
      const keys = {};
      dims.forEach((dim, i) => { keys[dim] = { value: s.dims[i], label: labelOf(entry.dimensions[dim], s.dims[i], names) }; });
      if (bucket.key) keys[TIME_DIM] = { value: bucket.key, label: timeLabel(bucket.key, interval, zone) };
      const value = round(cell?.value || 0, 2);
      const drillKeys = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.value]));
      // A money figure is in one currency, so its link is too. A page that can't filter by currency needn't say so when there is only one.
      const inMoney = money ? { currency: s.c, onlyCurrency } : {};
      const row = { keys, value, drill: entry.drill ? entry.drill({ ...drillKeys, ...inMoney }, query) : null };
      // Split into series, the row as a whole stands for every series: its link leaves the split out.
      const [whole] = interval ? [TIME_DIM] : dims;
      if (entry.drill && Object.keys(keys).length > 1) row.rowDrill = entry.drill({ [whole]: keys[whole].value, ...inMoney }, query);
      if (money) row.currency = s.c;
      if (previous) {
        const before = round(previous.get(cellKey)?.value || 0, 2);
        row.previous = before;
        row.change = changeOf(value, before);
      }
      row.sortTotal = orderOf.get(key) ?? -Infinity;
      rows.push(row);
    }
  }
  const isOther = (r) => Object.values(r.keys).some((k) => k.value === OTHER);
  const byLabel = (a, b) => Object.values(a.keys).map((k) => k.label).join(' ').localeCompare(Object.values(b.keys).map((k) => k.label).join(' '));
  rows.sort((a, b) => {
    if (isOther(a) !== isOther(b)) return isOther(a) ? 1 : -1;
    if (interval) return String(a.keys[TIME_DIM].value).localeCompare(b.keys[TIME_DIM].value) || b.sortTotal - a.sortTotal || byLabel(a, b);
    if (query.sort === 'label') return byLabel(a, b);
    return b.value - a.value || byLabel(a, b);
  });
  for (const row of rows) delete row.sortTotal;

  const outTotals = { ...totals, value: round(totals.value, 2) };
  if (totals.byCurrency) for (const k of Object.keys(totals.byCurrency)) totals.byCurrency[k] = round(totals.byCurrency[k], 2);
  const result = { rows, totals: outTotals, truncated, meta: { measure: query.measure, format: measure.format, dims, ...(interval && { interval }) } };
  if (money) result.meta.currencies = Object.entries(totals.byCurrency || {}).sort((a, b) => b[1] - a[1]).map(([code]) => code);
  if (money && previousTotals && inCurrency && !result.meta.currencies.length) result.meta.currencies = [inCurrency]; // nothing now: the currency of the earlier figure
  if (previousTotals) {
    result.previousTotals = { ...previousTotals, value: round(previousTotals.value, 2) };
    result.totals.change = changeOf(outTotals.value, result.previousTotals.value);
  }
  return result;
}

/**
 * The access gate every query passes. 404 for an unknown dataset or report; 403 with `code: 'money'`
 * for money denied, `code: 'access'` for a dataset the role may not use. Returns the catalog entry.
 */
export function assertAccess(user, query) {
  const entry = getEntry(query.dataset);
  if (!entry) throw fail('Report not found', 404);
  if (entry.money && !seesMoney(user)) throw fail(MONEY_DENIED, 403, 'money');
  if (!allowedRole(entry, user)) throw fail('You don’t have access to this report.', 403, 'access');
  if (entry.kind !== 'special' && entry.measures?.[query.measure]?.money && !seesMoney(user)) throw fail(MONEY_DENIED, 403, 'money');
  return entry;
}

/** Answer one report query. Every chart in the app goes through here. */
export async function runQuery(user, asked, { now = new Date() } = {}) {
  const query = applyView(asked); // an "as of now" view fixes its own date; any other view is only how it is drawn
  // The request validator checks this too; jobs and saved reports call runQuery without it.
  if (query.zone && !IANAZone.isValidZone(query.zone)) throw fail('Unknown time zone.', 422);
  const entry = assertAccess(user, query);
  const range = resolveRange({ ...(query.range || {}), compare: query.compare }, query.zone || 'UTC', now);
  if (entry.kind === 'special') {
    const out = await entry.run({ user, range, filters: query.filters || {}, zone: query.zone || 'UTC', query, now });
    return { rows: [], totals: { value: 0 }, truncated: false, meta: {}, ...out };
  }
  return runDataset(user, query, entry, range);
}
