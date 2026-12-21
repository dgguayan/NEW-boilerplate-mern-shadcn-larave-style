import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_reports_jobs_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { default: Notification } = await import('../models/Notification.model.js');
const { default: AuditLog } = await import('../models/AuditLog.model.js');
const { Client, ClientInvoice } = await import('../models/Client.model.js');
const { Team, TeamMember } = await import('../models/Team.model.js');
const { reportModels, ReportSchedule, ReportSnapshot, ReportAlert, ReportGoal, SavedReport } = await import('../models/Report.model.js');
const { register } = await import('../services/reports/catalog.js');
const { signAccessToken } = await import('../utils/jwt.js');
const { default: logger } = await import('../utils/logger.js');
const { nextRunAt, runReportJobs, startReportJobs } = await import('../services/reports/jobs.js');
const { getGoal, goalStatus, listGoals } = await import('../services/reports/goals.js');

logger.silent = true; // the failure tests log on purpose

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const accounts = {};
let workspace;
let external;
let teamA;
let server;
let base;

const CLIENTS = { dataset: 'clients', measure: 'count', range: { preset: 'last90' } };
const MONEY = { dataset: 'test-money', measure: 'total', filters: { currency: 'USD' }, range: { preset: 'last90' } };
const MINE = { dataset: 'test-mine', measure: 'count', range: { preset: 'last7' } };
const slow = { ms: 0 }; // makes the test-slow dataset take that long
const boom = { on: false }; // makes the test-boom dataset fail
const ADMINS = { dataset: 'test-admin-only', measure: 'count', range: { preset: 'last7' } };

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([...reportModels, Tenant, User, TeamMember, Notification].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-jobs-test' });
  external = await Tenant.create({ name: 'Other', slug: 'other-jobs-test' });
  const people = [['Alice', 'manager', workspace], ['Bob', 'user', workspace], ['Carol', 'manager', workspace], ['Dan', 'manager', workspace],
    ['Admin', 'admin', workspace], ['Gone', 'manager', workspace], ['Outsider', 'admin', external]];
  for (const [name, role, tenant] of people) {
    const account = await User.create({ name, role, tenantId: tenant._id, email: `${name.toLowerCase()}@jobs.test`, passwordHash: 'unused' });
    accounts[name] = { id: String(account._id), tenantId: tenant._id, role, name, token: signAccessToken({ userId: account._id, role, tenantId: tenant._id, name }) };
  }
  teamA = await Team.create({ tenantId: workspace._id, name: 'Team A', nameKey: 'team a', ownerId: accounts.Admin.id, visibility: 'private' });
  for (const who of ['Alice', 'Bob']) await TeamMember.create({ tenantId: workspace._id, teamId: teamA._id, userId: accounts[who].id, role: 'member', joinedAt: new Date() });
  register({
    key: 'test-money', label: 'Test money', module: 'clients', kind: 'dataset', money: true,
    source: async (user) => ({ model: Client, match: { tenantId: user.tenantId, deletedAt: null } }),
    dateFields: ['createdAt'], defaultDateField: 'createdAt', dimensions: {}, currencyPath: 'currency',
    measures: { total: { label: 'Total', op: 'count', money: true, format: 'money' } }, filters: [],
  });
  // Each viewer sees only the clients they own, so the same report has a different figure per person.
  register({
    key: 'test-mine', label: 'Mine', module: 'clients', kind: 'dataset', money: false,
    source: async (user) => ({ model: Client, match: { tenantId: user.tenantId, deletedAt: null, ownerId: new mongoose.Types.ObjectId(String(user.userId)) } }),
    dateFields: ['createdAt'], defaultDateField: 'createdAt', dimensions: {}, measures: { count: { label: 'Count', op: 'count', format: 'number' } }, filters: [],
  });
  register({
    key: 'test-admin-only', label: 'Admin only', module: 'clients', kind: 'dataset', money: false, roles: ['admin', 'superadmin'],
    source: async (user) => ({ model: Client, match: { tenantId: user.tenantId, deletedAt: null } }),
    dateFields: ['createdAt'], defaultDateField: 'createdAt', dimensions: {}, measures: { count: { label: 'Count', op: 'count' } }, filters: [],
  });
  const clientsOf = (user) => ({ model: Client, match: { tenantId: user.tenantId, deletedAt: null } });
  register({
    key: 'test-slow', label: 'Slow', module: 'clients', kind: 'dataset', money: false,
    source: async (user) => {
      if (slow.ms) await new Promise((resolve) => setTimeout(resolve, slow.ms));
      return clientsOf(user);
    },
    dateFields: ['createdAt'], defaultDateField: 'createdAt', dimensions: {}, measures: { count: { label: 'Count', op: 'count', format: 'number' } }, filters: [],
  });
  register({
    key: 'test-boom', label: 'Boom', module: 'clients', kind: 'dataset', money: false,
    source: async (user) => {
      if (boom.on) throw new Error('kaboom');
      return clientsOf(user);
    },
    dateFields: ['createdAt'], defaultDateField: 'createdAt', dimensions: {}, measures: { count: { label: 'Count', op: 'count', format: 'number' } }, filters: [],
  });
  const owned = (who, n, tag, createdAt) => Array.from({ length: n }, (_, i) => ({
    tenantId: workspace._id, name: `${who} ${tag} ${i}`, nameKey: `${who}-${tag}-${i}`.toLowerCase(), status: 'active', ownerId: new mongoose.Types.ObjectId(accounts[who].id),
    currency: 'USD', createdAt, updatedAt: createdAt, deletedAt: null,
  }));
  const now = new Date();
  await Client.collection.insertMany([
    ...owned('Alice', 3, 'new', now), ...owned('Dan', 1, 'new', now), ...owned('Carol', 3, 'new', now), ...owned('Carol', 2, 'old', new Date(now.getTime() - 10 * DAY)),
  ]);
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  if (mongoose.connection.readyState === 1) await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

async function raw(actor, method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(actor && { Authorization: `Bearer ${accounts[actor].token}` }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
async function call(actor, method, path, body, status = 200) {
  const { status: got, body: payload } = await raw(actor, method, path, body);
  assert.equal(got, status, `${method} ${path} as ${actor}: ${JSON.stringify(payload)}`);
  return payload.data;
}
const actorOf = (name) => ({ userId: accounts[name].id, tenantId: String(accounts[name].tenantId), role: accounts[name].role, name });
const saveReport = (actor, config, extra = {}) => call(actor, 'POST', '/reports/saved', { name: 'Report', config, ...extra }, 201);
const schedule = (actor, extra, status = 201) => call(actor, 'POST', '/reports/schedules', { frequency: 'daily', hour: 8, ...extra }, status);
const alertFor = (actor, extra, status = 201) => call(actor, 'POST', '/reports/alerts', { name: 'Watch', config: MINE, condition: 'above', threshold: 1, ...extra }, status);
const ids = (...who) => who.map((w) => accounts[w].id);
const notes = (who, type) => Notification.find({ tenantId: accounts[who].tenantId, userId: accounts[who].id, ...(type && { type }) }).sort({ createdAt: 1 }).lean();
const due = (id, at = new Date(Date.now() - DAY)) => ReportSchedule.updateOne({ _id: id }, { $set: { nextRunAt: at } });
const snapshotsOf = (scheduleId) => ReportSnapshot.find({ scheduleId }).lean();
const titles = (list) => list.map((n) => n.title);

test('requires sign-in', async () => {
  for (const path of ['goals', 'schedules', 'alerts', 'snapshots']) await call(null, 'GET', `/reports/${path}`, undefined, 401);
});

// ------------------------------------------------------------------ time

test('nextRunAt: weekly Monday 08:00 in Manila from a Sunday', () => {
  const rule = { frequency: 'weekly', weekday: 1, hour: 8, timeZone: 'Asia/Manila' };
  // Sunday 20 Dec 2026 12:00 UTC is Sunday 20:00 in Manila; Monday 08:00 Manila is 00:00 UTC.
  assert.equal(nextRunAt(rule, new Date('2026-12-20T12:00:00Z')).toISOString(), '2026-12-21T00:00:00.000Z');
  assert.equal(nextRunAt(rule, new Date('2026-12-20T23:00:00Z')).toISOString(), '2026-12-21T00:00:00.000Z'); // Monday 07:00 local: today
  assert.equal(nextRunAt(rule, new Date('2026-12-21T00:00:00Z')).toISOString(), '2026-12-28T00:00:00.000Z'); // exactly on the slot: next week
});

test('nextRunAt: monthly day 28 in February, and the next month after it', () => {
  const rule = { frequency: 'monthly', monthDay: 28, hour: 9, timeZone: 'UTC' };
  assert.equal(nextRunAt(rule, new Date('2027-02-10T00:00:00Z')).toISOString(), '2027-02-28T09:00:00.000Z');
  assert.equal(nextRunAt(rule, new Date('2027-02-28T10:00:00Z')).toISOString(), '2027-03-28T09:00:00.000Z');
  assert.equal(nextRunAt(rule, new Date('2028-02-28T10:00:00Z')).toISOString(), '2028-03-28T09:00:00.000Z'); // leap year
});

test('nextRunAt: an hour that does not exist on a daylight-saving day moves to the next valid time', () => {
  const rule = { frequency: 'daily', hour: 2, timeZone: 'America/New_York' };
  // 14 Mar 2027: 02:00 never happens in New York; the first valid time is 03:00 EDT (07:00 UTC).
  const slot = nextRunAt(rule, new Date('2027-03-13T12:00:00Z'));
  assert.equal(slot.toISOString(), '2027-03-14T07:00:00.000Z');
  assert.equal(nextRunAt(rule, slot).toISOString(), '2027-03-15T06:00:00.000Z'); // 02:00 EDT the next day
  assert.throws(() => nextRunAt({ ...rule, timeZone: 'Nowhere/Land' }, new Date()), (e) => e.status === 422);
});

// ------------------------------------------------------------------ goals

test('goal status: 40% of target at half the period is behind, 60% on track, the target reached', () => {
  assert.equal(goalStatus(40, 100, 0.5), 'behind');
  assert.equal(goalStatus(60, 100, 0.5), 'onTrack');
  assert.equal(goalStatus(50, 100, 0.5), 'onTrack');
  assert.equal(goalStatus(100, 100, 0.1), 'reached');
  assert.equal(goalStatus(0, 100, 0), 'onTrack');
});

test('only managers and admins create goals; configs must be one number, with one currency for money', async () => {
  const body = { name: 'Clients', config: { dataset: 'clients', measure: 'count' }, target: 100, period: 'month' };
  await call('Bob', 'POST', '/reports/goals', body, 403);
  for (const bad of [{ target: 0 }, { target: -5 }, { period: 'week' }, { name: '' }, { timeZone: 'Nowhere/Land' }]) {
    assert.equal((await raw('Alice', 'POST', '/reports/goals', { ...body, ...bad })).status, 422, JSON.stringify(bad));
  }
  const config = (extra) => ({ ...body, config: { ...body.config, ...extra } });
  assert.equal((await raw('Alice', 'POST', '/reports/goals', config({ groupBy: ['status'] }))).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/goals', config({ interval: 'month' }))).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/goals', config({ dataset: 'clientHealth', measure: 'count' }))).status, 422); // a multi-row special
  assert.equal((await raw('Alice', 'POST', '/reports/goals', config({ dataset: 'nope' }))).status, 404);
  // Money: one currency or 422.
  const money = (filters) => ({ ...body, config: { dataset: 'test-money', measure: 'total', filters } });
  assert.equal((await raw('Alice', 'POST', '/reports/goals', money({}))).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/goals', money({ currency: 'dollars' }))).status, 422);
  const made = await call('Alice', 'POST', '/reports/goals', money({ currency: 'USD' }), 201);
  assert.equal(made.current.currency, 'USD');
  assert.equal(made.history.length, 6);
  const dataset = await raw('Alice', 'POST', '/reports/goals', { ...body, config: { dataset: 'test-admin-only', measure: 'count' } });
  assert.equal(dataset.status, 403);
  assert.equal(dataset.body.message, 'You don’t have access to this report.');
});

test('goal figures are computed for the viewer', async () => {
  const goal = await call('Alice', 'POST', '/reports/goals', { name: 'My clients', config: { dataset: 'test-mine', measure: 'count' }, target: 10, period: 'month', visibility: 'tenant' }, 201);
  assert.equal(goal.current.value, 3);
  assert.equal(goal.current.pct, 30);
  assert.deepEqual(goal.history.map((h) => h.target), Array(6).fill(10));
  assert.equal(goal.history[5].value, 3);
  const asDan = (await call('Dan', 'GET', '/reports/goals')).find((g) => g.goal.id === goal.goal.id);
  assert.equal(asDan.current.value, 1); // Dan's own clients, not Alice's
  assert.equal(asDan.goal.mine, false);
  assert.equal((await call('Dan', 'GET', `/reports/goals/${goal.goal.id}`)).current.value, 1);
});

test('status maths over a real period, with the clock injected', async () => {
  const made = await call('Alice', 'POST', '/reports/goals', { name: 'June', config: { dataset: 'clients', measure: 'count' }, target: 100, period: 'month', visibility: 'private' }, 201);
  const row = (i) => ({ tenantId: workspace._id, name: `June ${i}`, nameKey: `june-${i}`, status: 'active', currency: 'USD', createdAt: new Date('2027-06-05T10:00:00Z'), updatedAt: new Date(), deletedAt: null });
  const add = (from, to) => Client.collection.insertMany(Array.from({ length: to - from }, (_, i) => row(from + i)));
  const now = new Date('2027-06-16T00:00:00Z'); // 15 of 30 days: exactly half
  const read = async () => (await listGoals(actorOf('Alice'), { now })).find((g) => g.goal.id === made.goal.id);
  await add(0, 40);
  let item = await read();
  assert.deepEqual([item.current.value, item.current.pct, item.current.status, item.current.elapsed], [40, 40, 'behind', 0.5]);
  await add(40, 60);
  assert.equal((await read()).current.status, 'onTrack');
  await add(60, 100);
  assert.equal((await read()).history, undefined); // the list carries the current figure only
  item = await getGoal(actorOf('Alice'), made.goal.id, { now });
  assert.equal(item.current.status, 'reached');
  assert.equal(item.history.length, 6);
  assert.equal(item.history[5].value, 100);
  assert.equal(item.history[4].value, 0);
  assert.equal(new Date(item.history[5].periodStart).toISOString(), '2027-06-01T00:00:00.000Z');
  assert.equal(new Date(item.history[0].periodStart).toISOString(), '2027-01-01T00:00:00.000Z');
  await Client.collection.deleteMany({ name: /^June / });
});

test('a money goal is absent for role user, 404 by id, and shows its currency to those who see it', async () => {
  const goal = await call('Alice', 'POST', '/reports/goals', { name: 'Revenue', config: { dataset: 'test-money', measure: 'total', filters: { currency: 'USD' } }, target: 50, period: 'quarter', visibility: 'tenant' }, 201);
  assert.ok(!(await call('Bob', 'GET', '/reports/goals')).some((g) => g.goal.id === goal.goal.id));
  await call('Bob', 'GET', `/reports/goals/${goal.goal.id}`, undefined, 404);
  await call('Bob', 'PATCH', `/reports/goals/${goal.goal.id}`, { name: 'x' }, 404);
  await call('Bob', 'DELETE', `/reports/goals/${goal.goal.id}`, undefined, 404);
  const asCarol = await call('Carol', 'GET', `/reports/goals/${goal.goal.id}`);
  assert.equal(asCarol.current.currency, 'USD');
  assert.equal(asCarol.current.format, 'money');
  // Even a team-shared money goal never reaches Bob, who is in the team.
  const team = await call('Alice', 'POST', '/reports/goals', { name: 'Team revenue', config: { dataset: 'test-money', measure: 'total', filters: { currency: 'USD' } }, target: 5, period: 'year', visibility: 'team', teamId: String(teamA._id) }, 201);
  assert.ok(!(await call('Bob', 'GET', '/reports/goals')).some((g) => g.goal.id === team.goal.id));
});

test('goal visibility: invisible is 404 for every verb, visible but not yours is 403 unless admin', async () => {
  const mine = await call('Alice', 'POST', '/reports/goals', { name: 'Private', config: { dataset: 'clients', measure: 'count' }, target: 9, period: 'year' }, 201);
  for (const who of ['Dan', 'Admin', 'Bob', 'Outsider']) {
    await call(who, 'GET', `/reports/goals/${mine.goal.id}`, undefined, 404);
    await call(who, 'PATCH', `/reports/goals/${mine.goal.id}`, { name: 'x' }, 404);
    await call(who, 'DELETE', `/reports/goals/${mine.goal.id}`, undefined, 404);
    assert.ok(!(await call(who, 'GET', '/reports/goals')).some((g) => g.goal.id === mine.goal.id));
  }
  const open = await call('Alice', 'POST', '/reports/goals', { name: 'Open', config: { dataset: 'clients', measure: 'count' }, target: 9, period: 'year', visibility: 'tenant' }, 201);
  await call('Dan', 'GET', `/reports/goals/${open.goal.id}`);
  await call('Dan', 'PATCH', `/reports/goals/${open.goal.id}`, { name: 'x' }, 403);
  await call('Dan', 'DELETE', `/reports/goals/${open.goal.id}`, undefined, 403);
  await call('Outsider', 'GET', `/reports/goals/${open.goal.id}`, undefined, 404);
  assert.equal((await call('Admin', 'PATCH', `/reports/goals/${open.goal.id}`, { name: 'Renamed', target: 20 })).goal.name, 'Renamed');
  await call('Alice', 'DELETE', `/reports/goals/${open.goal.id}`);
  await call('Alice', 'GET', `/reports/goals/${open.goal.id}`, undefined, 404);
  assert.equal((await ReportGoal.findById(open.goal.id)).deletedAt instanceof Date, true);
  const audited = await AuditLog.find({ tenantId: workspace._id, action: { $in: ['goal.created', 'goal.updated', 'goal.deleted'] } }).lean();
  assert.equal(new Set(audited.map((a) => a.action)).size, 3);
});

// ------------------------------------------------------------------ schedules

test('schedule creation: visibility, access, recipients and shape', async () => {
  const mine = await saveReport('Alice', CLIENTS);
  const shared = await saveReport('Alice', MONEY, { visibility: 'tenant' });
  await schedule('Dan', { savedReportId: mine.id, recipients: ids('Dan') }, 404); // a private report of someone else
  await schedule('Dan', { savedReportId: String(new mongoose.Types.ObjectId()), recipients: ids('Dan') }, 404);
  await schedule('Outsider', { savedReportId: mine.id, recipients: ids('Outsider') }, 404);
  const hidden = await call('Alice', 'POST', '/reports/dashboards', { name: 'Hidden', widgets: [{ id: 'a', x: 0, y: 0, w: 4, h: 3, config: CLIENTS }] }, 201);
  await schedule('Dan', { dashboardId: hidden.id, recipients: ids('Dan') }, 404);
  const asBob = await raw('Bob', 'POST', '/reports/schedules', { savedReportId: shared.id, frequency: 'daily', recipients: ids('Bob') });
  assert.equal(asBob.status, 403); // the engine's money gate
  assert.equal(asBob.body.message, 'You don’t have access to money figures.');
  assert.equal((await raw('Alice', 'POST', '/reports/schedules', { savedReportId: mine.id, frequency: 'weekly' })).status, 422); // weekly needs a weekday
  assert.equal((await raw('Alice', 'POST', '/reports/schedules', { savedReportId: mine.id, dashboardId: hidden.id, frequency: 'daily' })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/schedules', { savedReportId: mine.id, frequency: 'monthly', monthDay: 29 })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/schedules', { savedReportId: mine.id, frequency: 'daily', recipients: [] })).status, 422);
  // Recipients: active people of this workspace only.
  await User.updateOne({ _id: accounts.Gone.id }, { isActive: false });
  await schedule('Alice', { savedReportId: mine.id, recipients: ids('Gone') }, 422);
  await schedule('Alice', { savedReportId: mine.id, recipients: [...ids('Dan'), accounts.Outsider.id] }, 422);
  await User.updateOne({ _id: accounts.Gone.id }, { isActive: true });
  const made = await schedule('Alice', { savedReportId: mine.id, frequency: 'weekly', weekday: 1, timeZone: 'Asia/Manila', recipients: [...ids('Dan', 'Carol'), accounts.Dan.id] });
  assert.deepEqual(made.recipients.map((r) => r.name).sort(), ['Carol', 'Dan']); // deduplicated
  assert.equal(made.target.name, 'Report');
  assert.equal(new Date(made.nextRunAt).getUTCHours(), 0); // 08:00 in Manila
  assert.equal(made.active, true);
  assert.equal(made.monthDay, null);
});

test('schedules are the owner’s and the administrators’ only, and an administrator does not learn a private report’s name', async () => {
  const secret = await saveReport('Alice', CLIENTS, { name: 'Secret plan' });
  const made = await schedule('Alice', { savedReportId: secret.id, recipients: ids('Alice') });
  for (const who of ['Dan', 'Bob', 'Outsider']) {
    await call(who, 'GET', `/reports/schedules/${made.id}`, undefined, 404);
    await call(who, 'PATCH', `/reports/schedules/${made.id}`, { active: false }, 404);
    await call(who, 'DELETE', `/reports/schedules/${made.id}`, undefined, 404);
    await call(who, 'POST', `/reports/schedules/${made.id}/run-now`, {}, 404);
    assert.ok(!(await call(who, 'GET', '/reports/schedules')).some((s) => s.id === made.id));
  }
  const asAdmin = (await call('Admin', 'GET', '/reports/schedules')).find((s) => s.id === made.id);
  assert.ok(asAdmin);
  assert.equal(asAdmin.target.name, null);
  assert.equal(JSON.stringify(asAdmin).includes('Secret plan'), false);
  const paused = await call('Admin', 'PATCH', `/reports/schedules/${made.id}`, { active: false });
  assert.equal(paused.active, false);
  const resumed = await call('Alice', 'PATCH', `/reports/schedules/${made.id}`, { active: true });
  assert.equal(resumed.active, true);
  assert.ok(new Date(resumed.nextRunAt) > new Date());
  await call('Alice', 'DELETE', `/reports/schedules/${made.id}`);
  await call('Alice', 'GET', `/reports/schedules/${made.id}`, undefined, 404);
});

test('two job runs at once make one snapshot per recipient; after downtime a schedule runs once and moves on', async () => {
  const report = await saveReport('Alice', CLIENTS, { name: 'Weekly clients' });
  const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice', 'Carol', 'Gone') });
  await User.updateOne({ _id: accounts.Gone.id }, { isActive: false }); // skipped silently
  await due(made.id, new Date(Date.now() - 10 * DAY)); // ten missed days
  const now = new Date();
  await Promise.all([runReportJobs(now), runReportJobs(now), runReportJobs(now)]);
  const snaps = await snapshotsOf(made.id);
  assert.deepEqual(snaps.map((s) => String(s.recipientId)).sort(), ids('Alice', 'Carol').sort());
  assert.equal(snaps[0].data.kind, 'report');
  assert.equal(snaps[0].title, 'Weekly clients');
  const after = await ReportSchedule.findById(made.id).lean();
  assert.equal(after.claimedAt, null);
  assert.ok(after.nextRunAt > now && after.nextRunAt <= new Date(now.getTime() + DAY + 1000)); // the first slot after now, not ten catch-ups
  assert.ok(Math.abs(after.lastRunAt - Date.now()) < 60_000); // the real time of the run, whatever clock the tick was given
  const mail = (await notes('Alice', 'report_scheduled')).filter((n) => n.title === '“Weekly clients” is ready');
  assert.equal(mail.length, 1);
  const snap = snaps.find((s) => String(s.recipientId) === accounts.Alice.id);
  assert.equal(mail[0].link, `/reports/snapshots/${snap._id}`);
  assert.equal((await notes('Gone')).length, 0);
  await runReportJobs(now); // not due any more
  assert.equal((await snapshotsOf(made.id)).length, 2);
  await User.updateOne({ _id: accounts.Gone.id }, { isActive: true });
  const ttl = (await ReportSnapshot.collection.indexes()).find((i) => i.name === 'snapshot_ttl');
  assert.equal(ttl.expireAfterSeconds, 90 * 24 * 3600);
});

test('a recipient with no access gets no snapshot and the owner is told; figures never reach them', async () => {
  const money = await saveReport('Alice', MONEY, { name: 'Money report', visibility: 'tenant' });
  const made = await schedule('Alice', { savedReportId: money.id, recipients: ids('Alice', 'Bob') });
  await due(made.id);
  await runReportJobs(new Date());
  const snaps = await snapshotsOf(made.id);
  assert.deepEqual(snaps.map((s) => String(s.recipientId)), ids('Alice'));
  assert.equal(snaps[0].data.result.meta.currencies[0], 'USD');
  assert.ok(titles(await notes('Alice', 'report_scheduled')).includes('Skipped for Bob: no access'));
  assert.equal((await notes('Bob')).length, 0);
  // Bob can't open Alice's snapshot either.
  await call('Bob', 'GET', `/reports/snapshots/${snaps[0]._id}`, undefined, 404);
});

test('a private report can be scheduled to someone, who gets figures computed as themselves', async () => {
  const mine = await saveReport('Alice', MINE, { name: 'My clients' }); // private, and each person sees their own clients
  const made = await schedule('Alice', { savedReportId: mine.id, recipients: ids('Alice', 'Dan') });
  await due(made.id);
  await runReportJobs(new Date());
  const read = async (who) => {
    const row = (await call(who, 'GET', '/reports/snapshots')).find((s) => s.scheduleId === made.id);
    return call(who, 'GET', `/reports/snapshots/${row.id}`);
  };
  assert.equal((await read('Alice')).data.result.totals.value, 3);
  assert.equal((await read('Dan')).data.result.totals.value, 1);
  await call('Dan', 'GET', `/reports/saved/${mine.id}`, undefined, 404); // the report itself stays private
});

test('a snapshot is for its recipient only, and still checks their access when read', async () => {
  const report = await saveReport('Alice', MONEY, { visibility: 'tenant' });
  const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice', 'Carol') });
  await due(made.id);
  await runReportJobs(new Date());
  const snaps = await snapshotsOf(made.id);
  const carol = String(snaps.find((s) => String(s.recipientId) === accounts.Carol.id)._id);
  const alice = String(snaps.find((s) => String(s.recipientId) === accounts.Alice.id)._id);
  assert.equal((await call('Carol', 'GET', `/reports/snapshots/${carol}`)).data.kind, 'report');
  for (const who of ['Alice', 'Admin', 'Dan', 'Outsider']) await call(who, 'GET', `/reports/snapshots/${carol}`, undefined, 404);
  await call('Alice', 'GET', `/reports/snapshots/${alice}`);
  assert.ok(!(await call('Alice', 'GET', '/reports/snapshots')).some((s) => s.id === carol));
  await call(null, 'GET', `/reports/snapshots/${carol}`, undefined, 401);
  // Carol loses the right to see money after the snapshot was made: the figures go away on read.
  await User.updateOne({ _id: accounts.Carol.id }, { role: 'user' });
  const stale = await call('Carol', 'GET', `/reports/snapshots/${carol}`);
  assert.deepEqual([stale.unavailable, stale.reason, stale.data], [true, 'money', null]);
  await User.updateOne({ _id: accounts.Carol.id }, { role: 'manager' });
});

test('a dashboard schedule runs each widget as the recipient; a widget they cannot use is stored without a name or config', async () => {
  const board = await call('Alice', 'POST', '/reports/dashboards', {
    name: 'Board', visibility: 'tenant',
    widgets: [
      { id: 'rev', title: 'Revenue', x: 0, y: 0, w: 4, h: 3, config: MONEY },
      { id: 'cli', title: 'Clients', x: 4, y: 0, w: 4, h: 3, config: CLIENTS },
    ],
  }, 201);
  const made = await schedule('Alice', { dashboardId: board.id, recipients: ids('Alice', 'Bob') });
  await due(made.id);
  await runReportJobs(new Date());
  const snaps = await snapshotsOf(made.id);
  assert.equal(snaps.length, 2);
  const bob = snaps.find((s) => String(s.recipientId) === accounts.Bob.id).data.widgets;
  assert.deepEqual(bob.find((w) => w.id === 'rev'), { id: 'rev', x: 0, y: 0, w: 4, h: 3, unavailable: true, reason: 'money' });
  assert.ok(bob.find((w) => w.id === 'cli').result);
  const alice = snaps.find((s) => String(s.recipientId) === accounts.Alice.id).data.widgets;
  assert.ok(alice.every((w) => w.result && w.config));
  // Only money widgets: Bob has no accessible widget, so he counts as having no access.
  const moneyOnly = await call('Alice', 'POST', '/reports/dashboards', { name: 'Money only', visibility: 'tenant', widgets: [{ id: 'm', x: 0, y: 0, w: 4, h: 3, config: MONEY }] }, 201);
  const second = await schedule('Alice', { dashboardId: moneyOnly.id, recipients: ids('Bob') });
  await due(second.id);
  await runReportJobs(new Date());
  assert.equal((await snapshotsOf(second.id)).length, 0);
  assert.ok(titles(await notes('Alice', 'report_scheduled')).includes('Skipped for Bob: no access'));
});

test('one failing recipient does not stop the rest, and the schedule moves on with one notice to the owner', async () => {
  const report = await saveReport('Alice', CLIENTS);
  const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice', 'Carol', 'Dan') });
  await due(made.id);
  const create = ReportSnapshot.create;
  ReportSnapshot.create = function failFor(doc, ...rest) {
    if (String(doc.recipientId) === accounts.Carol.id) return Promise.reject(new Error('disk full'));
    return create.call(this, doc, ...rest);
  };
  const now = new Date();
  try {
    for (let i = 0; i < 4; i += 1) await runReportJobs(now); // three tries, then nothing is due
  } finally {
    ReportSnapshot.create = create;
  }
  const snaps = await snapshotsOf(made.id);
  assert.deepEqual(snaps.map((s) => String(s.recipientId)).sort(), ids('Alice', 'Dan').sort());
  const after = await ReportSchedule.findById(made.id).lean();
  assert.equal(after.claimedAt, null);
  assert.ok(after.nextRunAt > now);
  assert.equal(after.active, true);
  assert.ok(after.lastError);
  const failures = (await notes('Alice', 'report_scheduled')).filter((n) => n.title.startsWith('Couldn’t send'));
  assert.equal(failures.length, 1);
  assert.equal(failures[0].body.includes('disk full'), false);
});

test('a run that throws outright still releases the claim, advances, and tells the owner once', async () => {
  const report = await saveReport('Alice', CLIENTS);
  const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice') });
  await due(made.id);
  const find = SavedReport.findOne;
  SavedReport.findOne = () => { throw new Error('database went away'); };
  const now = new Date();
  try {
    for (let i = 0; i < 3; i += 1) await runReportJobs(now);
  } finally {
    SavedReport.findOne = find;
  }
  const after = await ReportSchedule.findById(made.id).lean();
  assert.equal(after.claimedAt, null);
  assert.ok(after.nextRunAt > now);
  const failed = async () => (await notes('Alice', 'report_scheduled')).filter((n) => n.title === 'A scheduled report couldn’t run').length;
  assert.equal(await failed(), 1);
  await runReportJobs(now);
  assert.equal(await failed(), 1);
});

test('the owner must still see the report: a deleted or hidden report pauses the schedule and tells the owner once', async () => {
  const gone = await saveReport('Alice', CLIENTS, { visibility: 'tenant' });
  const made = await schedule('Dan', { savedReportId: gone.id, recipients: ids('Dan') });
  await call('Alice', 'PATCH', `/reports/saved/${gone.id}`, { visibility: 'private' }); // hidden from Dan
  await due(made.id);
  const now = new Date();
  await runReportJobs(now);
  await runReportJobs(now);
  const paused = await ReportSchedule.findById(made.id).lean();
  assert.equal(paused.active, false);
  assert.equal(paused.pausedReason, 'report-unavailable');
  assert.equal((await snapshotsOf(made.id)).length, 0);
  assert.equal((await notes('Dan', 'report_scheduled')).filter((n) => n.title === 'A scheduled report was paused').length, 1);

  const deleted = await saveReport('Alice', CLIENTS);
  const second = await schedule('Alice', { savedReportId: deleted.id, recipients: ids('Alice') });
  await call('Alice', 'DELETE', `/reports/saved/${deleted.id}`);
  await due(second.id);
  await runReportJobs(new Date());
  assert.equal((await ReportSchedule.findById(second.id)).active, false);
});

test('an inactive owner pauses the schedule; resuming does not replay what was missed', async () => {
  const report = await saveReport('Carol', CLIENTS);
  const made = await schedule('Carol', { savedReportId: report.id, recipients: ids('Carol', 'Dan') });
  await User.updateOne({ _id: accounts.Carol.id }, { isActive: false });
  await due(made.id);
  await runReportJobs(new Date());
  await User.updateOne({ _id: accounts.Carol.id }, { isActive: true });
  const paused = await ReportSchedule.findById(made.id).lean();
  assert.equal(paused.active, false);
  assert.equal(paused.pausedReason, 'owner-inactive');
  assert.equal((await snapshotsOf(made.id)).length, 0);
  const resumed = await call('Carol', 'PATCH', `/reports/schedules/${made.id}`, { active: true });
  assert.ok(new Date(resumed.nextRunAt) > new Date());
  assert.equal(resumed.pausedReason, null);
});

test('run-now: one run however often it is clicked, and the schedule’s next time does not move', async () => {
  const report = await saveReport('Dan', CLIENTS);
  const made = await schedule('Dan', { savedReportId: report.id, recipients: ids('Dan', 'Alice') });
  const before = (await ReportSchedule.findById(made.id).lean()).nextRunAt;
  const statuses = (await Promise.all([raw('Dan', 'POST', `/reports/schedules/${made.id}/run-now`, {}), raw('Dan', 'POST', `/reports/schedules/${made.id}/run-now`, {})])).map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal((await snapshotsOf(made.id)).length, 2);
  await call('Dan', 'POST', `/reports/schedules/${made.id}/run-now`, {}, 409); // just ran
  const after = await ReportSchedule.findById(made.id).lean();
  assert.equal(+after.nextRunAt, +before);
  assert.equal(after.claimedAt, null);
  assert.ok(after.lastRunAt);
  assert.equal((await snapshotsOf(made.id)).length, 2);
  // A claim held by a running job also blocks it, until the claim goes stale.
  await ReportSchedule.updateOne({ _id: made.id }, { $set: { lastRunAt: null, claimedAt: new Date() } });
  await call('Dan', 'POST', `/reports/schedules/${made.id}/run-now`, {}, 409);
  await ReportSchedule.updateOne({ _id: made.id }, { $set: { claimedAt: new Date(Date.now() - 11 * 60_000) } });
  const out = await call('Dan', 'POST', `/reports/schedules/${made.id}/run-now`, {});
  assert.equal(out.failed, 0);
});

test('a workspace can have 20 schedules; the 21st is 422, and racing creates cannot pass the limit', async () => {
  const report = await saveReport('Outsider', CLIENTS);
  const body = { savedReportId: report.id, frequency: 'daily', recipients: ids('Outsider') };
  for (let i = 0; i < 17; i += 1) await call('Outsider', 'POST', '/reports/schedules', body, 201);
  const race = await Promise.all(Array.from({ length: 6 }, () => raw('Outsider', 'POST', '/reports/schedules', body)));
  assert.ok(race.every((r) => [201, 422].includes(r.status)));
  const total = await ReportSchedule.countDocuments({ tenantId: external._id });
  assert.ok(total <= 20, `${total} schedules`);
  while ((await ReportSchedule.countDocuments({ tenantId: external._id })) < 20) await call('Outsider', 'POST', '/reports/schedules', body, 201);
  const over = await raw('Outsider', 'POST', '/reports/schedules', body);
  assert.equal(over.status, 422);
  assert.equal(over.body.message, 'A workspace can have up to 20 schedules.');
  assert.equal(await ReportSchedule.countDocuments({ tenantId: external._id }), 20);
});

// ------------------------------------------------------------------ alerts

test('alerts: any role may make one for a dataset they can access; money needs one currency', async () => {
  await alertFor('Bob', { config: { ...MONEY } }, 403); // the engine's money gate
  await alertFor('Alice', { config: { ...MONEY, filters: {} } }, 422);
  await alertFor('Alice', { config: { ...MONEY, groupBy: ['status'] } }, 422);
  await alertFor('Alice', { config: { ...MINE, interval: 'day' } }, 422);
  await alertFor('Alice', { config: { dataset: 'clientHealth', measure: 'count' } }, 422);
  await alertFor('Alice', { config: { ...MINE, range: { from: '2027-01-01', to: '2027-01-31' } } }, 422);
  await alertFor('Alice', { condition: 'changeBy', threshold: 0 }, 422);
  await alertFor('Alice', { recipients: [accounts.Outsider.id] }, 422);
  await alertFor('Alice', { config: ADMINS }, 403);
  const own = await alertFor('Bob', { config: { dataset: 'clients', measure: 'count', range: { preset: 'last7' } }, recipients: ids('Bob') });
  assert.equal(own.mine, true);
  const money = await alertFor('Alice', { config: MONEY, recipients: ids('Alice', 'Alice') });
  assert.equal(money.recipients.length, 1);
  assert.ok(new Date(money.nextRunAt) <= new Date());
  for (const who of ['Dan', 'Outsider']) {
    await call(who, 'GET', `/reports/alerts/${money.id}`, undefined, 404);
    await call(who, 'PATCH', `/reports/alerts/${money.id}`, { active: false }, 404);
    await call(who, 'DELETE', `/reports/alerts/${money.id}`, undefined, 404);
    assert.ok(!(await call(who, 'GET', '/reports/alerts')).some((a) => a.id === money.id));
  }
  await call('Admin', 'GET', `/reports/alerts/${money.id}`);
  assert.equal((await call('Admin', 'PATCH', `/reports/alerts/${money.id}`, { active: false })).active, false);
  await call('Alice', 'DELETE', `/reports/alerts/${money.id}`);
  await call('Alice', 'GET', `/reports/alerts/${money.id}`, undefined, 404);
});

test('an alert notifies outside its cooldown, not inside it, and skips recipients who cannot use the dataset', async () => {
  const made = await alertFor('Admin', { name: 'Admin watch', config: ADMINS, condition: 'above', threshold: 1, checkEvery: 'hour', cooldownHours: 24, recipients: ids('Admin', 'Alice') });
  const t0 = new Date();
  await runReportJobs(t0);
  let row = await ReportAlert.findById(made.id).lean();
  const total = await Client.countDocuments({ tenantId: workspace._id, createdAt: { $gte: new Date(t0.getTime() - 5 * DAY) } });
  assert.equal(row.lastValue, total);
  assert.equal(+row.lastCheckedAt, +t0);
  assert.equal(+row.lastTriggeredAt, +t0);
  assert.equal(row.claimedAt, null);
  const first = await notes('Admin', 'report_alert');
  assert.equal(first.length, 1);
  assert.ok(first[0].body.includes(String(total)) && first[0].body.includes('threshold of 1'));
  assert.equal(first[0].link.startsWith('/'), true);
  assert.equal((await notes('Alice', 'report_alert')).filter((n) => n.title.includes('Admin watch')).length, 0); // Alice can't use the dataset and never sees the value
  // An hour later: due again, still in the cooldown.
  const t1 = new Date(t0.getTime() + HOUR);
  await runReportJobs(t1);
  row = await ReportAlert.findById(made.id).lean();
  assert.equal(+row.lastCheckedAt, +t1);
  assert.equal(+row.lastTriggeredAt, +t0);
  assert.equal((await notes('Admin', 'report_alert')).length, 1);
  // After the cooldown it tells them again.
  const t2 = new Date(t0.getTime() + 25 * HOUR);
  await runReportJobs(t2);
  assert.equal((await notes('Admin', 'report_alert')).length, 2);
  assert.equal(+(await ReportAlert.findById(made.id).lean()).lastTriggeredAt, +t2);
});

test('the link of a money alert opens its own currency only', async () => {
  const client = await Client.create({ tenantId: workspace._id, name: 'Alert Payer' });
  await ClientInvoice.create({
    tenantId: workspace._id, clientId: client._id, number: 'ALERT-1', issueDate: new Date(), dueDate: new Date(), status: 'paid', currency: 'EUR',
    items: [{ description: 'Work', quantity: 1, unitPrice: 900 }], payments: [{ amount: 900, paidAt: new Date(Date.now() - HOUR) }],
  });
  await alertFor('Alice', { name: 'Euro payments', config: { dataset: 'payments', measure: 'amount', filters: { currency: 'EUR' }, range: { preset: 'last7' } }, threshold: 1, recipients: ids('Alice') });
  await runReportJobs(new Date());
  const note = (await notes('Alice', 'report_alert')).find((n) => n.title.includes('Euro payments'));
  assert.match(note.link, /^\/clients\/invoices\?/);
  assert.match(note.link, /currency=EUR/);
});

test('a money alert shows its currency and never reaches a recipient without money access', async () => {
  await alertFor('Alice', { name: 'Revenue', config: MONEY, condition: 'above', threshold: 1, recipients: ids('Alice', 'Bob') });
  await runReportJobs(new Date());
  const mine = (await notes('Alice', 'report_alert')).find((n) => n.title.startsWith('“Revenue”'));
  assert.ok(mine.title.includes('USD 1') && mine.body.includes('USD'));
  assert.equal((await notes('Bob', 'report_alert')).filter((n) => n.title.includes('Revenue')).length, 0);
});

test('changeBy compares with the previous period in either direction, and a previous value of 0 never triggers or yields NaN', async () => {
  // Alice: 3 clients now, none the week before.
  const flat = await alertFor('Alice', { name: 'Zero base', config: MINE, condition: 'changeBy', threshold: 10, recipients: ids('Alice') });
  // Carol: 3 clients this week, 2 the week before: up 50%.
  await alertFor('Carol', { name: 'Going up', config: MINE, condition: 'changeBy', threshold: 20, recipients: ids('Carol') });
  const small = await alertFor('Carol', { name: 'Small move', config: MINE, condition: 'changeBy', threshold: 60, recipients: ids('Carol') });
  await runReportJobs(new Date());
  const zero = await ReportAlert.findById(flat.id).lean();
  assert.equal(zero.lastValue, 3);
  assert.equal(zero.lastTriggeredAt, null);
  assert.equal(zero.lastError, null);
  assert.equal((await notes('Alice', 'report_alert')).filter((n) => n.title.includes('Zero base')).length, 0);
  const carol = await notes('Carol', 'report_alert');
  assert.equal(carol.filter((n) => n.title.includes('Small move')).length, 0);
  const hit = carol.find((n) => n.title.includes('Going up'));
  assert.equal(hit.title, '“Going up” changed by 50%');
  assert.ok(hit.body.includes('Now 3, was 2') && hit.body.includes('20%'));
  assert.ok((await ReportAlert.findById(small.id)).lastCheckedAt);
  // A fall counts too: a week on, Dan's one client is out of "this week" and was in the week before.
  const down = await alertFor('Dan', { name: 'Going down', config: MINE, condition: 'changeBy', threshold: 50, recipients: ids('Dan') });
  await runReportJobs(new Date(Date.now() + 8 * DAY));
  const fell = (await notes('Dan', 'report_alert')).find((n) => n.title.includes('Going down'));
  assert.equal(fell.title, '“Going down” changed by 100%');
  assert.equal((await ReportAlert.findById(down.id).lean()).lastValue, 0);
});

test('a failing alert releases its claim, moves on, and tells the owner once', async () => {
  const made = await alertFor('Alice', { name: 'Broken', config: MINE, recipients: ids('Alice') });
  await ReportAlert.updateOne({ _id: made.id }, { $set: { 'config.measure': 'nope' } });
  const now = new Date();
  for (let i = 0; i < 4; i += 1) await runReportJobs(now);
  const row = await ReportAlert.findById(made.id).lean();
  assert.equal(row.claimedAt, null);
  assert.ok(row.nextRunAt > now);
  assert.ok(row.lastError);
  assert.equal((await notes('Alice', 'report_alert')).filter((n) => n.title === 'Couldn’t check “Broken”').length, 1);
});

test('an alert whose owner became inactive is switched off', async () => {
  const made = await alertFor('Dan', { name: 'Orphan', config: MINE, recipients: ids('Dan') });
  await User.updateOne({ _id: accounts.Dan.id }, { isActive: false });
  await runReportJobs(new Date());
  await User.updateOne({ _id: accounts.Dan.id }, { isActive: true });
  assert.equal((await ReportAlert.findById(made.id).lean()).active, false);
});

// ------------------------------------------------------------------ fix round 1

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 5000) {
  const stop = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < stop, 'timed out waiting');
    await sleep(20);
  }
}
// Makes the first snapshot write slow, so a test can act while a run is live.
function slowFirstSnapshot(ms) {
  const create = ReportSnapshot.create;
  const gate = { started: false, restore: () => { ReportSnapshot.create = create; } };
  ReportSnapshot.create = async function slowCreate(...args) {
    if (!gate.started) {
      gate.started = true;
      await sleep(ms);
    }
    return create.apply(this, args);
  };
  return gate;
}
function trackAggregates() {
  const original = Client.aggregate;
  const stats = { calls: 0, inFlight: 0, peak: 0 };
  Client.aggregate = function tracked(...args) {
    const aggregate = original.apply(this, args);
    const option = aggregate.option.bind(aggregate);
    aggregate.option = (o) => {
      const query = option(o);
      const then = query.then.bind(query);
      query.then = (ok, bad) => {
        stats.calls += 1;
        stats.inFlight += 1;
        stats.peak = Math.max(stats.peak, stats.inFlight);
        return then((v) => { stats.inFlight -= 1; return ok ? ok(v) : v; }, (e) => { stats.inFlight -= 1; if (bad) return bad(e); throw e; });
      };
      return query;
    };
    return aggregate;
  };
  return { stats, stop: () => { Client.aggregate = original; } };
}

