import { DateTime } from 'luxon';
import { ReportAlert, ReportDashboard, ReportSchedule, ReportSnapshot, SavedReport, MAX_SCHEDULES } from '../../models/Report.model.js';
import Tenant from '../../models/Tenant.model.js';
import User from '../../models/User.model.js';
import { isAdmin } from '../clients/access.js';
import { notify, quietly } from '../notification.service.js';
import { audit } from '../../utils/audit.js';
import logger from '../../utils/logger.js';
import { assertAccess, runQuery } from './engine.js';
import { checkSingleNumber } from './goals.js';
import { canSeeShared, checkConfig, names, visibleFilter } from './library.js';
import { getEntry } from './catalog.js';
import { resolveRange } from './range.js';

const fail = (message, status) => Object.assign(new Error(message), { status });
const notFound = () => fail('Not found', 404);
const same = (a, b) => a != null && b != null && String(a) === String(b);
const HOUR = 3_600_000;
const STALE_CLAIM_MS = 10 * 60_000; // a claim older than this belongs to a run that died
const MANUAL_GAP_MS = 30_000; // run-now twice within this is one run
const BATCH = 100; // due items taken per tick, per kind
const SNAPSHOT_ROWS = 1000; // rows kept per snapshot in total
const SNAPSHOT_BYTES = 4 * 1024 * 1024; // a snapshot's data stays far below MongoDB's 16 MB document limit

// ---------------------------------------------------------------- time

/**
 * The first run slot strictly after `after`, in the schedule's own zone. A local hour that doesn't exist on a
 * daylight-saving day moves forward to the next valid time (luxon never throws for it).
 */
export function nextRunAt(schedule, after = new Date()) {
  const zone = schedule.timeZone || 'UTC';
  const from = DateTime.fromJSDate(after, { zone });
  if (!from.isValid) throw fail('Unknown time zone.', 422);
  const hour = schedule.hour ?? 8;
  const at = (day) => day.set({ hour, minute: 0, second: 0, millisecond: 0 });
  if (schedule.frequency === 'monthly') {
    for (let i = 0; i < 14; i += 1) {
      const slot = at(from.startOf('month').plus({ months: i }).set({ day: schedule.monthDay || 1 }));
      if (slot.toMillis() > after.getTime()) return slot.toJSDate();
    }
  } else {
    for (let i = 0; i < 9; i += 1) {
      const day = from.startOf('day').plus({ days: i });
      if (schedule.frequency === 'weekly' && day.weekday !== (schedule.weekday || 1)) continue;
      const slot = at(day);
      if (slot.toMillis() > after.getTime()) return slot.toJSDate();
    }
  }
  return new Date(after.getTime() + 24 * HOUR);
}

// ---------------------------------------------------------------- people

/** The user as the database has them now (current role, active), never from a stored role. Null when inactive. */
export async function actorFor(tenantId, userId) {
  const user = await User.findOne({ _id: userId, tenantId, isActive: true }).select('name role tenantId').lean();
  return user ? { userId: user._id, tenantId: user.tenantId, role: user.role, name: user.name } : null;
}

async function checkRecipients(user, ids) {
  const unique = [...new Set((ids || []).map(String))];
  if (!unique.length) throw fail('Choose at least one recipient.', 422);
  const found = await User.countDocuments({ _id: { $in: unique }, tenantId: user.tenantId, isActive: true });
  if (found !== unique.length) throw fail('Recipients must be active people in this workspace.', 422);
  return unique;
}

async function loadOwned(Model, user, id) {
  const doc = await Model.findOne({ _id: id, tenantId: user.tenantId }).lean();
  if (!doc || !(isAdmin(user) || same(doc.ownerId, user.userId))) throw notFound();
  return doc;
}

const ownerFilter = (user) => ({ tenantId: user.tenantId, ...(isAdmin(user) ? {} : { ownerId: user.userId }) });

// ---------------------------------------------------------------- what a schedule sends

