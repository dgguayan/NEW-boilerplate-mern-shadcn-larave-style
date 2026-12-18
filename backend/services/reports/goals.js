import { DateTime } from 'luxon';
import logger from '../../utils/logger.js';
import { ReportGoal } from '../../models/Report.model.js';
import { canCreate } from '../clients/access.js';
import { assertAccess, runQuery } from './engine.js';
import { getEntry } from './catalog.js';
import { canManage, canSeeShared, checkConfig, checkView, names, resolveSharing, visibleFilter } from './library.js';
import { isAsOf } from './views.js';

const fail = (message, status, code) => Object.assign(new Error(message), { status, ...(code && { code }) });
const notFound = () => fail('Not found', 404);
const same = (a, b) => a != null && b != null && String(a) === String(b);
const round = (n, places) => Math.round(n * 10 ** places) / 10 ** places;
const UNIT = { month: 'months', quarter: 'quarters', year: 'years' };
const HISTORY = 6;
const MAX_GOALS = 100;
const CONCURRENCY = 4;

// ---------------------------------------------------------------- single-number configs (goals and alerts)

/**
 * A config that answers with one number: the engine's own access check first (403/404), then no grouping,
 * no interval, no special report, and for money one fixed currency (totals are never mixed). Returns the
 * config as stored: only the fields that make the query (the range only for an alert; a goal's period is its range).
 */
export function checkSingleNumber(user, config, { keepRange = false } = {}) {
  checkConfig(user, config);
  checkView(config);
  // "As of now" has no period to measure a target or a change over, so a goal or an alert can't use one.
  if (isAsOf(config.view)) throw fail('A goal or an alert needs a date range, so it can’t use a report that shows figures as of now.', 422);
  const entry = getEntry(config.dataset);
  if (entry.kind === 'special') throw fail('Pick a measure that gives one number, not a report with several rows.', 422);
  if (config.groupBy?.length) throw fail('A single number can’t be grouped.', 422);
  if (config.interval) throw fail('A single number can’t be split by time.', 422);
  const currency = config.filters?.currency;
  if (entry.measures[config.measure]?.money && !/^[A-Z]{3}$/.test(String(currency || ''))) {
    throw fail('Choose one currency for a money figure, such as USD.', 422);
  }
  const { dataset, measure, dateField, filters, range } = config;
  return { dataset, measure, ...(dateField && { dateField }), filters: filters || {}, ...(keepRange && range && { range }) };
}

// ---------------------------------------------------------------- periods and status

/** [start, end) of the period holding `now`, in `zone`; `back` steps whole periods earlier. */
export function periodSpan(period, zone, now, back = 0) {
  const here = DateTime.fromJSDate(now, { zone });
  if (!here.isValid) throw fail('Unknown time zone.', 422);
  const start = here.startOf(period).minus({ [UNIT[period]]: back });
  return { start, end: start.plus({ [UNIT[period]]: 1 }) };
}

/** `reached` at or past the target; `onTrack` when at least the elapsed share of it is done; else `behind`. */
export function goalStatus(value, target, elapsed) {
  if (value >= target) return 'reached';
  return value >= target * elapsed ? 'onTrack' : 'behind';
}

async function figure(viewer, goal, span, now) {
  const result = await runQuery(viewer, {
    ...goal.config,
    range: { from: span.start.toISODate(), to: span.end.minus({ days: 1 }).toISODate() },
    compare: undefined,
    zone: goal.timeZone,
  }, { now });
  return { value: result.totals.value || 0, format: result.meta?.format };
}

// A few at a time: the connection pool is small and each figure is an aggregate.
async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const i = next;
      next += 1;
      out[i] = await fn(list[i]);
    }
  }));
  return out;
}

/** The goal as this viewer sees it: the current figure, and with `history` the last six periods too, all computed as the viewer. */
async function measure(viewer, goal, now, { history = false } = {}) {
  const count = history ? HISTORY : 1;
  const spans = Array.from({ length: count }, (_, i) => periodSpan(goal.period, goal.timeZone, now, count - 1 - i));
  const figures = await mapLimit(spans, CONCURRENCY, (span) => figure(viewer, goal, span, now));
  const { start, end } = spans[count - 1];
  const value = figures[count - 1].value;
  const elapsed = Math.min(1, Math.max(0, (now.getTime() - start.toMillis()) / (end.toMillis() - start.toMillis())));
  const currency = goal.config.filters?.currency;
  return {
    current: {
      value, pct: round((value / goal.target) * 100, 1), status: goalStatus(value, goal.target, elapsed), elapsed: round(elapsed, 4),
      periodStart: start.toJSDate(), periodEnd: end.toJSDate(), format: figures[count - 1].format, ...(currency && { currency }),
    },
    ...(history && { history: spans.map((span, i) => ({ periodStart: span.start.toJSDate(), value: figures[i].value, target: goal.target })) }),
  };
}