test('an alert owner who lost access no longer sees the last figure, and the alert is switched off once', async () => {
  const made = await alertFor('Carol', { name: 'Carol money', config: MONEY, recipients: ids('Carol') });
  await runReportJobs(new Date());
  assert.equal(typeof (await ReportAlert.findById(made.id).lean()).lastValue, 'number');
  assert.equal(typeof (await call('Carol', 'GET', `/reports/alerts/${made.id}`)).lastValue, 'number');
  await User.updateOne({ _id: accounts.Carol.id }, { role: 'user' }); // her token still says manager
  try {
    const one = await call('Carol', 'GET', `/reports/alerts/${made.id}`);
    assert.deepEqual([one.lastValue, one.unavailable], [null, 'money']);
    const listed = (await call('Carol', 'GET', '/reports/alerts')).find((a) => a.id === made.id);
    assert.deepEqual([listed.lastValue, listed.unavailable], [null, 'money']);
    const later = new Date(Date.now() + 2 * DAY);
    await runReportJobs(later);
    await runReportJobs(new Date(later.getTime() + 2 * DAY));
    assert.equal((await ReportAlert.findById(made.id).lean()).active, false);
    const off = (await notes('Carol', 'report_alert')).filter((n) => n.title === 'Alert “Carol money” was switched off');
    assert.equal(off.length, 1);
  } finally {
    await User.updateOne({ _id: accounts.Carol.id }, { role: 'manager' });
  }
});

