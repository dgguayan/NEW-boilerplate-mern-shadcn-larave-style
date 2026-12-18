import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { DateTime } from 'luxon';

// The seed only ever runs against its own suffixed database, never the one MONGO_URI names.
const defaultUri = new URL(process.env.MONGO_URI);
const defaultName = defaultUri.pathname.slice(1) || 'app';
const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${defaultName}_reports_seed_test`;
assert.notEqual(uri.pathname.slice(1), defaultName, 'refusing to run against the default database');
process.env.NODE_ENV = 'test';
// Audit and document activity expire after a year; leave their expiry indexes out so the 18-month sample stays put.
mongoose.set('autoIndex', false);

const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { default: Project } = await import('../models/Project.model.js');
const { default: CalendarEvent } = await import('../models/CalendarEvent.model.js');
const { default: DocItem } = await import('../models/DocItem.model.js');
const { default: DocShareLink } = await import('../models/DocShareLink.model.js');
const { default: Conversation } = await import('../models/Conversation.model.js');
const { default: ConversationMember } = await import('../models/ConversationMember.model.js');
const { default: Message } = await import('../models/Message.model.js');
const { default: MessageReport } = await import('../models/MessageReport.model.js');
const { default: AuditLog } = await import('../models/AuditLog.model.js');
const { Team, TeamMember, TeamTask } = await import('../models/Team.model.js');
const C = await import('../models/Client.model.js');
const { seedClients } = await import('../scripts/seed-clients.js');
const { seedReports, ReportSeedRegistry } = await import('../scripts/seed-reports.js');
// The catalog is registered the way the controller loads it.
await import('../services/reports/datasets/clients.js');
await import('../services/reports/datasets/sales.js');
await import('../services/reports/datasets/work.js');
await import('../services/reports/datasets/content.js');
const { catalogFor } = await import('../services/reports/catalog.js');
const { runQuery } = await import('../services/reports/engine.js');
const { overview } = await import('../services/reports/overview.js');
const { default: DocActivity } = await import('../models/DocActivity.model.js');
const { default: Notification } = await import('../models/Notification.model.js');
const R = await import('../models/Report.model.js');
const library = await import('../services/reports/library.js');
const { listGoals, getGoal, createGoal } = await import('../services/reports/goals.js');
const { runReportJobs, getSnapshot } = await import('../services/reports/jobs.js');
const { openLink } = await import('../services/reports/share.js');

let tenant;
let other;
let admin;
const asAdmin = () => ({ tenantId: tenant._id, userId: admin._id, role: 'admin', name: admin.name });
const MODELS = [
  C.Client, C.ClientStatusChange, C.ClientDeal, C.ClientInvoice, C.ClientCounter, Project, Team, TeamMember, TeamTask,
  CalendarEvent, DocItem, DocActivity, DocShareLink, Conversation, ConversationMember, Message, MessageReport, AuditLog,
];
// The library (phase 2): its records and the notifications about them.
const LIBRARY = { SavedReport: R.SavedReport, ReportFavorite: R.ReportFavorite, ReportDashboard: R.ReportDashboard, ReportNote: R.ReportNote, ReportGoal: R.ReportGoal, ReportSchedule: R.ReportSchedule, ReportSnapshot: R.ReportSnapshot, ReportAlert: R.ReportAlert, ReportShareLink: R.ReportShareLink, Notification };
const counts = () => Promise.all([...MODELS, ...Object.values(LIBRARY)].map((model) => model.countDocuments({})));
const as = (user) => ({ tenantId: tenant._id, userId: user._id, role: user.role, name: user.name });
const person = (email) => User.findOne({ tenantId: tenant._id, email }).lean();
const HOUR = 3_600_000;
let firstResult;
const seededIds = async (name) => (await ReportSeedRegistry.find({ tenantId: tenant._id, model: name }).lean()).flatMap((r) => r.ids);

before(async () => {
  await mongoose.connect(uri.toString());
  assert.notEqual(mongoose.connection.name, defaultName, 'refusing to run against the default database');
  await mongoose.connection.db.dropDatabase();
  const indexed = [...R.reportModels, Notification, ...C.clientModels, Tenant, User, Project, Team, TeamMember, TeamTask, CalendarEvent, DocItem, Conversation, ConversationMember, Message, MessageReport, ReportSeedRegistry];
  await Promise.all(indexed.map((model) => model.createIndexes()));
  tenant = await Tenant.create({ name: 'Acme Corp', slug: 'acme' });
  const make = (name, email, role) => User.create({ name, email, role, tenantId: tenant._id, passwordHash: 'unused' });
  await make('Super Admin', 'superadmin@acme.com', 'superadmin');
  admin = await make('Admin User', 'admin@acme.com', 'admin');
  await make('Manager User', 'manager@acme.com', 'manager');
  await make('Maria Santos', 'manager2@acme.com', 'manager');
  await make('Regular User', 'user@acme.com', 'user');
  await make('Juan Dela Cruz', 'user2@acme.com', 'user');
  other = await Tenant.create({ name: 'Other', slug: 'other' });
  await C.Client.create({ tenantId: other._id, name: 'Not ours' });
  await seedClients({ tenantId: tenant._id });
});

after(async () => {
  if (mongoose.connection.readyState === 1 && mongoose.connection.name !== defaultName) await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('every catalog entry has data over the last 90 days and last year', async () => {
  const result = await seedReports({ tenantId: tenant._id });
  firstResult = result;
  assert.ok(!result.alreadySeeded);
  const catalog = catalogFor(asAdmin());
  assert.ok(catalog.length >= 21, `catalog has ${catalog.length} entries`);
  for (const entry of catalog) {
    for (const preset of ['last90', 'lastYear']) {
      const query = entry.kind === 'special'
        ? { dataset: entry.key, measure: 'value', range: { preset } }
        : { dataset: entry.key, measure: entry.measures[0].key, groupBy: entry.dimensions.length ? [entry.dimensions[0].key] : [], range: { preset } };
      const out = await runQuery(asAdmin(), query);
      const live = out.rows.some((row) => Number.isFinite(row.value) && row.value !== 0);
      assert.ok(live, `${entry.key} has no non-zero row over ${preset}`);
    }
  }
});

test('the overview shows every figure over the last 90 days', async () => {
  const { kpis } = await overview(asAdmin(), { range: 'last90', compare: 'previous' });
  assert.equal(kpis.length, 10);
  for (const kpi of kpis) assert.ok(kpi.value > 0, `${kpi.key} is ${kpi.value}`);
});

test('money: both currencies every month, invoices in every ageing bucket and every state', async () => {
  // The range cap is 400 days, so the 18 months are read in two halves.
  const month = (k) => DateTime.utc().minus({ months: k }).startOf('month');
  const halves = await Promise.all([[17, 9], [8, 0]].map(([a, b]) => runQuery(asAdmin(), {
    dataset: 'payments', measure: 'amount', interval: 'month', range: { from: month(a).toISODate(), to: (b ? month(b - 1).minus({ days: 1 }) : DateTime.utc()).toISODate() },
  })));
  const rows = halves.flatMap((h) => h.rows);
  assert.deepEqual([...new Set(halves.flatMap((h) => Object.keys(h.totals.byCurrency)))].sort(), ['EUR', 'USD']);
  for (const currency of ['USD', 'EUR']) {
    const months = new Set(rows.filter((r) => r.currency === currency && r.value > 0).map((r) => r.keys.date.value));
    assert.equal(months.size, 18, `${currency} payments in ${months.size} months`);
  }
  const ageing = await runQuery(asAdmin(), { dataset: 'invoiceAgeing', measure: 'value', filters: { currency: 'USD' } });
  assert.deepEqual(ageing.rows.map((r) => r.count > 0), [true, true, true, true, true]);
  const statuses = new Set((await C.ClientInvoice.find({ _id: { $in: await seededIds('ClientInvoice') } }).lean()).map((i) => i.status));
  assert.deepEqual([...statuses].sort(), ['draft', 'paid', 'sent', 'void']);
});

test('deals: 3–6 won and lost per quarter, varied reasons, some without an expected date', async () => {
  const deals = await C.ClientDeal.find({ _id: { $in: await seededIds('ClientDeal') } }).lean();
  const now = DateTime.utc();
  for (let q = 0; q < 6; q += 1) {
    const from = now.startOf('quarter').minus({ quarters: q });
    const to = from.plus({ quarters: 1 });
    const inQuarter = (stage) => deals.filter((d) => d.stage === stage && d.closedAt >= from.toJSDate() && d.closedAt < to.toJSDate()).length;
    for (const stage of ['won', 'lost']) {
      const n = inQuarter(stage);
      assert.ok(n >= 3 && n <= 6, `${stage} in ${from.toISODate()}: ${n}`);
    }
  }
  assert.ok(new Set(deals.filter((d) => d.stage === 'lost').map((d) => d.lostReason)).size >= 4);
  assert.ok(deals.some((d) => !d.expectedCloseAt));
  assert.ok(deals.some((d) => !['won', 'lost'].includes(d.stage)));
});

test('clients: created across 18 months with churn and reactivations in many months', async () => {
  const created = await C.Client.find({ _id: { $in: await seededIds('Client') } }).lean();
  assert.ok(new Set(created.map((c) => DateTime.fromJSDate(c.createdAt, { zone: 'utc' }).toFormat('yyyy-MM'))).size >= 12);
  const changes = await C.ClientStatusChange.find({ tenantId: tenant._id }).lean();
  const churned = changes.filter((c) => c.to === 'churned');
  const back = changes.filter((c) => c.to === 'active' && ['churned', 'inactive'].includes(c.from));
  assert.ok(churned.length >= 8 && back.length >= 5);
  assert.ok(new Set(churned.map((c) => DateTime.fromJSDate(c.at, { zone: 'utc' }).toFormat('yyyy-MM'))).size >= 5);
  assert.ok(changes.every((c) => c.at <= new Date()));
});

test('projects and teams: on time, late, over budget, overdue; three teams (one private) with weekly work', async () => {
  const projects = await Project.find({ _id: { $in: await seededIds('Project') } }).lean();
  const done = projects.filter((p) => p.completedAt);
  assert.ok(done.some((p) => p.completedAt <= p.dueDate));
  assert.ok(done.some((p) => p.completedAt > p.dueDate));
  assert.ok(projects.some((p) => p.spent > p.budget));
  assert.ok(projects.some((p) => !p.completedAt && p.dueDate < new Date()));
  assert.ok(projects.some((p) => p.clientId) && projects.some((p) => !p.clientId));
  const teams = await Team.find({ _id: { $in: await seededIds('Team') } }).lean();
  assert.equal(teams.length, 3);
  assert.equal(teams.filter((t) => t.visibility === 'private').length, 1);
  const tasks = await TeamTask.find({ _id: { $in: await seededIds('TeamTask') } }).lean();
  const weeks = new Set(tasks.filter((t) => t.status === 'completed').map((t) => DateTime.fromJSDate(t.completedAt, { zone: 'utc' }).startOf('week').toISODate()));
  assert.ok(weeks.size >= 70, `${weeks.size} weeks with completed tasks`);
  for (const team of teams) assert.ok(tasks.some((t) => String(t.teamId) === String(team._id) && t.status === 'completed'));
  assert.ok(tasks.some((t) => t.status === 'blocked'));
  assert.ok(tasks.some((t) => t.status !== 'completed' && t.dueAt < new Date()));
});

test('documents, messaging and audit cover every kind of row', async () => {
  const links = await DocShareLink.find({ _id: { $in: await seededIds('DocShareLink') } }).lean();
  assert.ok(links.some((l) => l.revokedAt));
  assert.ok(links.some((l) => !l.revokedAt && l.expiresAt > new Date()));
  assert.ok(links.some((l) => !l.revokedAt && l.expiresAt <= new Date()));
  const actions = await DocActivity.distinct('action', { _id: { $in: await seededIds('DocActivity') } });
  for (const a of ['created', 'viewed', 'downloaded']) assert.ok(actions.includes(a), a);
  const byType = await runQuery(asAdmin(), { dataset: 'messages', measure: 'count', groupBy: ['conversationType'], range: { preset: 'lastYear' } });
  assert.deepEqual(byType.rows.filter((r) => r.value > 0).map((r) => r.keys.conversationType.value).sort(), ['direct', 'group']);
  const reports = await MessageReport.find({ _id: { $in: await seededIds('MessageReport') } }).lean();
  assert.deepEqual([...new Set(reports.map((r) => r.status))].sort(), ['dismissed', 'open', 'removed']);
  assert.ok(new Set(reports.map((r) => r.reason)).size >= 3);
  const categories = await AuditLog.distinct('category', { _id: { $in: await seededIds('AuditLog') } });
  assert.ok(categories.length >= 8, categories.join());
  assert.ok(await AuditLog.exists({ _id: { $in: await seededIds('AuditLog') }, status: 'failure' }));
});

test('a second run adds nothing, and nothing leaks into another workspace', async () => {
  const before = await counts();
  const again = await seedReports({ tenantId: tenant._id });
  assert.equal(again.alreadySeeded, true);
  assert.deepEqual(await counts(), before);
  assert.equal(await C.Client.countDocuments({ tenantId: other._id }), 1);
  assert.equal(await Project.countDocuments({ tenantId: other._id }), 0);
});

test('reset removes only the sample records, and seeding again restores them', async () => {
  const seeded = await counts();
  const ids = await seededIds('Client');
  assert.ok(ids.length > 0);
  await seedReports({ tenantId: tenant._id, reset: true });
  assert.equal(await ReportSeedRegistry.countDocuments({ tenantId: tenant._id }), 0);
  assert.equal(await C.Client.countDocuments({ _id: { $in: ids } }), 0);
  assert.ok(await C.Client.countDocuments({ tenantId: tenant._id, tags: 'sample' }) >= 28, 'seed:clients data is untouched');
  assert.equal(await Team.countDocuments({ tenantId: tenant._id }), 0);
  assert.equal(await Message.countDocuments({ tenantId: tenant._id }), 0);
  assert.equal(await C.Client.countDocuments({ tenantId: other._id }), 1);
  assert.equal(await mongoose.connection.db.collection('documents.files').countDocuments({ 'metadata.seedTag': 'reports' }), 0);
  await seedReports({ tenantId: tenant._id });
  const restored = await counts();
  // Invoice numbers come from a counter that only moves forward; every count matches.
  assert.deepEqual(restored.slice(0, 4), seeded.slice(0, 4));
  assert.deepEqual(restored.slice(5), seeded.slice(5), 'phase 2 comes back the same too');
});

// ---------------------------------------------------------------- phase 2: the library

const seededDocs = async (name) => LIBRARY[name].find({ _id: { $in: await seededIds(name) } }).lean();
const live = (out) => out.rows.some((row) => Number.isFinite(row.value) && row.value !== 0) || out.totals?.value > 0;
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('phase 2: four saved reports (private, team, workspace, money), stars, notes and two dashboards', async () => {
  const [alice, plain, adminUser] = await Promise.all([person('manager@acme.com'), person('user@acme.com'), person('admin@acme.com')]);
  const saved = await seededDocs('SavedReport');
  assert.equal(saved.length, 4);
  assert.deepEqual(saved.map((r) => r.visibility).sort(), ['private', 'team', 'tenant', 'tenant']);
  const priv = saved.find((r) => r.visibility === 'private');
  assert.equal(String(priv.ownerId), String(alice._id));
  const team = saved.find((r) => r.visibility === 'team');
  assert.ok(await TeamMember.exists({ teamId: team.teamId, userId: team.ownerId }), 'the team report’s owner belongs to that team');
  const money = saved.find((r) => r.config.dataset === 'payments');
  assert.equal(money.visibility, 'tenant');
  const stars = await seededDocs('ReportFavorite');
  assert.ok(stars.length >= 4 && stars.some((s) => String(s.userId) === String(plain._id)));

  const boards = await seededDocs('ReportDashboard');
  assert.equal(boards.length, 2);
  for (const board of boards) {
    assert.ok(board.widgets.length >= 4 && board.widgets.length <= 6, `${board.name} has ${board.widgets.length} widgets`);
    for (const w of board.widgets) assert.ok(w.x + w.w <= 12, `${board.name}/${w.id} fits 12 columns`);
    board.widgets.forEach((a, i) => board.widgets.slice(i + 1).forEach((b) => assert.ok(!overlap(a, b), `${board.name}: ${a.id} overlaps ${b.id}`)));
  }
  const charts = new Set(boards.flatMap((b) => b.widgets.map((w) => w.chart)));
  assert.ok(charts.size >= 6, [...charts].join());
  const pref = await R.ReportPref.findOne({ tenantId: tenant._id, userId: adminUser._id }).lean();
  assert.equal(String(pref.defaultDashboardId), String(boards.find((b) => b.name === 'Business overview')._id));

  const notes = await seededDocs('ReportNote');
  assert.equal(notes.length, 3);
  const start = DateTime.utc().startOf('day').minus({ days: 89 }).toJSDate();
  for (const note of notes) {
    assert.equal(String(note.savedReportId), String(money._id));
    assert.ok(note.date >= start && note.date < new Date(), 'inside the revenue report’s last-90-days range');
    const day = DateTime.fromJSDate(note.date, { zone: 'utc' });
    const hit = await C.ClientInvoice.exists({ tenantId: tenant._id, status: { $ne: 'void' }, 'payments.paidAt': { $gte: day.toJSDate(), $lt: day.plus({ days: 1 }).toJSDate() } });
    assert.ok(hit, `${day.toISODate()} has a payment`);
  }
});

test('phase 2: every saved report and widget returns data for the person who owns or opens it', async () => {
  const [alice, adminUser] = await Promise.all([person('manager@acme.com'), person('admin@acme.com')]);
  for (const report of await seededDocs('SavedReport')) {
    const out = await library.runSaved(as(report.ownerId.equals(alice._id) ? alice : adminUser), report._id);
    assert.ok(!out.unavailable && live(out), `${report.name} has data`);
  }
  for (const board of await seededDocs('ReportDashboard')) {
    const viewer = as(board.ownerId.equals(alice._id) ? alice : adminUser);
    for (const w of (await library.getDashboard(viewer, board._id)).widgets) {
      assert.ok(!w.unavailable, `${board.name}/${w.id} is available to its owner`);
      const out = w.savedReportId ? await library.runSaved(viewer, w.savedReportId) : await runQuery(viewer, { ...w.config, zone: 'UTC' });
      assert.ok(live(out), `${board.name}/${w.id} has data on first load`);
    }
  }
});

test('phase 2: the plain user gets “unavailable” on the money report, and no money goal', async () => {
  const [plain, adminUser] = await Promise.all([person('user@acme.com'), person('admin@acme.com')]);
  const money = (await seededDocs('SavedReport')).find((r) => r.config.dataset === 'payments');
  assert.deepEqual(await library.runSaved(as(plain), money._id), { unavailable: true, reason: 'money' });
  const board = (await seededDocs('ReportDashboard')).find((b) => b.name === 'Business overview');
  const view = await library.getDashboard(as(plain), board._id);
  assert.ok(view.widgets.some((w) => w.unavailable && w.reason === 'money'));
  for (const w of view.widgets.filter((x) => x.unavailable)) assert.deepEqual(Object.keys(w).sort(), ['h', 'id', 'reason', 'unavailable', 'w', 'x', 'y'], 'a widget the plain user can’t use carries no config');
  const goals = await listGoals(as(plain));
  assert.ok(goals.length < 3);
  for (const g of goals) assert.ok(!['payments', 'deals', 'invoices'].includes(g.goal.config.dataset));
  const mine = await listGoals(as(adminUser));
  assert.ok(mine.some((g) => g.goal.config.dataset === 'payments'));
});

test('phase 2: goals show one of each status today', async () => {
  const alice = await person('manager@acme.com');
  const items = await listGoals(as(alice));
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((i) => i.current.status).sort(), ['behind', 'onTrack', 'reached']);
  for (const i of items) assert.ok(i.goal.target > 0);
});

test('phase 2: schedules have a future next run, one past snapshot per recipient and its notification', async () => {
  const now = new Date();
  const schedules = await seededDocs('ReportSchedule');
  assert.deepEqual(schedules.map((s) => s.frequency).sort(), ['monthly', 'weekly']);
  const plain = await person('user@acme.com');
  for (const s of schedules) {
    assert.ok(s.active && s.nextRunAt > now, 'next run is in the future');
    assert.ok(s.lastRunAt < now);
    const snapshots = await R.ReportSnapshot.find({ scheduleId: s._id }).lean();
    assert.equal(snapshots.length, s.recipients.length);
    for (const snap of snapshots) {
      assert.ok(snap.createdAt < now);
      const notices = await Notification.find({ tenantId: tenant._id, type: 'report_scheduled', userId: snap.recipientId, link: `/reports/snapshots/${snap._id}` }).lean();
      assert.equal(notices.length, 1);
      const opened = await getSnapshot({ tenantId: tenant._id, userId: snap.recipientId }, snap._id);
      assert.ok(!opened.unavailable && opened.data);
    }
  }
  // The plain user is a recipient only of the report with no money in it.
  const mine = await R.ReportSnapshot.find({ recipientId: plain._id }).lean();
  assert.equal(mine.length, 1);
  assert.equal(mine[0].data.kind, 'dashboard');
});

test('phase 2: alerts are named as asked, the triggered one is inside its cooldown, and none is due', async () => {
  const now = new Date();
  const alerts = await seededDocs('ReportAlert');
  assert.equal(alerts.length, 3);
  const names = alerts.map((a) => a.name);
  assert.ok(names.includes('Invoices due in the last 90 days above 10,000 USD'));
  const hot = alerts.find((a) => a.name === 'Invoices due in the last 90 days above 10,000 USD');
  const since = now - hot.lastTriggeredAt;
  assert.ok(since > 23 * HOUR && since < 25 * HOUR, 'triggered yesterday');
  assert.ok(since < hot.cooldownHours * HOUR, 'still inside its cooldown');
  assert.ok(hot.lastValue > 10000, `its figure is ${hot.lastValue}`);
  assert.equal(alerts.filter((a) => a.lastTriggeredAt).length, 1);
  for (const a of alerts) assert.ok(a.nextRunAt > now && a.active, `${a.name} is not due yet`);
  assert.equal(await Notification.countDocuments({ tenantId: tenant._id, type: 'report_alert' }), 2);
});

test('phase 2: the open share link opens, the expired one is closed, and nothing prints a token', async () => {
  const links = await R.ReportShareLink.find({ _id: { $in: await seededIds('ReportShareLink') } }).select('+token +checks').lean();
  assert.equal(links.length, 2);
  const [active] = links.filter((l) => l.expiresAt > new Date());
  const [expired] = links.filter((l) => l.expiresAt <= new Date());
  assert.ok(active && expired);
  assert.ok(active.checks.length && expired.checks.length, 'both carry their checks');
  const open = await openLink(active.token);
  assert.equal(open.payload.data.kind, 'dashboard');
  assert.ok(open.payload.data.widgets.length >= 4);
  assert.equal(await openLink(expired.token), null);
  assert.ok(!JSON.stringify(firstResult).includes(active.token) && !JSON.stringify(firstResult).includes(expired.token));
});

test('phase 2: the first job run after seeding sends nothing', async () => {
  const before = { notices: await Notification.countDocuments({}), snaps: await R.ReportSnapshot.countDocuments({}), alerts: await R.ReportAlert.find({}).lean(), schedules: await R.ReportSchedule.find({}).lean() };
  assert.deepEqual(await runReportJobs(), { schedules: 0, alerts: 0 });
  assert.deepEqual(await runReportJobs(new Date(Date.now() + HOUR)), { schedules: 0, alerts: 0 });
  assert.equal(await Notification.countDocuments({}), before.notices);
  assert.equal(await R.ReportSnapshot.countDocuments({}), before.snaps);
  assert.deepEqual(await R.ReportAlert.find({}).lean(), before.alerts);
  assert.deepEqual(await R.ReportSchedule.find({}).lean(), before.schedules);
});

test('phase 2: goal statuses hold on the first day of a year, the last day of a year and mid-month', async () => {
  const year = DateTime.utc().year;
  const days = {
    'the first of January': DateTime.utc(year + 1, 1, 1, 0, 30),
    'the last day of December': DateTime.max(DateTime.utc(year, 12, 31, 23, 30), DateTime.utc()),
    'mid-month': DateTime.utc(year + 1, 6, 15, 12),
  };
  const alice = await person('manager@acme.com');
  for (const [label, day] of Object.entries(days)) {
    const now = day.toJSDate();
    await seedReports({ tenantId: tenant._id, reset: true });
    await seedReports({ tenantId: tenant._id, now });
    const items = await listGoals(as(alice), { now });
    assert.deepEqual(items.map((i) => i.current?.status).sort(), ['behind', 'onTrack', 'reached'], label);
    for (const i of items) {
      assert.ok(i.goal.target > 0, label);
      assert.equal((await getGoal(as(alice), i.goal.id, { now })).current.status, i.current.status);
    }
    // Everything is still scheduled for later, so the first tick sends nothing.
    for (const a of await seededDocs('ReportAlert')) assert.ok(a.nextRunAt > now, label);
    for (const s of await seededDocs('ReportSchedule')) assert.ok(s.nextRunAt > now, label);
    const notices = await Notification.countDocuments({});
    assert.deepEqual(await runReportJobs(now), { schedules: 0, alerts: 0 }, label);
    assert.equal(await Notification.countDocuments({}), notices, label);
  }
  await seedReports({ tenantId: tenant._id, reset: true });
  await seedReports({ tenantId: tenant._id });
});

test('phase 2: a workspace seeded with phase 1 only gets the library on the next run, and a run after that adds nothing', async () => {
  const names = Object.keys(LIBRARY);
  for (const name of names) {
    await LIBRARY[name].deleteMany({ _id: { $in: await seededIds(name) } });
    await ReportSeedRegistry.deleteMany({ tenantId: tenant._id, model: name });
  }
  await ReportSeedRegistry.deleteMany({ tenantId: tenant._id, model: 'phase2' });
  assert.equal(await R.SavedReport.countDocuments({}), 0);
  const phase1 = (await counts()).slice(0, MODELS.length);
  const result = await seedReports({ tenantId: tenant._id });
  assert.equal(result.addedToExisting, true);
  assert.equal(result.savedReports, 4);
  assert.equal(result.goals, 3);
  assert.deepEqual((await counts()).slice(0, MODELS.length), phase1, 'phase 1 records are not touched or doubled');
  const full = await counts();
  assert.equal((await seedReports({ tenantId: tenant._id })).alreadySeeded, true);
  assert.deepEqual(await counts(), full);
});

test('phase 2: a run that stopped part-way through the library starts it again cleanly', async () => {
  // Phase 2 got as far as its saved reports and no further: no `phase2` marker.
  for (const name of ['ReportDashboard', 'ReportGoal', 'ReportSchedule', 'ReportSnapshot', 'ReportAlert', 'ReportShareLink', 'ReportNote', 'Notification', 'phase2']) {
    if (LIBRARY[name]) await LIBRARY[name].deleteMany({ _id: { $in: await seededIds(name) } });
    await ReportSeedRegistry.deleteMany({ tenantId: tenant._id, model: name });
  }
  const full = await seedReports({ tenantId: tenant._id });
  assert.equal(full.addedToExisting, true);
  assert.equal(await R.SavedReport.countDocuments({}), 4, 'no second set of saved reports');
  assert.equal(await R.ReportDashboard.countDocuments({}), 2);
});

test('phase 2: --reset removes the seeded library, even edited or starred, and keeps what a person made', async () => {
  const [alice, adminUser] = await Promise.all([person('manager@acme.com'), person('admin@acme.com')]);
  const admin = as(adminUser);
  const mine = await library.createSaved(admin, { name: 'My own report', config: { dataset: 'projects', measure: 'count', groupBy: ['status'], range: { preset: 'last90' }, filters: {} }, chart: 'bar', visibility: 'tenant' });
  const board = await library.createDashboard(admin, { name: 'My own dashboard', visibility: 'private', widgets: [{ id: 'a', chart: 'kpi', x: 0, y: 0, w: 4, h: 2, config: { dataset: 'projects', measure: 'count', range: { preset: 'last90' }, filters: {} } }], range: null, filters: {} });
  await library.setFavorite(admin, mine.id, true);
  const goal = await createGoal(as(alice), { name: 'My own goal', target: 5, period: 'year', visibility: 'private', config: { dataset: 'clients', measure: 'count', dateField: 'createdAt', filters: {} } });
  const seeded = await seededDocs('SavedReport');
  const revenue = seeded.find((r) => r.config.dataset === 'payments');
  await library.updateSaved(admin, revenue._id, { name: 'Renamed by a person' });
  await library.createNote(as(alice), revenue._id, { date: new Date(), text: 'A person’s note' });
  await library.setDefaultDashboard(admin, board.id); // their own choice replaces the seeded default
  const seededIdsBefore = new Set((await seededIds('SavedReport')).map(String));

  await seedReports({ tenantId: tenant._id, reset: true });
  assert.equal(await R.SavedReport.countDocuments({ _id: { $in: [...seededIdsBefore] } }), 0);
  assert.equal(await R.ReportFavorite.countDocuments({ savedReportId: { $in: [...seededIdsBefore] } }), 0);
  assert.equal(await R.ReportNote.countDocuments({ savedReportId: { $in: [...seededIdsBefore] } }), 0, 'notes on seeded reports go with them');
  assert.equal(await R.ReportDashboard.countDocuments({}), 1);
  assert.equal(await R.ReportGoal.countDocuments({}), 1);
  assert.equal((await library.getSaved(admin, mine.id)).name, 'My own report');
  assert.equal((await library.getDashboard(admin, board.id)).name, 'My own dashboard');
  assert.equal(await R.ReportFavorite.countDocuments({ savedReportId: mine.id }), 1, 'their star on their own report stays');
  assert.equal(String((await R.ReportPref.findOne({ userId: adminUser._id }).lean()).defaultDashboardId), board.id, 'their own default stays');
  assert.equal((await getGoal(as(alice), goal.goal.id)).goal.name, 'My own goal');
  assert.equal(await R.ReportSchedule.countDocuments({}), 0);
  assert.equal(await R.ReportAlert.countDocuments({}), 0);
  assert.equal(await R.ReportShareLink.countDocuments({}), 0);
  assert.equal(await R.ReportSnapshot.countDocuments({}), 0);
  assert.equal(await Notification.countDocuments({}), 0);

  // Seeding again brings it all back beside what they made, and the default stays theirs.
  await seedReports({ tenantId: tenant._id });
  assert.equal(await R.SavedReport.countDocuments({}), 5);
  assert.equal(String((await R.ReportPref.findOne({ userId: adminUser._id }).lean()).defaultDashboardId), board.id);
});