/** A dashboard's widgets with the config each would run (a saved report's, if the owner can see it). */
async function resolveWidgets(owner, dashboard) {
  const ids = dashboard.widgets.filter((w) => w.savedReportId).map((w) => w.savedReportId);
  const reports = ids.length ? await SavedReport.find({ ...(await visibleFilter(owner)), _id: { $in: ids } }).lean() : [];
  const byId = new Map(reports.map((r) => [String(r._id), r]));
  return dashboard.widgets.map((w) => {
    const report = w.savedReportId ? byId.get(String(w.savedReportId)) : null;
    return { widget: w, report, config: (w.savedReportId ? report?.config : w.config) || null, layout: { id: w.id, x: w.x, y: w.y, w: w.w, h: w.h } };
  });
}

/** The saved report or dashboard as `user` sees it (null when deleted or hidden from them). */
async function loadTarget(user, { savedReportId, dashboardId }) {
  if (savedReportId) {
    const doc = await SavedReport.findOne({ _id: savedReportId, tenantId: user.tenantId, deletedAt: null }).lean();
    return doc && (await canSeeShared(user, doc)) ? { kind: 'report', doc, title: doc.name } : null;
  }
  const doc = await ReportDashboard.findOne({ _id: dashboardId, tenantId: user.tenantId, deletedAt: null }).lean();
  return doc && (await canSeeShared(user, doc)) ? { kind: 'dashboard', doc, title: doc.name, widgets: await resolveWidgets(user, doc) } : null;
}

