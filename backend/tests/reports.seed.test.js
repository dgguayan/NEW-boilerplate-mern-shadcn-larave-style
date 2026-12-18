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

let tenant;
let other;
let admin;
const asAdmin = () => ({ tenantId: tenant._id, userId: admin._id, role: 'admin', name: admin.name });
const MODELS = [
  C.Client, C.ClientStatusChange, C.ClientDeal, C.ClientInvoice, C.ClientCounter, Project, Team, TeamMember, TeamTask,
  CalendarEvent, DocItem, DocActivity, DocShareLink, Conversation, ConversationMember, Message, MessageReport, AuditLog,
];
const counts = () => Promise.all(MODELS.map((model) => model.countDocuments({})));
const seededIds = async (name) => (await ReportSeedRegistry.find({ tenantId: tenant._id, model: name }).lean()).flatMap((r) => r.ids);

before(async () => {
  await mongoose.connect(uri.toString());
  assert.notEqual(mongoose.connection.name, defaultName, 'refusing to run against the default database');
  await mongoose.connection.db.dropDatabase();
  const indexed = [...C.clientModels, Tenant, User, Project, Team, TeamMember, TeamTask, CalendarEvent, DocItem, Conversation, ConversationMember, Message, MessageReport, ReportSeedRegistry];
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
  assert.deepEqual(restored.slice(5), seeded.slice(5));
});