test('an edit made during a live run stands: the run does not overwrite it, and releases only its own claim', async () => {
  const report = await saveReport('Alice', CLIENTS);
  const other = await saveReport('Alice', CLIENTS, { name: 'Other report' });
  const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice') });
  await due(made.id);
  const gate = slowFirstSnapshot(500);
  let patched;
  try {
    const run = runReportJobs(new Date());
    await until(() => gate.started);
    patched = await call('Alice', 'PATCH', `/reports/schedules/${made.id}`, { hour: 17, savedReportId: other.id });
    await run;
  } finally {
    gate.restore();
  }
  const after = await ReportSchedule.findById(made.id).lean();
  assert.equal(+after.nextRunAt, +new Date(patched.nextRunAt)); // not the old time
  assert.equal(new Date(after.nextRunAt).getUTCHours(), 17);
  assert.equal(String(after.savedReportId), other.id);
  assert.equal(after.active, true);
  assert.equal(after.claimToken, null);
  assert.equal(after.claimedAt, null);

  // The same for an alert: an edit during its check is kept, and the old reading isn't written over it.
  const alert = await alertFor('Alice', { name: 'Slow one', config: { dataset: 'test-slow', measure: 'count', range: { preset: 'last7' } }, threshold: 1 });
  slow.ms = 500;
  try {
    const run = runReportJobs(new Date());
    await until(async () => (await ReportAlert.findById(alert.id).lean()).claimToken);
    await call('Alice', 'PATCH', `/reports/alerts/${alert.id}`, { threshold: 99 });
    await run;
  } finally {
    slow.ms = 0;
  }
  const row = await ReportAlert.findById(alert.id).lean();
  assert.equal(row.threshold, 99);
  assert.equal(row.lastCheckedAt, null);
  assert.equal(row.lastValue, null);
  assert.equal(row.claimToken, null);
});

