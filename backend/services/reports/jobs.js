import mongoose from 'mongoose';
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
import { canSeeShared, checkConfig, names, unavailableReason, visibleFilter } from './library.js';
import { getEntry } from './catalog.js';
// The jobs run reports by themselves: without their datasets every alert would answer “not found” and be switched off.
import './datasets/clients.js';
import './datasets/sales.js';
import './datasets/work.js';
import './datasets/content.js';
import { resolveRange } from './range.js';
import { ALL_LISTS, META_LISTS, applyView, fieldsOf, isAsOf, knownView, viewOf } from './views.js';

const fail = (message, status) => Object.assign(new Error(message), { status });
const notFound = () => fail('Not found', 404);
const same = (a, b) => a != null && b != null && String(a) === String(b);
const HOUR = 3_600_000;
const STALE_CLAIM_MS = 10 * 60_000; // a claim older than this belongs to a run that died
const MANUAL_GAP_MS = 30_000; // run-now twice within this is one run
const TENANTS_PER_TICK = 50; // workspaces served per tick, most overdue first
const PER_TENANT = 5; // due items taken from one workspace per tick, so a busy one can't starve the rest
const MAX_TRIES = 3; // a run or check that fails is tried again on the next ticks, this many times in all, before it waits for its next time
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
export async function loadTarget(user, { savedReportId, dashboardId }) {
  if (savedReportId) {
    const doc = await SavedReport.findOne({ _id: savedReportId, tenantId: user.tenantId, deletedAt: null }).lean();
    return doc && (await canSeeShared(user, doc)) ? { kind: 'report', doc, title: doc.name } : null;
  }
  const doc = await ReportDashboard.findOne({ _id: dashboardId, tenantId: user.tenantId, deletedAt: null }).lean();
  return doc && (await canSeeShared(user, doc)) ? { kind: 'dashboard', doc, title: doc.name, widgets: await resolveWidgets(user, doc) } : null;
}

