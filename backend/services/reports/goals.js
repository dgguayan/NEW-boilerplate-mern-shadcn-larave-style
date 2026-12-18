import { DateTime } from 'luxon';
import { ReportGoal } from '../../models/Report.model.js';
import { canCreate } from '../clients/access.js';
import { assertAccess, runQuery } from './engine.js';
import { getEntry } from './catalog.js';
import { canManage, canSeeShared, checkConfig, names, resolveSharing, visibleFilter } from './library.js';

const fail = (message, status, code) => Object.assign(new Error(message), { status, ...(code && { code }) });
const notFound = () => fail('Not found', 404);
const same = (a, b) => a != null && b != null && String(a) === String(b);
const round = (n, places) => Math.round(n * 10 ** places) / 10 ** places;
const UNIT = { month: 'months', quarter: 'quarters', year: 'years' };
const HISTORY = 6;
const MAX_GOALS = 100;

// ---------------------------------------------------------------- single-number configs (goals and alerts)

/**
 * A config that answers with one number: the engine's own access check first (403/404), then no grouping,
 * no interval, no special report, and for money one fixed currency (totals are never mixed). Returns the
 * config as stored: only the fields that make the query (the range only for an alert; a goal's period is its range).
 */
export function checkSingleNumber(user, config, { keepRange = false } = {}) {
  checkConfig(user, config);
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

/** The goal as this viewer sees it: current figure and the last six periods, all computed as the viewer. */
async function measure(viewer, goal, now) {
  const spans = Array.from({ length: HISTORY }, (_, i) => periodSpan(goal.period, goal.timeZone, now, HISTORY - 1 - i));
  const figures = await Promise.all(spans.map((span) => figure(viewer, goal, span, now)));
  const { start, end } = spans[HISTORY - 1];
  const value = figures[HISTORY - 1].value;
  const elapsed = Math.min(1, Math.max(0, (now.getTime() - start.toMillis()) / (end.toMillis() - start.toMillis())));
  const currency = goal.config.filters?.currency;
  return {
    current: {
      value, pct: round((value / goal.target) * 100, 1), status: goalStatus(value, goal.target, elapsed), elapsed: round(elapsed, 4),
      periodStart: start.toJSDate(), periodEnd: end.toJSDate(), format: figures[HISTORY - 1].format, ...(currency && { currency }),
    },
    history: spans.map((span, i) => ({ periodStart: span.start.toJSDate(), value: figures[i].value, target: goal.target })),
  };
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
  return { goal: present(user, goal, owners), ...(await measure(user, goal, now)) };
}

export async function listGoals(user, { now = new Date() } = {}) {
  const goals = (await ReportGoal.find(await visibleFilter(user)).sort({ updatedAt: -1, _id: -1 }).limit(MAX_GOALS).lean()).filter((g) => canRun(user, g));
  const owners = await names([...new Set(goals.map((g) => String(g.ownerId)))]);
  return Promise.all(goals.map(async (goal) => {
    try {
      return { goal: present(user, goal, owners), ...(await measure(user, goal, now)) };
    } catch (err) {
      // One goal that can't be measured (such as a timeout) must not hide the others.
      return { goal: present(user, goal, owners), current: null, history: [], error: err.message };
    }
  }));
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