for (const by of ['a tick', 'run-now']) {
  test(`a stale claim taken over during a live run (by ${by}) still gives one snapshot and one notice per recipient`, async () => {
    const report = await saveReport('Alice', CLIENTS, { name: `Takeover by ${by}` });
    const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice', 'Carol', 'Dan') });
    await due(made.id);
    const gate = slowFirstSnapshot(700);
    const now = new Date();
    try {
      const first = runReportJobs(now);
      await until(() => gate.started); // the first run is part-way through its first recipient
      await ReportSchedule.updateOne({ _id: made.id }, { $set: { claimedAt: new Date(Date.now() - 11 * 60_000) } }); // the first run looks dead
      if (by === 'a tick') await runReportJobs(now);
      else await call('Alice', 'POST', `/reports/schedules/${made.id}/run-now`, {});
      await first; // it notices it lost the claim and stops
    } finally {
      gate.restore();
    }
    const snaps = await snapshotsOf(made.id);
    assert.deepEqual(snaps.map((s) => String(s.recipientId)).sort(), ids('Alice', 'Carol', 'Dan').sort());
    for (const who of ['Alice', 'Carol', 'Dan']) {
      assert.equal((await notes(who, 'report_scheduled')).filter((n) => n.title === `“Takeover by ${by}” is ready`).length, 1, who);
    }
    const after = await ReportSchedule.findById(made.id).lean();
    assert.equal(after.claimedAt, null);
    assert.equal(after.claimToken, null);
    if (by === 'a tick') assert.ok(after.nextRunAt > now);
  });
}