/** At create time the caller needs a target they can see, and a dataset they may run (the engine's 403 otherwise). */
export async function checkTarget(user, body) {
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

// Rows are cut to a share of SNAPSHOT_ROWS; if the JSON is still too large, to fewer, then none. The extra lists a view
// draws (top clients, clients at risk...) are cut to the same cap.
export function cutResult(result, cap, view) {
  const spec = fieldsOf(view);
  const rows = (result.rows || []).slice(0, cap);
  // `rowsTruncated` says that something the card draws was cut: its rows (unless it draws a list instead) or its own list.
  const out = { ...result, rows, rowsTruncated: !(spec && !spec.rows.length) && rows.length < (result.rows || []).length };
  const shorter = (list, drawn) => {
    if (list.length <= cap) return list;
    if (drawn) out.rowsTruncated = true;
    return list.slice(0, cap);
  };
  for (const list of ALL_LISTS) if (Array.isArray(out[list])) out[list] = shorter(out[list], Boolean(spec?.lists.includes(list)));
  if (result.meta && META_LISTS.some((list) => Array.isArray(result.meta[list]))) {
    out.meta = { ...result.meta };
    for (const list of META_LISTS) if (Array.isArray(out.meta[list])) out.meta[list] = shorter(out.meta[list], Boolean(spec?.meta.includes(list)));
  }
  return out;
}
const cut = cutResult;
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
export async function computeFor(recipient, schedule, target, now, tick) {
  const zone = schedule.timeZone;
  if (target.kind === 'report') {
    const query = queryFor(target.doc.config, { zone });
    const out = await runAs(recipient, query, now);
    if (!out.result) return null;
    const view = viewOf(target.doc.config);
    // An "as of now" report ran with the date the view fixes, not the range in its config (it may have none): it is
    // stored with no range and says so, so nobody reads "last 90 days" beside figures that are as of today.
    const asOf = isAsOf(view);
    const range = asOf ? null : resolveRange({ ...(applyView(query).range || {}) }, zone, now);
    return { range: range && { start: range.start, end: range.end, label: range.label }, data: fit((rows) => ({ kind: 'report', name: target.doc.name, chart: target.doc.chart, ...(view && { view }), ...(asOf && { asOf: true }), config: target.doc.config, result: cut(out.result, rows, view) })) };
  }
  const { doc } = target;
  const done = [];
  const broken = [];
  for (const entry of target.widgets) {
    await tick();
    if (!entry.config) {
      done.push({ ...entry.layout, unavailable: true, reason: 'access' });
      continue;
    }
    try {
      const widgetQuery = queryFor(entry.config, { range: doc.range || undefined, filters: doc.filters, zone });
      const out = await runAs(recipient, widgetQuery, now);
      // With no range of the dashboard's own, each widget says what period it covers (none for an as-of widget).
      const asOf = isAsOf(viewOf(entry.config));
      const own = doc.range || asOf ? null : resolveRange({ ...(applyView(widgetQuery).range || {}) }, zone, now);
      // What is kept beside the figures is what they were run with, not the widget's own settings the dashboard replaced.
      const { zone: _zone, ...used } = widgetQuery;
      done.push(out.result ? { entry, config: asOf ? { ...used, range: entry.config.range } : used, result: out.result, range: own && { start: own.start, end: own.end, label: own.label } } : { ...entry.layout, unavailable: true, reason: out.denied });
    } catch (err) {
      // One widget that fails (a timeout, say) is only that widget's problem: it says "error", not "no access".
      logger.error({ message: 'Report widget failed', scheduleId: schedule._id ? String(schedule._id) : undefined, widget: entry.layout.id, error: err.message });
      broken.push(err);
      done.push({ ...entry.layout, unavailable: true, reason: 'error' });
    }
  }
  if (!done.some((w) => w.result)) {
    if (broken.length) throw broken[0]; // nothing could be built, and not for lack of access
    return null;
  }
  // Each widget keeps its own range unless the dashboard sets one; with none there is no single range to show.
  const range = doc.range ? resolveRange(doc.range, zone, now) : null;
  const each = Math.max(20, Math.floor(SNAPSHOT_ROWS / done.length));
  const shape = (rows) => ({
    kind: 'dashboard',
    name: doc.name,
    widgets: done.map((w) => (!w.result ? w : {
      ...w.entry.layout, chart: w.entry.widget.chart, title: w.entry.widget.title || w.entry.report?.name || null, ...(viewOf(w.entry.config) && { view: viewOf(w.entry.config) }), ...(isAsOf(viewOf(w.entry.config)) && { asOf: true }), ...(w.range && { range: w.range }), config: w.config, result: cut(w.result, Math.min(rows, each), viewOf(w.entry.config)),
    })),
  });
  return { range: range && { start: range.start, end: range.end, label: range.label }, data: fit(shape) };
}

// ---------------------------------------------------------------- claims

const lostClaim = () => Object.assign(new Error('Claim lost'), { claimLost: true });
const unclaimed = (at) => ({ $or: [{ claimedAt: null }, { claimedAt: { $lt: new Date(at.getTime() - STALE_CLAIM_MS) } }] });

// The key of a schedule's current slot: a scheduled run always uses it, so each slot is sent once to each person.
const SLOT_KEY = { $concat: ['s', { $toString: { $toLong: '$nextRunAt' } }] };
// How recent a dead manual run must be for the next run-now to carry on with its key (and skip who already got it).
export const MANUAL_RESUME_MS = HOUR;

/**
 * The key a run-now uses, decided inside the claim itself: the stored key only when it belongs to the same
 * unfinished work (the current slot's key, or an `m` key from a dead run no older than MANUAL_RESUME_MS),
 * else a new `m` key. A claim that is free carries no key (finishing clears it).
 */
const manualKey = (at) => ({
  $cond: [
    {
      $and: [
        { $gt: ['$claimedAt', null] },
        { $gt: [{ $strLenBytes: { $ifNull: ['$runKey', ''] } }, 0] },
        { $or: [
          { $eq: ['$runKey', SLOT_KEY] },
          { $and: [{ $eq: [{ $substrBytes: ['$runKey', 0, 1] }, 'm'] }, { $gte: ['$claimedAt', new Date(at.getTime() - MANUAL_RESUME_MS)] }] },
        ] },
      ],
    },
    '$runKey',
    { $literal: `m${at.getTime()}` },
  ],
});

/**
 * Atomically takes an item: `build(at)` is the filter, with `at` the real time of the claim (never the
 * tick's start, which can be long gone). The claim token, the claim time and (for schedules) the run key
 * are written in that one update, so a crash can't leave a claim without its key. Returns the item as claimed.
 */
async function claim(Model, build, runKey) {
  const at = new Date();
  const token = new mongoose.Types.ObjectId().toString();
  const original = await Model.findOneAndUpdate(
    build(at),
    [{ $set: { claimedAt: at, claimToken: token, ...(runKey && { runKey: runKey(at) }) } }],
    { new: true },
  ).lean();
  return original ? { original, token } : null;
}

/** What a claim holder may do: keep the claim fresh (throws if it was taken over), and finish. */
function holder(Model, original, token) {
  const key = { _id: original._id, tenantId: original.tenantId, claimToken: token };
  return {
    async renew() {
      const res = await Model.updateOne(key, { $set: { claimedAt: new Date() } });
      if (!res.matchedCount) throw lostClaim();
    },
    // `set` only if the item wasn't edited since the claim; otherwise just `always`, so the user's edit stands. Always releases.
    async finish(set, always = {}) {
      const release = { claimedAt: null, claimToken: null, ...(original.runKey !== undefined && { runKey: null }) };
      // A document from before `rev` existed has none, which `{ rev: null }` matches (a stored 0 matches 0).
      const whole = await Model.updateOne({ ...key, rev: original.rev ?? null }, { $set: { ...set, ...release } });
      if (!whole.matchedCount) await Model.updateOne(key, { $set: { ...always, ...release } });
    },
  };
}

// ---------------------------------------------------------------- running one schedule

const tell = (tenantId, item) => quietly('report schedule', () => notify(tenantId, [item]));
const systemAudit = (tenantId, action, schedule, summary) => audit({}, {
  action, category: 'reports', tenantId, actor: { name: 'System' }, target: { type: 'schedule', id: schedule._id, label: summary }, summary,
});

async function sendSnapshots(schedule, owner, target, now, runKey, tick) {
  const out = { sent: 0, skipped: [], failed: 0 };
  for (const recipientId of schedule.recipients) {
    try {
      await tick();
      const recipient = await actorFor(schedule.tenantId, recipientId);
      if (!recipient) continue; // inactive or gone: skipped silently
      const computed = await computeFor(recipient, schedule, target, now, tick);
      if (!computed) {
        out.skipped.push(recipient.name);
        await tell(schedule.tenantId, {
          userId: owner.userId, type: 'report_scheduled', title: `Skipped for ${recipient.name}: no access`.slice(0, 200),
          body: `“${target.title}” wasn’t sent to them.`.slice(0, 500), link: '/reports', dedupeKey: `report-skipped:${schedule._id}:${runKey}:${recipientId}`,
        });
        continue;
      }
      const key = { tenantId: schedule.tenantId, scheduleId: schedule._id, recipientId, runKey };
      let snapshot;
      try {
        snapshot = await ReportSnapshot.create({ ...key, title: target.title, ...computed });
        out.sent += 1;
      } catch (err) {
        if (err?.code !== 11000) throw err;
        // This run already saved it; if it died before telling them, tell them now (the dedupe key makes a repeat harmless).
        snapshot = await ReportSnapshot.findOne(key).select('_id').lean();
        if (!snapshot) continue;
      }
      await tell(schedule.tenantId, {
        userId: recipientId, type: 'report_scheduled', title: `“${target.title}” is ready`.slice(0, 200),
        body: `Your ${schedule.frequency} report from ${owner.name}.`.slice(0, 500), link: `/reports/snapshots/${snapshot._id}`, dedupeKey: `report-snapshot:${snapshot._id}`,
      });
    } catch (err) {
      if (err.claimLost) throw err;
      out.failed += 1;
      logger.error({ message: 'Report snapshot failed', scheduleId: String(schedule._id), recipientId: String(recipientId), error: err.message });
    }
  }
  return out;
}

/**
 * Runs a schedule the caller has claimed. Whatever happens the claim is released and, for a scheduled
 * (not manual) run, `nextRunAt` moves on, so a broken schedule neither blocks nor retries every tick. Only
 * the holder of the claim may finish, and only an unedited schedule is paused or rescheduled.
 */
async function runClaimed(schedule, token, now, { manual }) {
  const claimed = holder(ReportSchedule, schedule, token);
  const { runKey } = schedule; // written by the claim itself; see manualKey
  const ran = new Date();
  const set = { lastRunAt: ran, lastError: null, ...(!manual && { tries: 0 }) };
  // Trouble that may pass (a timeout, the database away for a moment): the slot is kept, so the next tick goes on with the same run key
  // and nobody who was already sent this run gets it twice. The owner hears of it once the last try has failed.
  const tries = (schedule.tries || 0) + 1;
  const again = !manual && tries < MAX_TRIES;
  const result = { sent: 0, skipped: [], failed: 0, paused: false, pausedReason: null };
  try {
    const owner = await actorFor(schedule.tenantId, schedule.ownerId);
    if (!owner) {
      Object.assign(set, { active: false, pausedReason: 'owner-inactive' });
      result.paused = true;
      result.pausedReason = 'owner-inactive';
    } else {
      const target = await loadTarget(owner, schedule);
      if (!target) {
        Object.assign(set, { active: false, pausedReason: 'report-unavailable' });
        result.paused = true;
        result.pausedReason = 'report-unavailable';
        await tell(schedule.tenantId, {
          userId: owner.userId, type: 'report_scheduled', title: 'A scheduled report was paused',
          body: 'Its report or dashboard was deleted or is no longer shared with you.', link: '/reports', dedupeKey: `report-paused:${schedule._id}:${runKey}`,
        });
        systemAudit(schedule.tenantId, 'schedule.paused', schedule, 'Paused a schedule because its report is unavailable');
      } else {
        Object.assign(result, await sendSnapshots(schedule, owner, target, now, runKey, claimed.renew));
        if (result.failed && again) Object.assign(set, { tries, lastError: schedule.lastError ?? null });
        else if (result.failed) {
          set.lastError = `Couldn’t send to ${result.failed} ${result.failed === 1 ? 'person' : 'people'}.`;
          await tell(schedule.tenantId, {
            userId: owner.userId, type: 'report_scheduled', title: `Couldn’t send “${target.title}” to everyone`.slice(0, 200),
            body: 'Something went wrong for some recipients. It will run again at the next time.', link: '/reports', dedupeKey: `report-failed:${schedule._id}:${runKey}`,
          });
        }
      }
    }
  } catch (err) {
    if (err.claimLost) return result; // someone else has it now; they finish it
    result.failed += 1;
    logger.error({ message: 'Report schedule failed', scheduleId: String(schedule._id), error: err.message });
    if (again) Object.assign(set, { tries, lastError: schedule.lastError ?? null });
    else set.lastError = 'This run failed.';
    if (!again) await tell(schedule.tenantId, {
      userId: schedule.ownerId, type: 'report_scheduled', title: 'A scheduled report couldn’t run',
      body: 'Something went wrong. It will try again at the next time.', link: '/reports', dedupeKey: `report-failed:${schedule._id}:${runKey}`,
    });
  }
  if (!manual && !set.tries) {
    try {
      set.nextRunAt = nextRunAt(schedule, now);
    } catch (err) {
      Object.assign(set, { active: false, pausedReason: 'bad-schedule' });
    }
  }
  await claimed.finish(set, { lastRunAt: ran });
  return result;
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

function alertText(alert, result, change) {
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

const intervalOf = (alert) => (alert.checkEvery === 'hour' ? HOUR : 24 * HOUR);

async function evaluateAlert(alert, token, now) {
  const claimed = holder(ReportAlert, alert, token);
  const slot = new Date(alert.nextRunAt).getTime(); // notices are keyed on the slot being checked, so a takeover can't repeat them
  const set = { lastCheckedAt: now, lastError: null, tries: 0, nextRunAt: new Date(now.getTime() + intervalOf(alert)) };
  const tries = (alert.tries || 0) + 1;
  try {
    const owner = await actorFor(alert.tenantId, alert.ownerId);
    if (!owner) {
      set.active = false;
    } else {
      const query = alertQuery(alert);
      const result = await runQuery(owner, query, { now });
      const value = Number.isFinite(result.totals.value) ? result.totals.value : 0;
      set.lastValue = value;
      const { hit, change } = judge(alert, value, result.previousTotals?.value);
      const cooled = !alert.lastTriggeredAt || now.getTime() - new Date(alert.lastTriggeredAt).getTime() >= alert.cooldownHours * HOUR;
      if (hit && cooled) {
        set.lastTriggeredAt = now;
        const text = alertText(alert, result, change);
        const entry = getEntry(alert.config.dataset);
        // A money figure is of one currency, and its link has to say so (a count's covers them all).
        const opened = entry.drill?.({ currency: result.meta?.format === 'money' ? query.filters?.currency : undefined }, query);
        // The mark tells the page the filters in the address are a report's.
        const link = opened ? (opened.includes('?') ? `${opened}&via=reports` : opened) : '/reports';
        for (const recipientId of alert.recipients) {
          try {
            await claimed.renew();
            const recipient = await actorFor(alert.tenantId, recipientId);
            if (!recipient) continue;
            try {
              assertAccess(recipient, query); // someone who can't use the dataset never sees its value
            } catch (err) {
              if (err.status === 403) continue;
              throw err;
            }
            await notify(alert.tenantId, [{
              userId: recipientId, type: 'report_alert', title: text.title.slice(0, 200), body: text.body.slice(0, 500), link, dedupeKey: `report-alert:${alert._id}:${slot}:${recipientId}`,
            }]);
          } catch (err) {
            if (err.claimLost) throw err;
            logger.error({ message: 'Report alert notice failed', alertId: String(alert._id), recipientId: String(recipientId), error: err.message });
          }
        }
      }
    }
  } catch (err) {
    if (err.claimLost) return;
    set.lastError = 'This check failed.';
    logger.error({ message: 'Report alert failed', alertId: String(alert._id), error: err.message });
    if (err.status === 403 || err.status === 404) {
      // It can never work as it is (access lost, dataset gone): switch it off and say so once, as schedules do.
      set.active = false;
      await tell(alert.tenantId, {
        userId: alert.ownerId, type: 'report_alert', title: `Alert “${alert.name}” was switched off`.slice(0, 200),
        body: 'You can no longer use its data. Edit it and turn it back on if that changes.', link: '/reports', dedupeKey: `report-alert-off:${alert._id}:${slot}`,
      });
    } else if (tries < MAX_TRIES) {
      // It may pass (a timeout, the database away for a moment): the same check is tried again on the next ticks, quietly.
      Object.assign(set, { tries, lastError: alert.lastError ?? null, nextRunAt: alert.nextRunAt });
    } else if (!alert.lastError) {
      // Trouble that stays is told once, when it starts; it stays quiet while the previous check also failed.
      await tell(alert.tenantId, {
        userId: alert.ownerId, type: 'report_alert', title: `Couldn’t check “${alert.name}”`.slice(0, 200),
        body: 'Something went wrong. It will try again at the next check.', link: '/reports', dedupeKey: `report-alert-failed:${alert._id}:${slot}`,
      });
    }
  }
  await claimed.finish(set);
}

// ---------------------------------------------------------------- the tick

/**
 * The due items of live workspaces: the most overdue workspaces first, and at most a few from each, so
 * neither a deactivated workspace nor a busy one can keep the others from running. Interleaved.
 */
async function dueBatch(Model, now, inactive) {
  const match = { active: true, nextRunAt: { $lte: now }, ...(inactive.length && { tenantId: { $nin: inactive } }) };
  const tenants = await Model.aggregate([
    { $match: match }, { $sort: { nextRunAt: 1 } }, { $group: { _id: '$tenantId', first: { $first: '$nextRunAt' } } }, { $sort: { first: 1 } }, { $limit: TENANTS_PER_TICK },
  ]);
  const lists = await Promise.all(tenants.map((t) => Model.find({ ...match, tenantId: t._id }).sort({ nextRunAt: 1 }).limit(PER_TENANT).lean()));
  const out = [];
  for (let i = 0; i < PER_TENANT; i += 1) for (const list of lists) if (list[i]) out.push(list[i]);
  return out;
}

/** Claims due schedules and alerts one at a time ({ tenantId, _id, due, claim free or stale }) and runs them. */
export async function runReportJobs(now = new Date()) {
  const inactive = (await Tenant.find({ isActive: false }).select('_id').lean()).map((t) => t._id);
  const tally = { schedules: 0, alerts: 0 };
  for (const due of await dueBatch(ReportSchedule, now, inactive)) {
    try {
      const held = await claim(ReportSchedule, (at) => ({ tenantId: due.tenantId, _id: due._id, active: true, nextRunAt: { $lte: now }, ...unclaimed(at) }), () => SLOT_KEY);
      if (!held) continue; // another run has it
      await runClaimed(held.original, held.token, now, { manual: false });
      tally.schedules += 1;
    } catch (err) {
      logger.error({ message: 'Report schedule tick failed', scheduleId: String(due._id), error: err.message });
    }
  }
  for (const due of await dueBatch(ReportAlert, now, inactive)) {
    try {
      const held = await claim(ReportAlert, (at) => ({ tenantId: due.tenantId, _id: due._id, active: true, nextRunAt: { $lte: now }, ...unclaimed(at) }));
      if (!held) continue;
      await evaluateAlert(held.original, held.token, now);
      tally.alerts += 1;
    } catch (err) {
      logger.error({ message: 'Report alert tick failed', alertId: String(due._id), error: err.message });
    }
  }
  return tally;
}

/** Runs the schedules and alerts every five minutes, on a timer and a flag of their own: a slow report never holds up another job. Returns a stop function. */
export function startReportJobs({ every = 5 * 60_000, run = runReportJobs } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await quietly('report jobs', () => run());
    } finally {
      running = false;
    }
  };
  tick();
  const timer = setInterval(tick, every);
  timer.unref();
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------- schedules (API)

async function presentSchedules(user, items) {
  const reportIds = items.filter((i) => i.savedReportId).map((i) => i.savedReportId);
  const dashboardIds = items.filter((i) => i.dashboardId).map((i) => i.dashboardId);
  const filter = await visibleFilter(user);
  const [reports, dashboards, people] = await Promise.all([
    reportIds.length ? SavedReport.find({ ...filter, _id: { $in: reportIds } }).select('name').lean() : [],
    dashboardIds.length ? ReportDashboard.find({ ...filter, _id: { $in: dashboardIds } }).select('name').lean() : [],
    User.find({ tenantId: user.tenantId, _id: { $in: items.flatMap((i) => [i.ownerId, ...i.recipients]) } }).select('name').lean(),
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
  if (timing || body.active === true) Object.assign(patch, { nextRunAt: nextRunAt({ ...merged, ...patch }, now), tries: 0 }); // resuming never replays what was missed
  const updated = await ReportSchedule.findOneAndUpdate(
    { _id: id, tenantId: user.tenantId },
    { $set: patch, $inc: { rev: 1 }, ...(Object.keys(unset).length && { $unset: unset }) },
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
 * Send now. Uses the job's claim (free or stale, and not run in the last 30 seconds by the real clock), so a
 * double click or a click during a scheduled run does one run. It does not move `nextRunAt`.
 */
export async function runScheduleNow(user, id, { now = new Date() } = {}) {
  await loadOwned(ReportSchedule, user, id);
  const held = await claim(ReportSchedule, (at) => ({
    tenantId: user.tenantId,
    _id: id,
    $and: [unclaimed(at), { $or: [{ lastRunAt: null }, { lastRunAt: { $lt: new Date(at.getTime() - MANUAL_GAP_MS) } }] }],
  }), manualKey);
  if (!held) throw fail('This report is already being sent. Try again in a moment.', 409);
  const { sent, skipped, failed, paused, pausedReason } = await runClaimed(held.original, held.token, now, { manual: true });
  return { sent, skipped, failed, paused, pausedReason };
}

// ---------------------------------------------------------------- snapshots (API)

// An as-of report has no date range, whatever an older copy stored.
const asOfCopy = (s) => s.data?.kind === 'report' && isAsOf(knownView(s.data.view));
const summary = (s) => ({ id: String(s._id), title: s.title, range: asOfCopy(s) ? null : s.range, scheduleId: s.scheduleId ? String(s.scheduleId) : null, createdAt: s.createdAt });

export async function listSnapshots(user) {
  return (await ReportSnapshot.find({ tenantId: user.tenantId, recipientId: user.userId }).select('-data.result -data.config -data.widgets').sort({ createdAt: -1, _id: -1 }).limit(50).lean()).map(summary);
}

// Why a stored config can't be shown to this person now (money, role, or its dataset no longer exists); null when it can.
const denied = (user, config) => unavailableReason(user, config) || (getEntry(config?.dataset) ? null : 'access');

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

async function presentAlerts(asked, items) {
  const people = await names([...new Set(items.flatMap((i) => [String(i.ownerId), ...i.recipients.map(String)]))]);
  const user = (await actorFor(asked.tenantId, asked.userId)) || asked; // the role they have now
  return items.map((i) => {
    // The last figure is only shown to someone who could run the alert's query today (an owner who lost access doesn't keep seeing it).
    const unavailable = denied(user, i.config);
    return {
      id: String(i._id), name: i.name, config: i.config, condition: i.condition, threshold: i.threshold, timeZone: i.timeZone, checkEvery: i.checkEvery,
      cooldownHours: i.cooldownHours, active: i.active, ownerId: String(i.ownerId), ownerName: people.get(String(i.ownerId)) || null, mine: same(i.ownerId, asked.userId), canEdit: true,
      recipients: i.recipients.map((r) => ({ id: String(r), name: people.get(String(r)) || null })),
      lastCheckedAt: i.lastCheckedAt, lastTriggeredAt: i.lastTriggeredAt, lastValue: unavailable ? null : i.lastValue, unavailable, nextRunAt: i.nextRunAt, lastError: i.lastError, createdAt: i.createdAt,
    };
  });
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
  if (body.active === true || body.config) Object.assign(patch, { nextRunAt: now, tries: 0 });
  if (body.active === true) patch.lastError = null; // still broken? it says so once more
  // A new query makes the old reading, trigger and error meaningless.
  if (body.config) Object.assign(patch, { lastValue: null, lastTriggeredAt: null, lastError: null });
  // A shorter interval brings the next check forward; a longer one leaves it where it is.
  if (body.checkEvery && patch.nextRunAt === undefined) patch.nextRunAt = new Date(Math.min(new Date(old.nextRunAt).getTime(), now.getTime() + intervalOf(patch)));
  const updated = await ReportAlert.findOneAndUpdate({ _id: id, tenantId: user.tenantId }, { $set: patch, $inc: { rev: 1 } }, { new: true }).lean();
  if (!updated) throw notFound();
  return { item: (await presentAlerts(user, [updated]))[0], before: old };
}

export async function deleteAlert(user, id) {
  const old = await loadOwned(ReportAlert, user, id);
  await ReportAlert.deleteOne({ _id: id, tenantId: user.tenantId });
  return old;
}