/** At create time the caller needs a target they can see, and a dataset they may run (the engine's 403 otherwise). */
async function checkTarget(user, body) {
  const target = await loadTarget(user, body);
  if (!target) throw notFound();
  if (target.kind === 'report') return checkConfig(user, target.doc.config);
  const configs = target.widgets.map((w) => w.config).filter(Boolean);
  if (!configs.length) throw fail('This dashboard has nothing to send.', 422);
  let last;
  for (const config of configs) {
    try {
      return checkConfig(user, config);
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

const queryFor = (config, { range, filters, zone }) => ({
  ...config, ...(range && { range }), filters: { ...config.filters, ...filters }, zone,
});

// Rows are cut to a share of SNAPSHOT_ROWS; if the JSON is still too large, to fewer, then none.
function cut(result, cap) {
  const rows = (result.rows || []).slice(0, cap);
  return { ...result, rows, rowsTruncated: rows.length < (result.rows || []).length };
}
function fit(shape) {
  for (const rows of [SNAPSHOT_ROWS, 250, 50, 0]) {
    const data = shape(rows);
    if (Buffer.byteLength(JSON.stringify(data)) <= SNAPSHOT_BYTES) return data;
  }
  return shape(0);
}

async function runAs(recipient, query, now) {
  try {
    assertAccess(recipient, query);
    return { result: await runQuery(recipient, query, { now }) };
  } catch (err) {
    if (err.status === 403) return { denied: err.code === 'money' ? 'money' : 'access' };
    throw err;
  }
}

/** The snapshot content for one recipient, computed as them. Null when they can use none of it. */
async function computeFor(recipient, schedule, target, now) {
  const zone = schedule.timeZone;
  if (target.kind === 'report') {
    const query = queryFor(target.doc.config, { zone });
    const out = await runAs(recipient, query, now);
    if (!out.result) return null;
    const range = resolveRange({ ...(query.range || {}) }, zone, now);
    return { range: { start: range.start, end: range.end, label: range.label }, data: fit((rows) => ({ kind: 'report', name: target.doc.name, chart: target.doc.chart, config: target.doc.config, result: cut(out.result, rows) })) };
  }
  const { doc } = target;
  const done = [];
  for (const entry of target.widgets) {
    if (!entry.config) {
      done.push({ ...entry.layout, unavailable: true, reason: 'access' });
      continue;
    }
    const out = await runAs(recipient, queryFor(entry.config, { range: doc.range || undefined, filters: doc.filters, zone }), now);
    done.push(out.result ? { entry, result: out.result } : { ...entry.layout, unavailable: true, reason: out.denied });
  }
  if (!done.some((w) => w.result)) return null;
  const range = resolveRange(doc.range || {}, zone, now);
  const each = Math.max(20, Math.floor(SNAPSHOT_ROWS / done.length));
  const shape = (rows) => ({
    kind: 'dashboard',
    name: doc.name,
    widgets: done.map((w) => (!w.result ? w : {
      ...w.entry.layout, chart: w.entry.widget.chart, title: w.entry.widget.title || w.entry.report?.name || null, config: w.entry.config, result: cut(w.result, Math.min(rows, each)),
    })),
  });
  return { range: { start: range.start, end: range.end, label: range.label }, data: fit(shape) };
}

// ---------------------------------------------------------------- running one schedule

const tell = (tenantId, item) => quietly('report schedule', () => notify(tenantId, [item]));
const systemAudit = (tenantId, action, schedule, summary) => audit({}, {
  action, category: 'reports', tenantId, actor: { name: 'System' }, target: { type: 'schedule', id: schedule._id, label: summary }, summary,
});

async function sendSnapshots(schedule, owner, target, now, runKey) {
  const out = { sent: 0, skipped: [], failed: 0 };
  for (const recipientId of schedule.recipients) {
    try {
      const recipient = await actorFor(schedule.tenantId, recipientId);
      if (!recipient) continue; // inactive or gone: skipped silently
      const computed = await computeFor(recipient, schedule, target, now);
      if (!computed) {
        out.skipped.push(recipient.name);
        await tell(schedule.tenantId, {
          userId: owner.userId, type: 'report_scheduled', title: `Skipped for ${recipient.name}: no access`.slice(0, 200),
          body: `“${target.title}” wasn’t sent to them.`.slice(0, 500), link: '/reports', dedupeKey: `report-skipped:${schedule._id}:${runKey}:${recipientId}`,
        });
        continue;
      }
      let snapshot;
      try {
        snapshot = await ReportSnapshot.create({ tenantId: schedule.tenantId, scheduleId: schedule._id, recipientId, runKey, title: target.title, ...computed });
      } catch (err) {
        if (err?.code === 11000) continue; // this run already sent it
        throw err;
      }
      out.sent += 1;
      await tell(schedule.tenantId, {
        userId: recipientId, type: 'report_scheduled', title: `“${target.title}” is ready`.slice(0, 200),
        body: `Your ${schedule.frequency} report from ${owner.name}.`.slice(0, 500), link: `/reports/snapshots/${snapshot._id}`, dedupeKey: `report-snapshot:${snapshot._id}`,
      });
    } catch (err) {
      out.failed += 1;
      logger.error({ message: 'Report snapshot failed', scheduleId: String(schedule._id), recipientId: String(recipientId), error: err.message });
    }
  }
  return out;
}

/**
 * Runs a schedule already claimed by the caller. Whatever happens the claim is released and, for a scheduled
 * (not manual) run, `nextRunAt` moves on, so a broken schedule neither blocks nor retries every tick.
 */
async function runClaimed(schedule, now, { manual }) {
  const runKey = manual ? `m${now.getTime()}` : `s${new Date(schedule.nextRunAt).getTime()}`;
  const set = { lastRunAt: now, claimedAt: null, lastError: null };
  const result = { sent: 0, skipped: [], failed: 0, paused: false };
  try {
    const owner = await actorFor(schedule.tenantId, schedule.ownerId);
    if (!owner) {
      Object.assign(set, { active: false, pausedReason: 'owner-inactive' });
      result.paused = true;
    } else {
      const target = await loadTarget(owner, schedule);
      if (!target) {
        Object.assign(set, { active: false, pausedReason: 'report-unavailable' });
        result.paused = true;
        await tell(schedule.tenantId, {
          userId: owner.userId, type: 'report_scheduled', title: 'A scheduled report was paused',
          body: 'Its report or dashboard was deleted or is no longer shared with you.', link: '/reports', dedupeKey: `report-paused:${schedule._id}:${runKey}`,
        });
        systemAudit(schedule.tenantId, 'schedule.paused', schedule, 'Paused a schedule because its report is unavailable');
      } else {
        Object.assign(result, await sendSnapshots(schedule, owner, target, now, runKey));
        if (result.failed) {
          set.lastError = `Couldn’t send to ${result.failed} ${result.failed === 1 ? 'person' : 'people'}.`;
          await tell(schedule.tenantId, {
            userId: owner.userId, type: 'report_scheduled', title: `Couldn’t send “${target.title}” to everyone`.slice(0, 200),
            body: 'Something went wrong for some recipients. It will run again at the next time.', link: '/reports', dedupeKey: `report-failed:${schedule._id}:${runKey}`,
          });
        }
      }
    }
  } catch (err) {
    result.failed += 1;
    set.lastError = 'This run failed.';
    logger.error({ message: 'Report schedule failed', scheduleId: String(schedule._id), error: err.message });
    await tell(schedule.tenantId, {
      userId: schedule.ownerId, type: 'report_scheduled', title: 'A scheduled report couldn’t run',
      body: 'Something went wrong. It will try again at the next time.', link: '/reports', dedupeKey: `report-failed:${schedule._id}:${runKey}`,
    });
  }
  if (!manual) {
    try {
      set.nextRunAt = nextRunAt(schedule, now);
    } catch (err) {
      Object.assign(set, { active: false, pausedReason: 'bad-schedule' });
    }
  }
  await ReportSchedule.updateOne({ _id: schedule._id, tenantId: schedule.tenantId }, { $set: set });
  return result;
}

const unclaimed = (now) => ({ $or: [{ claimedAt: null }, { claimedAt: { $lt: new Date(now.getTime() - STALE_CLAIM_MS) } }] });

async function claimSchedule(schedule, now) {
  return ReportSchedule.findOneAndUpdate(
    { tenantId: schedule.tenantId, _id: schedule._id, active: true, nextRunAt: { $lte: now }, ...unclaimed(now) },
    { $set: { claimedAt: now } },
  ).lean();
}

// ---------------------------------------------------------------- alerts

const money = (n, currency) => `${currency} ${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const show = (n, format, currency) => (format === 'money' && currency ? money(n, currency) : n.toLocaleString('en-US', { maximumFractionDigits: 2 }));

/** The alert's reading, as the owner. `change` is the percentage against the previous period of the same length. */
export function judge(alert, value, previous) {
  if (alert.condition === 'above') return { hit: value > alert.threshold, change: null };
  if (alert.condition === 'below') return { hit: value < alert.threshold, change: null };
  if (!previous) return { hit: false, change: null }; // nothing to compare with, and never a division by zero
  const change = ((value - previous) / Math.abs(previous)) * 100;
  return { hit: Number.isFinite(change) && Math.abs(change) >= alert.threshold, change: Number.isFinite(change) ? change : null };
}

const alertQuery = (alert) => ({
  ...alert.config, zone: alert.timeZone || 'UTC', ...(alert.condition === 'changeBy' && { compare: 'previous' }),
});

function alertText(alert, query, result, change) {
  const currency = alert.config.filters?.currency;
  const format = result.meta?.format;
  const value = show(result.totals.value, format, currency);
  if (alert.condition === 'changeBy') {
    const was = show(result.previousTotals.value, format, currency);
    return {
      title: `“${alert.name}” changed by ${Math.round(Math.abs(change) * 10) / 10}%`,
      body: `Now ${value}, was ${was}. Your threshold is ${alert.threshold}%.`,
    };
  }
  const word = alert.condition === 'above' ? 'above' : 'below';
  return { title: `“${alert.name}” is ${word} ${show(alert.threshold, format, currency)}`, body: `Now ${value}, ${word} your threshold of ${show(alert.threshold, format, currency)}.` };
}

async function evaluateAlert(alert, now) {
  const set = { lastCheckedAt: now, claimedAt: null, lastError: null, nextRunAt: new Date(now.getTime() + (alert.checkEvery === 'hour' ? HOUR : 24 * HOUR)) };
  try {
    const owner = await actorFor(alert.tenantId, alert.ownerId);
    if (!owner) {
      Object.assign(set, { active: false });
    } else {
      const query = alertQuery(alert);
      const result = await runQuery(owner, query, { now });
      const value = Number.isFinite(result.totals.value) ? result.totals.value : 0;
      set.lastValue = value;
      const { hit, change } = judge(alert, value, result.previousTotals?.value);
      const cooled = !alert.lastTriggeredAt || now.getTime() - new Date(alert.lastTriggeredAt).getTime() >= alert.cooldownHours * HOUR;
      if (hit && cooled) {
        set.lastTriggeredAt = now;
        const text = alertText(alert, query, result, change);
        const entry = getEntry(alert.config.dataset);
        const link = (entry.drill && entry.drill({}, query)) || '/reports';
        for (const recipientId of alert.recipients) {
          try {
            const recipient = await actorFor(alert.tenantId, recipientId);
            if (!recipient) continue;
            try {
              assertAccess(recipient, query); // someone who can't use the dataset never sees its value
            } catch (err) {
              if (err.status === 403) continue;
              throw err;
            }
            await notify(alert.tenantId, [{
              userId: recipientId, type: 'report_alert', title: text.title.slice(0, 200), body: text.body.slice(0, 500), link, dedupeKey: `report-alert:${alert._id}:${now.getTime()}:${recipientId}`,
            }]);
          } catch (err) {
            logger.error({ message: 'Report alert notice failed', alertId: String(alert._id), recipientId: String(recipientId), error: err.message });
          }
        }
      }
    }
  } catch (err) {
    set.lastError = 'This check failed.';
    logger.error({ message: 'Report alert failed', alertId: String(alert._id), error: err.message });
    await tell(alert.tenantId, {
      userId: alert.ownerId, type: 'report_alert', title: `Couldn’t check “${alert.name}”`.slice(0, 200),
      body: 'Something went wrong. It will try again at the next check.', link: '/reports', dedupeKey: `report-alert-failed:${alert._id}:${new Date(alert.nextRunAt).getTime()}`,
    });
  }
  await ReportAlert.updateOne({ _id: alert._id, tenantId: alert.tenantId }, { $set: set });
}

// ---------------------------------------------------------------- the tick

/** Claims due schedules and alerts one at a time ({ tenantId, _id, due, claim free or stale }) and runs them. */
export async function runReportJobs(now = new Date()) {
  const live = new Map();
  const tenantLive = async (tenantId) => {
    const key = String(tenantId);
    if (!live.has(key)) live.set(key, !!(await Tenant.exists({ _id: tenantId, isActive: true })));
    return live.get(key);
  };
  const tally = { schedules: 0, alerts: 0 };
  const schedules = await ReportSchedule.find({ active: true, nextRunAt: { $lte: now } }).sort({ nextRunAt: 1 }).limit(BATCH).lean();
  for (const due of schedules) {
    if (!(await tenantLive(due.tenantId))) continue;
    const claimed = await claimSchedule(due, now);
    if (!claimed) continue; // another run has it
    await runClaimed(claimed, now, { manual: false });
    tally.schedules += 1;
  }
  const alerts = await ReportAlert.find({ active: true, nextRunAt: { $lte: now } }).sort({ nextRunAt: 1 }).limit(BATCH).lean();
  for (const due of alerts) {
    if (!(await tenantLive(due.tenantId))) continue;
    const claimed = await ReportAlert.findOneAndUpdate(
      { tenantId: due.tenantId, _id: due._id, active: true, nextRunAt: { $lte: now }, ...unclaimed(now) },
      { $set: { claimedAt: now } },
    ).lean();
    if (!claimed) continue;
    await evaluateAlert(claimed, now);
    tally.alerts += 1;
  }
  return tally;
}

// ---------------------------------------------------------------- schedules (API)

async function presentSchedules(user, items) {
  const reportIds = items.filter((i) => i.savedReportId).map((i) => i.savedReportId);
  const dashboardIds = items.filter((i) => i.dashboardId).map((i) => i.dashboardId);
  const filter = await visibleFilter(user);
  const [reports, dashboards, people] = await Promise.all([
    reportIds.length ? SavedReport.find({ ...filter, _id: { $in: reportIds } }).select('name').lean() : [],
    dashboardIds.length ? ReportDashboard.find({ ...filter, _id: { $in: dashboardIds } }).select('name').lean() : [],
    User.find({ _id: { $in: items.flatMap((i) => [i.ownerId, ...i.recipients]) } }).select('name').lean(),
  ]);
  const reportName = new Map(reports.map((r) => [String(r._id), r.name]));
  const dashboardName = new Map(dashboards.map((r) => [String(r._id), r.name]));
  const person = new Map(people.map((p) => [String(p._id), p.name]));
  return items.map((i) => ({
    id: String(i._id),
    ownerId: String(i.ownerId),
    ownerName: person.get(String(i.ownerId)) || null,
    mine: same(i.ownerId, user.userId),
    canEdit: true,
    // The name only for a report the viewer may see: an administrator doesn't learn a private report's name from its schedule.
    target: i.savedReportId
      ? { type: 'report', id: String(i.savedReportId), name: reportName.get(String(i.savedReportId)) || null }
      : { type: 'dashboard', id: String(i.dashboardId), name: dashboardName.get(String(i.dashboardId)) || null },
    frequency: i.frequency,
    weekday: i.weekday ?? null,
    monthDay: i.monthDay ?? null,
    hour: i.hour,
    timeZone: i.timeZone,
    recipients: i.recipients.map((r) => ({ id: String(r), name: person.get(String(r)) || null })),
    active: i.active,
    pausedReason: i.pausedReason,
    lastRunAt: i.lastRunAt,
    nextRunAt: i.nextRunAt,
    lastError: i.lastError,
    createdAt: i.createdAt,
  }));
}

export async function listSchedules(user) {
  return presentSchedules(user, await ReportSchedule.find(ownerFilter(user)).sort({ createdAt: -1, _id: -1 }).limit(100).lean());
}

export async function getSchedule(user, id) {
  return (await presentSchedules(user, [await loadOwned(ReportSchedule, user, id)]))[0];
}

const LIMIT_MESSAGE = `A workspace can have up to ${MAX_SCHEDULES} schedules.`;

export async function createSchedule(user, body, { now = new Date() } = {}) {
  const tenantId = user.tenantId;
  if ((await ReportSchedule.countDocuments({ tenantId })) >= MAX_SCHEDULES) throw fail(LIMIT_MESSAGE, 422);
  await checkTarget(user, body);
  const recipients = await checkRecipients(user, body.recipients ?? [String(user.userId)]);
  const draft = { frequency: body.frequency, weekday: body.weekday, monthDay: body.monthDay, hour: body.hour, timeZone: body.timeZone };
  const schedule = await ReportSchedule.create({
    tenantId, ownerId: user.userId, recipients, active: body.active ?? true, nextRunAt: nextRunAt(draft, now),
    ...draft, ...(body.savedReportId ? { savedReportId: body.savedReportId } : { dashboardId: body.dashboardId }),
  });
  // The count above and this insert aren't atomic on a standalone MongoDB, so check again afterwards and
  // back out if two creates raced past the limit. See the report for what race remains.
  if ((await ReportSchedule.countDocuments({ tenantId })) > MAX_SCHEDULES) {
    await ReportSchedule.deleteOne({ _id: schedule._id, tenantId });
    throw fail(LIMIT_MESSAGE, 422);
  }
  return (await presentSchedules(user, [schedule.toObject()]))[0];
}

export async function updateSchedule(user, id, body, { now = new Date() } = {}) {
  const old = await loadOwned(ReportSchedule, user, id);
  const patch = {};
  const unset = {};
  for (const key of ['frequency', 'weekday', 'monthDay', 'hour', 'timeZone']) if (body[key] !== undefined) patch[key] = body[key];
  const merged = { ...old, ...patch };
  if (merged.frequency === 'weekly' && !merged.weekday) throw fail('Choose a day of the week.', 422);
  if (merged.frequency === 'monthly' && !merged.monthDay) throw fail('Choose a day of the month.', 422);
  if (merged.frequency !== 'weekly') {
    delete patch.weekday;
    unset.weekday = '';
  }
  if (merged.frequency !== 'monthly') {
    delete patch.monthDay;
    unset.monthDay = '';
  }
  if (body.savedReportId || body.dashboardId) {
    await checkTarget(user, body);
    if (body.savedReportId) {
      patch.savedReportId = body.savedReportId;
      unset.dashboardId = '';
    } else {
      patch.dashboardId = body.dashboardId;
      unset.savedReportId = '';
    }
  }
  if (body.recipients) patch.recipients = await checkRecipients(user, body.recipients);
  if (body.active !== undefined) {
    patch.active = body.active;
    patch.pausedReason = null;
    if (body.active) patch.lastError = null;
  }
  const timing = ['frequency', 'weekday', 'monthDay', 'hour', 'timeZone'].some((k) => body[k] !== undefined);
  if (timing || body.active === true) patch.nextRunAt = nextRunAt({ ...merged, ...patch }, now); // resuming never replays what was missed
  const updated = await ReportSchedule.findOneAndUpdate(
    { _id: id, tenantId: user.tenantId },
    { $set: patch, ...(Object.keys(unset).length && { $unset: unset }) },
    { new: true },
  ).lean();
  if (!updated) throw notFound();
  return { item: (await presentSchedules(user, [updated]))[0], before: old };
}

export async function deleteSchedule(user, id) {
  const old = await loadOwned(ReportSchedule, user, id);
  await ReportSchedule.deleteOne({ _id: id, tenantId: user.tenantId });
  return old;
}

/**
 * Send now. Uses the job's claim (free or stale, and not run in the last 30 seconds), so a double click or a
 * click during a scheduled run does one run. It does not move `nextRunAt`.
 */
export async function runScheduleNow(user, id, { now = new Date() } = {}) {
  await loadOwned(ReportSchedule, user, id);
  const claimed = await ReportSchedule.findOneAndUpdate(
    {
      tenantId: user.tenantId,
      _id: id,
      $and: [unclaimed(now), { $or: [{ lastRunAt: null }, { lastRunAt: { $lt: new Date(now.getTime() - MANUAL_GAP_MS) } }] }],
    },
    { $set: { claimedAt: now } },
  ).lean();
  if (!claimed) throw fail('This report is already being sent. Try again in a moment.', 409);
  const { sent, skipped, failed } = await runClaimed(claimed, now, { manual: true });
  return { sent, skipped, failed };
}

// ---------------------------------------------------------------- snapshots (API)

const summary = (s) => ({ id: String(s._id), title: s.title, range: s.range, scheduleId: s.scheduleId ? String(s.scheduleId) : null, createdAt: s.createdAt });

export async function listSnapshots(user) {
  return (await ReportSnapshot.find({ tenantId: user.tenantId, recipientId: user.userId }).select('-data').sort({ createdAt: -1, _id: -1 }).limit(50).lean()).map(summary);
}

const denied = (user, config) => {
  try {
    assertAccess(user, config);
    return null;
  } catch (err) {
    if (err.status === 403) return err.code === 'money' ? 'money' : 'access';
    return null;
  }
};

/** Only the recipient, and only what they may still see: a lost role takes the figures away at read time too. */
export async function getSnapshot(asked, id) {
  const snapshot = await ReportSnapshot.findOne({ _id: id, tenantId: asked.tenantId, recipientId: asked.userId }).lean();
  const user = snapshot && (await actorFor(asked.tenantId, asked.userId)); // the role they have now, not the one in their token
  if (!snapshot || !user) throw notFound();
  const { data } = snapshot;
  if (data.kind === 'report') {
    const reason = denied(user, data.config);
    if (reason) return { ...summary(snapshot), unavailable: true, reason, data: null };
  } else {
    const widgets = data.widgets.map((w) => {
      const reason = w.config && denied(user, w.config);
      return reason ? { id: w.id, x: w.x, y: w.y, w: w.w, h: w.h, unavailable: true, reason } : w;
    });
    if (widgets.every((w) => w.unavailable)) return { ...summary(snapshot), unavailable: true, reason: widgets[0]?.reason || 'access', data: null };
    return { ...summary(snapshot), data: { ...data, widgets } };
  }
  return { ...summary(snapshot), data };
}

// ---------------------------------------------------------------- alerts (API)

async function presentAlerts(user, items) {
  const people = await names([...new Set(items.flatMap((i) => [String(i.ownerId), ...i.recipients.map(String)]))]);
  return items.map((i) => ({
    id: String(i._id), name: i.name, config: i.config, condition: i.condition, threshold: i.threshold, timeZone: i.timeZone, checkEvery: i.checkEvery,
    cooldownHours: i.cooldownHours, active: i.active, ownerId: String(i.ownerId), ownerName: people.get(String(i.ownerId)) || null, mine: same(i.ownerId, user.userId), canEdit: true,
    recipients: i.recipients.map((r) => ({ id: String(r), name: people.get(String(r)) || null })),
    lastCheckedAt: i.lastCheckedAt, lastTriggeredAt: i.lastTriggeredAt, lastValue: i.lastValue, nextRunAt: i.nextRunAt, lastError: i.lastError, createdAt: i.createdAt,
  }));
}

function checkThreshold(condition, threshold) {
  if (condition === 'changeBy' && !(threshold > 0)) throw fail('A change threshold is a percentage above 0.', 422);
}

export async function listAlerts(user) {
  return presentAlerts(user, await ReportAlert.find(ownerFilter(user)).sort({ createdAt: -1, _id: -1 }).limit(100).lean());
}

export async function getAlert(user, id) {
  return (await presentAlerts(user, [await loadOwned(ReportAlert, user, id)]))[0];
}

export async function createAlert(user, body, { now = new Date() } = {}) {
  const config = checkSingleNumber(user, body.config, { keepRange: true });
  if (config.range?.from) throw fail('An alert’s range has to be a preset such as “last 7 days”, so it moves with time.', 422);
  checkThreshold(body.condition, body.threshold);
  const recipients = await checkRecipients(user, body.recipients ?? [String(user.userId)]);
  const alert = await ReportAlert.create({
    tenantId: user.tenantId, ownerId: user.userId, name: body.name, config, condition: body.condition, threshold: body.threshold, timeZone: body.timeZone,
    checkEvery: body.checkEvery, cooldownHours: body.cooldownHours, active: body.active ?? true, recipients, nextRunAt: now,
  });
  return (await presentAlerts(user, [alert.toObject()]))[0];
}

export async function updateAlert(user, id, body, { now = new Date() } = {}) {
  const old = await loadOwned(ReportAlert, user, id);
  const patch = {};
  for (const key of ['name', 'condition', 'threshold', 'timeZone', 'checkEvery', 'cooldownHours', 'active']) if (body[key] !== undefined) patch[key] = body[key];
  if (body.config) {
    patch.config = checkSingleNumber(user, body.config, { keepRange: true });
    if (patch.config.range?.from) throw fail('An alert’s range has to be a preset such as “last 7 days”, so it moves with time.', 422);
  }
  checkThreshold(patch.condition ?? old.condition, patch.threshold ?? old.threshold);
  if (body.recipients) patch.recipients = await checkRecipients(user, body.recipients);
  if (body.active === true || body.config) patch.nextRunAt = now;
  const updated = await ReportAlert.findOneAndUpdate({ _id: id, tenantId: user.tenantId }, { $set: patch }, { new: true }).lean();
  if (!updated) throw notFound();
  return { item: (await presentAlerts(user, [updated]))[0], before: old };
}

export async function deleteAlert(user, id) {
  const old = await loadOwned(ReportAlert, user, id);
  await ReportAlert.deleteOne({ _id: id, tenantId: user.tenantId });
  return old;
}