test('an alert notice is keyed on the slot being checked, so a second runner cannot repeat it', async () => {
  const made = await alertFor('Alice', { name: 'Slot dedupe', config: MINE, threshold: 0, recipients: ids('Alice') });
  const slot = (await ReportAlert.findById(made.id).lean()).nextRunAt;
  const count = async () => (await notes('Alice', 'report_alert')).filter((n) => n.title.startsWith('“Slot dedupe”')).length;
  await runReportJobs(new Date());
  assert.equal(await count(), 1);
  await ReportAlert.updateOne({ _id: made.id }, { $set: { nextRunAt: slot, lastTriggeredAt: null } }); // as if a second runner took the same slot
  await runReportJobs(new Date(Date.now() + 5 * 60_000));
  assert.equal(await count(), 1);
});

test('nothing is saved that can never be measured; a goal that fails to measure is still saved, audited and returned', async () => {
  const count = () => ReportGoal.countDocuments({ tenantId: workspace._id });
  const before = await count();
  const bad = { dataset: 'clients', measure: 'count', filters: { owner: 'abc' } };
  await call('Alice', 'POST', '/reports/goals', { name: 'Bad filter', config: bad, target: 5, period: 'month' }, 422);
  await call('Alice', 'POST', '/reports/saved', { name: 'Bad filter', config: bad }, 422);
  await alertFor('Alice', { config: bad }, 422);
  assert.equal(await count(), before);
  boom.on = true;
  try {
    const made = await call('Alice', 'POST', '/reports/goals', { name: 'Boom', config: { dataset: 'test-boom', measure: 'count' }, target: 5, period: 'month', visibility: 'tenant' }, 201);
    assert.equal(made.goal.name, 'Boom');
    assert.equal(made.current, null);
    assert.equal(made.error, 'Couldn’t measure this goal.'); // not the internal message
    assert.equal(await count(), before + 1);
    await until(() => AuditLog.exists({ tenantId: workspace._id, action: 'goal.created', 'target.label': 'Boom' }));
    const again = await call('Alice', 'GET', `/reports/goals/${made.goal.id}`);
    assert.deepEqual([again.current, again.error], [null, 'Couldn’t measure this goal.']);
    const listed = (await call('Alice', 'GET', '/reports/goals')).find((g) => g.goal.id === made.goal.id);
    assert.equal(listed.current, null);
    assert.equal(JSON.stringify(listed).includes('kaboom'), false);
  } finally {
    boom.on = false;
    await ReportGoal.deleteMany({ name: 'Boom' });
  }
});

