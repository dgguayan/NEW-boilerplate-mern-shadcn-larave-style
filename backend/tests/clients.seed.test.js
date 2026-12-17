import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_clients_seed_test`;
process.env.NODE_ENV = 'test';
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { default: Project } = await import('../models/Project.model.js');
const { default: DocItem } = await import('../models/DocItem.model.js');
const { default: CalendarEvent } = await import('../models/CalendarEvent.model.js');
const M = await import('../models/Client.model.js');
const { seedClients } = await import('../scripts/seed-clients.js');
const { listClients, findDuplicates } = await import('../services/clients/directory.js');
const { invoiceTotals } = await import('../services/clients/money.js');

let tenant;
let manager;
const NAMES = ['Northwind Traders', 'Globex Corp', 'Initech', 'Umbrella Health', 'Stark Logistics', 'Wayne Retail', 'Soylent Foods', 'Hooli Media', 'Vandelay Imports', 'Cyberdyne Labs'];

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([...M.clientModels, Tenant, User, Project].map((model) => model.createIndexes()));
  tenant = await Tenant.create({ name: 'Acme Corp', slug: 'acme' });
  const make = (name, email, role) => User.create({ name, email, role, tenantId: tenant._id, passwordHash: 'unused' });
  await make('Super Admin', 'superadmin@acme.com', 'superadmin');
  await make('Admin User', 'admin@acme.com', 'admin');
  manager = await make('Manager User', 'manager@acme.com', 'manager');
  await make('Maria Santos', 'manager2@acme.com', 'manager');
  const regular = await make('Regular User', 'user@acme.com', 'user');
  await make('Juan Dela Cruz', 'user2@acme.com', 'user');
  await Project.insertMany(NAMES.flatMap((client, i) => [0, 1].map((n) => ({
    tenantId: tenant._id, title: `${client} project ${n}`, client, createdBy: regular._id,
    dueDate: new Date(Date.now() + (n ? -20 : 40) * 86_400_000),
  }))));
  const other = await Tenant.create({ name: 'Other', slug: 'other' });
  await M.Client.create({ tenantId: other._id, name: 'Not ours' });
  await CalendarEvent.create({ tenantId: tenant._id, title: 'Sync', slug: 'sync', start: new Date(), end: new Date(Date.now() + 3600_000), timeZone: 'UTC', createdBy: regular._id });
  await DocItem.create({ tenantId: tenant._id, kind: 'file', name: 'Contract.pdf', ownerId: regular._id, visibility: 'view' });
});

after(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

const count = () => Promise.all(M.clientModels.map((model) => model.countDocuments({ tenantId: tenant._id })));
const asManager = () => ({ tenantId: tenant._id, userId: manager._id, role: 'manager', name: manager.name });

test('seeds every status, tier, source, sentiment, stage and kind', async () => {
  const result = await seedClients({ tenantId: tenant._id });
  assert.ok(result.clients >= 28);
  const live = await M.Client.find({ tenantId: tenant._id, deletedAt: null }).lean();
  for (const [field, values] of [['status', M.CLIENT_STATUSES], ['tier', M.CLIENT_TIERS], ['source', M.CLIENT_SOURCES], ['sentiment', M.SENTIMENTS]]) {
    assert.deepEqual([...new Set(live.map((c) => c[field]))].sort(), [...values].sort(), field);
  }
  assert.ok(new Set(live.map((c) => c.industry)).size >= 6);
  const deals = await M.ClientDeal.find({ tenantId: tenant._id }).lean();
  assert.deepEqual([...new Set(deals.map((d) => d.stage))].sort(), [...M.DEAL_STAGE_LIST].sort());
  assert.ok(deals.filter((d) => d.stage === 'lost').every((d) => d.lostReason));
  const kinds = await M.ClientActivity.distinct('kind', { tenantId: tenant._id });
  assert.deepEqual(kinds.sort(), [...M.ACTIVITY_KINDS].sort());
  assert.ok(await M.ClientActivity.exists({ tenantId: tenant._id, pinned: true }));
  assert.ok(await M.ClientActivity.exists({ tenantId: tenant._id, 'mentions.0': { $exists: true } }));
  const tasks = await M.ClientTask.find({ tenantId: tenant._id }).lean();
  assert.ok(tasks.some((t) => t.doneAt) && tasks.some((t) => !t.doneAt && t.dueAt < new Date()) && tasks.some((t) => !t.doneAt && t.dueAt > new Date()));
  for (const c of live) {
    const contacts = await M.ClientContact.find({ tenantId: tenant._id, clientId: c._id }).lean();
    assert.ok(contacts.length >= 2 && contacts.length <= 5, c.name);
    assert.equal(contacts.filter((x) => x.isPrimary).length, 1, c.name);
    const entries = await M.ClientActivity.countDocuments({ tenantId: tenant._id, clientId: c._id });
    assert.ok(entries >= 6 && entries <= 15, `${c.name}: ${entries}`);
  }
});

test('invoices cover every state, are consistent and use the shared counter', async () => {
  const invoices = await M.ClientInvoice.find({ tenantId: tenant._id }).lean();
  const states = new Set(invoices.map((i) => invoiceTotals(i).state));
  for (const state of ['draft', 'sent', 'partly_paid', 'paid', 'overdue', 'void']) assert.ok(states.has(state), state);
  for (const i of invoices) {
    const t = invoiceTotals(i);
    assert.match(i.number, /^INV-\d{4}-\d{4}$/);
    assert.ok(t.paid <= t.total, i.number);
    if (i.status === 'paid') assert.equal(t.balance, 0, i.number);
    if (i.status === 'void') assert.equal(i.payments.length, 0, i.number);
  }
  assert.equal(new Set(invoices.map((i) => i.number)).size, invoices.length);
  for (const year of new Set(invoices.map((i) => i.number.slice(4, 8)))) {
    const top = Math.max(...invoices.filter((i) => i.number.startsWith(`INV-${year}-`)).map((i) => Number(i.number.slice(9))));
    const counter = await M.ClientCounter.findOne({ tenantId: tenant._id, key: `invoice-${year}` }).lean();
    assert.equal(counter.seq, top, year);
  }
});

test('trash, near-duplicates, custom fields, prefs and saved view', async () => {
  const trashed = await M.Client.find({ tenantId: tenant._id, deletedAt: { $ne: null } }).lean();
  assert.equal(trashed.length, 1);
  const pair = await findDuplicates(tenant._id, { name: 'Pied Piper, Inc.' });
  assert.ok(pair.duplicates.length >= 1);
  const fields = await M.ClientField.find({ tenantId: tenant._id }).lean();
  assert.deepEqual([...new Set(fields.map((f) => f.type))].sort(), [...M.FIELD_TYPES].sort());
  const admin = await User.findOne({ tenantId: tenant._id, email: 'admin@acme.com' });
  const prefs = await M.ClientPref.find({ tenantId: tenant._id, userId: admin._id }).lean();
  assert.ok(prefs.some((p) => p.starred) && prefs.some((p) => p.pinned));
  assert.ok(await M.ClientView.exists({ tenantId: tenant._id, userId: admin._id }));
  const withCustom = await M.Client.countDocuments({ tenantId: tenant._id, custom: { $ne: {} } });
  assert.ok(withCustom >= 10);
});

test('what the directory shows: every health band, linked projects', async () => {
  const { items, counts } = await listClients({ user: asManager() });
  assert.ok(counts.total >= 28);
  assert.deepEqual([...new Set(items.map((c) => c.health.band))].sort(), ['at_risk', 'attention', 'healthy']);
  assert.ok(items.some((c) => c.outstanding > 0) && items.some((c) => c.lifetimeValue > 0));
  const linked = await Project.countDocuments({ tenantId: tenant._id, clientId: { $ne: null } });
  assert.ok(linked >= 10);
  for (const name of NAMES) {
    const c = items.find((x) => x.name === name);
    assert.ok(c, name);
    assert.equal(await Project.countDocuments({ tenantId: tenant._id, client: name, clientId: c._id }), 2);
  }
});

test('links existing documents and events, leaves other workspaces alone, and is safe to rerun', async () => {
  assert.ok(await CalendarEvent.exists({ tenantId: tenant._id, clientId: { $ne: null } }));
  assert.ok(await DocItem.exists({ tenantId: tenant._id, 'clientIds.0': { $exists: true } }));
  assert.equal(await M.Client.countDocuments({ name: 'Not ours' }), 1);
  const before = await count();
  const projectsBefore = await Project.countDocuments({ tenantId: tenant._id });
  await seedClients({ tenantId: tenant._id });
  assert.deepEqual(await count(), before);
  assert.equal(await Project.countDocuments({ tenantId: tenant._id }), projectsBefore);
  assert.equal(await M.Client.countDocuments({ name: 'Not ours' }), 1);
});