// A goal that can't be measured (a timeout, say) is still a goal: it comes back with `current: null` and a message.
async function safeMeasure(viewer, goal, now, options) {
  try {
    return await measure(viewer, goal, now, options);
  } catch (err) {
    if (!err.status) logger.error({ message: 'Goal could not be measured', goalId: String(goal._id), error: err.message });
    return { current: null, ...(options?.history && { history: [] }), error: err.status ? err.message : 'Couldn’t measure this goal.' };
  }
}

// ---------------------------------------------------------------- loading and presenting

function present(user, goal, owners) {
  return {
    id: String(goal._id), name: goal.name, config: goal.config, target: goal.target, period: goal.period, timeZone: goal.timeZone,
    visibility: goal.visibility, teamId: goal.teamId ? String(goal.teamId) : null,
    ownerId: String(goal.ownerId), ownerName: owners.get(String(goal.ownerId)) || null,
    mine: same(goal.ownerId, user.userId), canEdit: canManage(user, goal), createdAt: goal.createdAt, updatedAt: goal.updatedAt,
  };
}

/** Whether the viewer may run the goal's dataset at all (the engine's gate; not the goal's owner's access). */
function canRun(viewer, goal) {
  try {
    assertAccess(viewer, goal.config);
    return true;
  } catch (err) {
    if (err.status === 403 || err.status === 404) return false;
    throw err;
  }
}

/** A goal the caller can see and run, else 404 (admins included). `write` also needs the owner or an administrator (403). */
async function loadGoal(user, id, { write = false } = {}) {
  const goal = await ReportGoal.findOne({ _id: id, tenantId: user.tenantId, deletedAt: null }).lean();
  if (!goal || !(await canSeeShared(user, goal)) || !canRun(user, goal)) throw notFound();
  if (write && !canManage(user, goal)) throw fail('Only the owner or an administrator can change this goal.', 403);
  return goal;
}

async function item(user, goal, now) {
  const owners = await names([String(goal.ownerId)]);
  return { goal: present(user, goal, owners), ...(await safeMeasure(user, goal, now, { history: true })) };
}

/** The current figure of each goal the viewer can run; the six-period history comes with one goal (`getGoal`). */
export async function listGoals(user, { now = new Date() } = {}) {
  const goals = (await ReportGoal.find(await visibleFilter(user)).sort({ updatedAt: -1, _id: -1 }).limit(MAX_GOALS).lean()).filter((g) => canRun(user, g));
  const owners = await names([...new Set(goals.map((g) => String(g.ownerId)))]);
  return mapLimit(goals, CONCURRENCY, async (goal) => ({ goal: present(user, goal, owners), ...(await safeMeasure(user, goal, now)) }));
}

export async function getGoal(user, id, { now = new Date() } = {}) {
  return item(user, await loadGoal(user, id), now);
}

export async function createGoal(user, body, { now = new Date() } = {}) {
  if (!canCreate(user)) throw fail('Only managers and administrators can create goals.', 403);
  const config = checkSingleNumber(user, body.config);
  const share = await resolveSharing(user, body.visibility, body.teamId);
  const goal = await ReportGoal.create({
    tenantId: user.tenantId, ownerId: user.userId, name: body.name, config, target: body.target, period: body.period, timeZone: body.timeZone, ...share,
  });
  return item(user, goal.toObject(), now);
}

export async function updateGoal(user, id, body, { now = new Date() } = {}) {
  const goal = await loadGoal(user, id, { write: true });
  const patch = {};
  for (const key of ['name', 'target', 'period', 'timeZone']) if (body[key] !== undefined) patch[key] = body[key];
  if (body.config) patch.config = checkSingleNumber(user, body.config);
  if (body.visibility !== undefined || body.teamId !== undefined) {
    Object.assign(patch, await resolveSharing(user, body.visibility ?? goal.visibility, body.teamId ?? goal.teamId));
  }
  const updated = await ReportGoal.findOneAndUpdate({ _id: id, tenantId: user.tenantId, deletedAt: null }, { $set: patch }, { new: true }).lean();
  if (!updated) throw notFound();
  return item(user, updated, now);
}

export async function deleteGoal(user, id) {
  const goal = await loadGoal(user, id, { write: true });
  await ReportGoal.updateOne({ _id: id, tenantId: user.tenantId }, { $set: { deletedAt: new Date() } });
  return goal;
}