test('the goals list asks for the current figure only, a few at a time, with one aggregate per goal', async () => {
  const goal = (i) => ({ tenantId: workspace._id, ownerId: accounts.Alice.id, name: `Many ${i}`, config: { dataset: 'clients', measure: 'count', filters: {} }, target: 10, period: 'month', timeZone: 'UTC', visibility: 'tenant' });
  await ReportGoal.insertMany(Array.from({ length: 12 }, (_, i) => goal(i)));
  const tracker = trackAggregates();
  let list;
  try {
    list = await call('Alice', 'GET', '/reports/goals');
  } finally {
    tracker.stop();
  }
  assert.ok(list.length >= 12);
  assert.ok(list.every((g) => g.history === undefined && g.current));
  assert.equal(tracker.stats.calls, list.length); // no second totals query, no history
  assert.ok(tracker.stats.peak <= 4, `peak ${tracker.stats.peak}`);
  const one = list.find((g) => g.goal.name === 'Many 0');
  const tracked = trackAggregates();
  let full;
  try {
    full = await call('Alice', 'GET', `/reports/goals/${one.goal.id}`);
  } finally {
    tracked.stop();
  }
  assert.equal(full.history.length, 6);
  assert.equal(tracked.stats.calls, 6);
  assert.ok(tracked.stats.peak <= 4);
  await ReportGoal.deleteMany({ name: /^Many / });
});

test('a failing alert tells its owner when it starts failing, not at every check', async () => {
  const made = await alertFor('Alice', { name: 'Broken twice', config: MINE, recipients: ids('Alice') });
  await ReportAlert.updateOne({ _id: made.id }, { $set: { 'config.measure': 'nope' } });
  const first = new Date();
  for (let i = 0; i < 3; i += 1) await runReportJobs(first);
  await runReportJobs(new Date(first.getTime() + 2 * DAY));
  await runReportJobs(new Date(first.getTime() + 4 * DAY));
  const row = await ReportAlert.findById(made.id).lean();
  assert.equal(row.active, true);
  assert.ok(row.lastError);
  assert.equal((await notes('Alice', 'report_alert')).filter((n) => n.title === 'Couldn’t check “Broken twice”').length, 1);
});

test('deactivated and busy workspaces cannot keep a live one from running', async () => {
  const dead = await Tenant.create({ name: 'Dead', slug: 'dead-jobs-test', isActive: false });
  const busy = await Tenant.create({ name: 'Busy', slug: 'busy-jobs-test' });
  const id = () => new mongoose.Types.ObjectId();
  const long = (tenantId, i) => ({ tenantId, ownerId: id(), recipients: [id()], active: true, nextRunAt: new Date(Date.now() - 20 * DAY + i) });
  const range = (n) => Array.from({ length: n }, (_, i) => i);
  await ReportSchedule.insertMany([
    ...range(120).map((i) => ({ ...long(dead._id, i), savedReportId: id(), frequency: 'daily', hour: 8, timeZone: 'UTC' })),
    ...range(120).map((i) => ({ ...long(busy._id, i), savedReportId: id(), frequency: 'daily', hour: 8, timeZone: 'UTC' })),
  ]);
  await ReportAlert.insertMany(range(120).map((i) => ({ ...long(dead._id, i), name: 'Dead alert', config: { dataset: 'clients', measure: 'count' }, condition: 'above', threshold: 1 })));
  try {
    const report = await saveReport('Alice', CLIENTS, { name: 'Live tenant' });
    const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice') });
    await due(made.id, new Date(Date.now() - HOUR)); // newer than every stuck item
    await runReportJobs(new Date());
    assert.equal((await snapshotsOf(made.id)).length, 1);
    const handled = await ReportSchedule.countDocuments({ tenantId: busy._id, active: false });
    assert.ok(handled > 0 && handled <= 5, `${handled} of the busy workspace handled in one tick`);
    assert.equal(await ReportSchedule.countDocuments({ tenantId: dead._id, active: true, claimedAt: null }), 120); // untouched, so they resume if it is reactivated
    assert.equal(await ReportAlert.countDocuments({ tenantId: dead._id, active: true, lastCheckedAt: null }), 120);
  } finally {
    await Promise.all([ReportSchedule, ReportAlert].map((model) => model.deleteMany({ tenantId: { $in: [dead._id, busy._id] } })));
  }
});

test('a snapshot saved by a run that died before telling the recipient still gets its notice', async () => {
  const report = await saveReport('Alice', CLIENTS, { name: 'Pre-saved' });
  const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice') });
  const slot = new Date(Date.now() - DAY);
  await due(made.id, slot);
  const saved = await ReportSnapshot.create({ tenantId: workspace._id, scheduleId: made.id, recipientId: accounts.Alice.id, runKey: `s${+slot}`, title: 'Pre-saved', data: { kind: 'report', config: CLIENTS, result: { rows: [], totals: { value: 0 } } } });
  await runReportJobs(new Date());
  assert.equal((await snapshotsOf(made.id)).length, 1);
  const mail = (await notes('Alice', 'report_scheduled')).filter((n) => n.title === '“Pre-saved” is ready');
  assert.equal(mail.length, 1);
  assert.equal(mail[0].link, `/reports/snapshots/${saved._id}`);
});

test('one widget that fails is only that widget; a dashboard without a range stores none', async () => {
  boom.on = true;
  try {
    const board = await call('Alice', 'POST', '/reports/dashboards', {
      name: 'Half broken', visibility: 'tenant',
      widgets: [{ id: 'bad', x: 0, y: 0, w: 4, h: 3, config: { dataset: 'test-boom', measure: 'count', range: { preset: 'last90' } } }, { id: 'ok', x: 4, y: 0, w: 4, h: 3, config: CLIENTS }],
    }, 201);
    const made = await schedule('Alice', { dashboardId: board.id, recipients: ids('Alice') });
    await due(made.id);
    await runReportJobs(new Date());
    const [snap] = await snapshotsOf(made.id);
    assert.equal(snap.range, null);
    assert.deepEqual(snap.data.widgets.find((w) => w.id === 'bad'), { id: 'bad', x: 0, y: 0, w: 4, h: 3, unavailable: true, reason: 'error' });
    assert.ok(snap.data.widgets.find((w) => w.id === 'ok').result);

    // Every widget failing is a failed run for that recipient, not "no access".
    const alone = await call('Alice', 'POST', '/reports/dashboards', { name: 'All broken', widgets: [{ id: 'bad', x: 0, y: 0, w: 4, h: 3, config: { dataset: 'test-boom', measure: 'count', range: { preset: 'last90' } } }] }, 201);
    const second = await schedule('Alice', { dashboardId: alone.id, recipients: ids('Alice') });
    await due(second.id);
    for (let i = 0; i < 3; i += 1) await runReportJobs(new Date());
    assert.equal((await snapshotsOf(second.id)).length, 0);
    const row = await ReportSchedule.findById(second.id).lean();
    assert.ok(row.lastError);
    assert.equal(row.active, true);
    assert.ok((await notes('Alice', 'report_scheduled')).some((n) => n.title === 'Couldn’t send “All broken” to everyone'));
  } finally {
    boom.on = false;
  }
});

test('a stored snapshot whose dataset no longer exists is unavailable, not an error', async () => {
  const snap = await ReportSnapshot.create({ tenantId: workspace._id, recipientId: accounts.Dan.id, title: 'Old', data: { kind: 'report', name: 'Old', config: { dataset: 'vanished', measure: 'count' }, result: { rows: [], totals: { value: 7 } } } });
  const out = await call('Dan', 'GET', `/reports/snapshots/${snap._id}`);
  assert.deepEqual([out.unavailable, out.reason, out.data], [true, 'access', null]);
});

test('run-now that pauses the schedule says so', async () => {
  await ReportSchedule.deleteMany({ tenantId: workspace._id }); // earlier tests filled the workspace's 20
  const report = await saveReport('Alice', CLIENTS);
  const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice') });
  await call('Alice', 'DELETE', `/reports/saved/${report.id}`);
  const out = await call('Alice', 'POST', `/reports/schedules/${made.id}/run-now`, {});
  assert.equal(out.paused, true);
  assert.equal((await ReportSchedule.findById(made.id).lean()).active, false);
  await until(() => AuditLog.exists({ tenantId: workspace._id, action: 'schedule.run', summary: /paused the schedule/ }));
});

test('editing an alert’s query clears its old reading; a shorter interval brings the next check forward', async () => {
  const made = await alertFor('Alice', { name: 'Edited', config: MINE, threshold: 0, recipients: ids('Alice') });
  await runReportJobs(new Date());
  let row = await ReportAlert.findById(made.id).lean();
  assert.equal(typeof row.lastValue, 'number');
  assert.ok(row.lastTriggeredAt);
  assert.ok(new Date(row.nextRunAt) > new Date(Date.now() + 12 * HOUR)); // daily
  const shorter = await call('Alice', 'PATCH', `/reports/alerts/${made.id}`, { checkEvery: 'hour' });
  assert.ok(new Date(shorter.nextRunAt) <= new Date(Date.now() + HOUR + 5000));
  await ReportAlert.updateOne({ _id: made.id }, { $set: { lastError: 'old trouble' } });
  const edited = await call('Alice', 'PATCH', `/reports/alerts/${made.id}`, { config: { ...MINE, range: { preset: 'last30' } } });
  assert.deepEqual([edited.lastValue, edited.lastTriggeredAt, edited.lastError], [null, null, null]);
  row = await ReportAlert.findById(made.id).lean();
  assert.equal(row.rev, 2);
});

// ------------------------------------------------------------------ fix round 2: runs that were interrupted

const keysOf = async (scheduleId, who) => (await ReportSnapshot.find({ scheduleId, recipientId: accounts[who].id }).lean()).map((s) => s.runKey).sort();
const savedBy = (scheduleId, who, runKey) => ReportSnapshot.create({
  tenantId: workspace._id, scheduleId, recipientId: accounts[who].id, runKey, title: 'Earlier', data: { kind: 'report', config: CLIENTS, result: { rows: [], totals: { value: 0 } } },
});
async function deadRun(name, recipients, fields) {
  await ReportSchedule.deleteMany({ tenantId: workspace._id }); // earlier tests filled the workspace's 20
  const report = await saveReport('Alice', CLIENTS, { name });
  const made = await schedule('Alice', { savedReportId: report.id, recipients: ids(...recipients) });
  await ReportSchedule.updateOne({ _id: made.id }, { $set: { claimToken: 'dead', ...fields } });
  return made;
}
const readyNotices = async (who, name) => (await notes(who, 'report_scheduled')).filter((n) => n.title === `“${name}” is ready`).length;

test('a dead run-now does not make the next scheduled slot skip anyone', async () => {
  const slot = new Date(Date.now() - DAY);
  const made = await deadRun('Dead manual then slot', ['Alice', 'Carol', 'Dan'], { claimedAt: new Date(Date.now() - 11 * 60_000), runKey: 'm1000', nextRunAt: slot });
  await savedBy(made.id, 'Alice', 'm1000'); // the dead run got as far as Alice
  await runReportJobs(new Date());
  for (const who of ['Alice', 'Carol', 'Dan']) {
    assert.ok((await keysOf(made.id, who)).includes(`s${+slot}`), `${who} has the slot's snapshot`);
    assert.equal(await readyNotices(who, 'Dead manual then slot'), 1, who);
  }
  const after = await ReportSchedule.findById(made.id).lean();
  assert.equal(after.runKey, null); // finishing clears it
  assert.equal(after.claimToken, null);
});

test('run-now carries on a dead manual run only inside an hour; and always continues the current slot', async () => {
  const inside = await deadRun('Inside the hour', ['Alice', 'Carol', 'Dan'], { claimedAt: new Date(Date.now() - 20 * 60_000), runKey: 'm2000' });
  await savedBy(inside.id, 'Alice', 'm2000');
  const resumed = await call('Alice', 'POST', `/reports/schedules/${inside.id}/run-now`, {});
  assert.equal(resumed.sent, 2); // Alice already has this run's snapshot
  assert.deepEqual(await keysOf(inside.id, 'Alice'), ['m2000']);
  assert.equal((await keysOf(inside.id, 'Carol')).length, 1);

  const outside = await deadRun('Outside the hour', ['Alice', 'Carol', 'Dan'], { claimedAt: new Date(Date.now() - 2 * HOUR), runKey: 'm3000' });
  await savedBy(outside.id, 'Alice', 'm3000');
  const fresh = await call('Alice', 'POST', `/reports/schedules/${outside.id}/run-now`, {});
  assert.equal(fresh.sent, 3); // too old to be the same work: everyone gets this one
  assert.equal((await keysOf(outside.id, 'Alice')).length, 2);
  assert.equal(await readyNotices('Alice', 'Outside the hour'), 1);

  // A dead run of the current slot is the same work, however long ago it died.
  const slot = new Date(Date.now() + DAY);
  const same = await deadRun('Same slot', ['Alice', 'Carol'], { claimedAt: new Date(Date.now() - 3 * HOUR), runKey: `s${+slot}`, nextRunAt: slot });
  await savedBy(same.id, 'Alice', `s${+slot}`);
  const carried = await call('Alice', 'POST', `/reports/schedules/${same.id}/run-now`, {});
  assert.equal(carried.sent, 1);
});

test('a dead scheduled run followed by an edit to the timing sends the new slot to everyone', async () => {
  const old = new Date(Date.now() - DAY);
  const made = await deadRun('Dead then edited', ['Alice', 'Carol'], { claimedAt: new Date(Date.now() - 11 * 60_000), runKey: `s${+old}`, nextRunAt: old });
  await savedBy(made.id, 'Alice', `s${+old}`);
  const patched = await call('Alice', 'PATCH', `/reports/schedules/${made.id}`, { hour: 13 });
  const slot = new Date(Date.now() - HOUR);
  await due(made.id, slot);
  assert.notEqual(+slot, +old);
  assert.ok(new Date(patched.nextRunAt) > new Date());
  await runReportJobs(new Date());
  assert.deepEqual(await keysOf(made.id, 'Alice'), [`s${+old}`, `s${+slot}`].sort());
  assert.deepEqual(await keysOf(made.id, 'Carol'), [`s${+slot}`]);
});

test('a claim that died before anything else was written leaves no key behind to reuse', async () => {
  // The state an older build left after a crash right after the claim: stale claim, and the last finished run's key.
  const earlier = new Date(Date.now() - 7 * DAY);
  const slot = new Date(Date.now() - HOUR);
  const made = await deadRun('Crash after claim', ['Alice', 'Carol'], { claimedAt: new Date(Date.now() - 30 * 60_000), runKey: `s${+earlier}`, nextRunAt: slot });
  await savedBy(made.id, 'Alice', `s${+earlier}`);
  await savedBy(made.id, 'Carol', `s${+earlier}`);
  await runReportJobs(new Date());
  for (const who of ['Alice', 'Carol']) assert.deepEqual(await keysOf(made.id, who), [`s${+earlier}`, `s${+slot}`].sort(), who);
  // And while a run is live its key is already in place, written with the claim.
  const live = await deadRun('Key with the claim', ['Alice'], { claimedAt: null, claimToken: null, runKey: null });
  await due(live.id);
  const gate = slowFirstSnapshot(400);
  try {
    const run = runReportJobs(new Date());
    await until(() => gate.started);
    const row = await ReportSchedule.findById(live.id).lean();
    assert.equal(row.runKey, `s${+row.nextRunAt}`);
    await run;
  } finally {
    gate.restore();
  }
});

test('items from before `rev` existed still finish, and do not run again at every tick', async () => {
  const made = await deadRun('No rev', ['Alice'], { claimedAt: null, claimToken: null });
  await ReportSchedule.collection.updateOne({ _id: new mongoose.Types.ObjectId(made.id) }, { $unset: { rev: '' } });
  await due(made.id);
  const now = new Date();
  await runReportJobs(now);
  await runReportJobs(now);
  const row = await ReportSchedule.findById(made.id).lean();
  assert.ok(row.nextRunAt > now);
  assert.equal((await snapshotsOf(made.id)).length, 1);
  const alert = await alertFor('Alice', { name: 'No rev alert', config: MINE, threshold: 1000, recipients: ids('Alice') });
  await ReportAlert.collection.updateOne({ _id: new mongoose.Types.ObjectId(alert.id) }, { $unset: { rev: '' } });
  const later = new Date(Date.now() + 5000);
  await runReportJobs(later);
  const after = await ReportAlert.findById(alert.id).lean();
  assert.ok(after.nextRunAt > later);
  assert.equal(after.claimToken, null);
  assert.equal(+after.lastCheckedAt, +later);
});

test('turning a still-broken alert back on lets it tell its owner again', async () => {
  const made = await alertFor('Alice', { name: 'Still broken', config: MINE, recipients: ids('Alice') });
  await ReportAlert.updateOne({ _id: made.id }, { $set: { 'config.measure': 'nope' } });
  const told = async () => (await notes('Alice', 'report_alert')).filter((n) => n.title === 'Couldn’t check “Still broken”').length;
  for (let i = 0; i < 3; i += 1) await runReportJobs(new Date());
  assert.equal(await told(), 1);
  await call('Alice', 'PATCH', `/reports/alerts/${made.id}`, { active: false });
  const on = await call('Alice', 'PATCH', `/reports/alerts/${made.id}`, { active: true });
  assert.equal(on.lastError, null);
  for (let i = 0; i < 3; i += 1) await runReportJobs(new Date(Date.now() + 1000));
  assert.equal(await told(), 2);
});

test('the audit text for a pause by run-now names the cause', async () => {
  await ReportSchedule.deleteMany({ tenantId: workspace._id });
  const report = await saveReport('Carol', CLIENTS);
  const made = await schedule('Carol', { savedReportId: report.id, recipients: ids('Carol') });
  await User.updateOne({ _id: accounts.Carol.id }, { isActive: false });
  try {
    const out = await call('Carol', 'POST', `/reports/schedules/${made.id}/run-now`, {});
    assert.deepEqual([out.paused, out.pausedReason], [true, 'owner-inactive']);
  } finally {
    await User.updateOne({ _id: accounts.Carol.id }, { isActive: true });
  }
  await until(() => AuditLog.exists({ tenantId: workspace._id, action: 'schedule.run', summary: /because its owner is inactive/ }));
});

test('the due scans have their indexes', async () => {
  const named = async (model) => (await model.collection.indexes()).map((i) => i.name);
  assert.ok((await named(ReportSchedule)).includes('schedule_due'));
  assert.ok((await named(ReportAlert)).includes('alert_due'));
  assert.ok((await named(ReportSnapshot)).includes('snapshot_run_unique'));
});

test('a dashboard snapshot with no range of its own stores each widget\u2019s period, and one with a range stores none per widget', async () => {
  const free = await call('Alice', 'POST', '/reports/dashboards', { name: 'Periods', visibility: 'tenant', widgets: [{ id: 'w', x: 0, y: 0, w: 4, h: 3, config: { ...CLIENTS, range: { preset: 'last30' } } }] }, 201);
  const made = await schedule('Alice', { dashboardId: free.id, recipients: ids('Alice') });
  await due(made.id);
  await runReportJobs(new Date());
  const [snap] = await snapshotsOf(made.id);
  assert.ok(snap.data.widgets[0].range.label);
  assert.ok(snap.data.widgets[0].range.start && snap.data.widgets[0].range.end);
  const set = await call('Alice', 'POST', '/reports/dashboards', { name: 'Own range', visibility: 'tenant', range: { preset: 'last90' }, widgets: [{ id: 'w', x: 0, y: 0, w: 4, h: 3, config: CLIENTS }] }, 201);
  const second = await schedule('Alice', { dashboardId: set.id, recipients: ids('Alice') });
  await due(second.id);
  await runReportJobs(new Date());
  const [two] = await snapshotsOf(second.id);
  assert.equal(two.data.widgets[0].range, undefined);
});

// ------------------------------------------------------------------ final fix wave

test('one failure switches nothing off: the same run is tried again and nobody gets it twice', async () => {
  await Promise.all([ReportSchedule.deleteMany({}), ReportAlert.deleteMany({})]);
  const report = await saveReport('Alice', { dataset: 'test-boom', measure: 'count', range: { preset: 'last90' } });
  const made = await schedule('Alice', { savedReportId: report.id, recipients: ids('Alice', 'Dan') });
  const watch = await alertFor('Alice', { name: 'Hiccup', config: { ...MINE, dataset: 'test-boom' }, threshold: 0, recipients: ids('Alice') });
  await due(made.id);
  const before = await Promise.all([ReportSchedule.findById(made.id).lean(), ReportAlert.findById(watch.id).lean()]);
  boom.on = true;
  try {
    await runReportJobs(new Date());
  } finally {
    boom.on = false;
  }
  const [s1, a1] = await Promise.all([ReportSchedule.findById(made.id).lean(), ReportAlert.findById(watch.id).lean()]);
  assert.deepEqual([s1.active, s1.tries, +s1.nextRunAt, s1.claimedAt], [true, 1, +before[0].nextRunAt, null]);
  assert.deepEqual([a1.active, a1.tries, +a1.nextRunAt, a1.lastError], [true, 1, +before[1].nextRunAt, null]);
  assert.equal((await notes('Alice', 'report_alert')).filter((n) => n.title.includes('“Hiccup”') && n.title.startsWith('Couldn’t')).length, 0);
  const now = new Date();
  await runReportJobs(now);
  await runReportJobs(now);
  const [s2, a2] = await Promise.all([ReportSchedule.findById(made.id).lean(), ReportAlert.findById(watch.id).lean()]);
  assert.deepEqual([s2.active, s2.tries, s2.lastError, s2.nextRunAt > now], [true, 0, null, true]);
  assert.deepEqual([a2.active, a2.tries, a2.lastError, a2.nextRunAt > now], [true, 0, null, true]);
  assert.equal((await snapshotsOf(made.id)).length, 2, 'one each');
  assert.ok(a2.lastTriggeredAt, 'the check that was missed was made after all');
});

test('a dashboard snapshot keeps the settings its figures used, not the ones the dashboard replaced', async () => {
  const board = await call('Alice', 'POST', '/reports/dashboards', {
    name: 'Overridden', visibility: 'tenant', range: { preset: 'last90' }, filters: { owner: accounts.Alice.id },
    widgets: [{ id: 'w', x: 0, y: 0, w: 4, h: 3, config: { ...CLIENTS, range: { preset: 'last7' } } }],
  }, 201);
  const made = await schedule('Alice', { dashboardId: board.id, recipients: ids('Alice') });
  await due(made.id);
  await runReportJobs(new Date());
  const [snap] = await snapshotsOf(made.id);
  assert.deepEqual([snap.data.widgets[0].config.range, snap.data.widgets[0].config.filters], [{ preset: 'last90' }, { owner: accounts.Alice.id }]);
  assert.equal(snap.data.widgets[0].config.zone, undefined);
  assert.ok(snap.range.label);
});

test('the jobs bring the datasets themselves, and run on a timer and flag of their own', async () => {
  const { execFileSync } = await import('node:child_process');
  const code = "import('./services/reports/jobs.js').then(async () => { const { getEntry } = await import('./services/reports/catalog.js'); console.log(['clients', 'deals', 'projects', 'documents'].map((k) => Boolean(getEntry(k))).join()); process.exit(0); })";
  assert.match(execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: new URL('..', import.meta.url), encoding: 'utf8' }), /true,true,true,true/);
  let runs = 0;
  let release;
  const stop = startReportJobs({ every: 5, run: () => { runs += 1; return new Promise((resolve) => { release = resolve; }); } });
  await new Promise((resolve) => { setTimeout(resolve, 60); });
  assert.equal(runs, 1, 'a run that is still going is not doubled');
  release();
  await until(() => runs === 2);
  stop();
  release();
  const source = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(!/report/i.test(source.slice(source.indexOf('const tick'), source.indexOf('tick();'))), 'team and client reminders do not wait for reports');
});
