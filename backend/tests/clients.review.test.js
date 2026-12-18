import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_clients_review_test`;
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { default: Project } = await import('../models/Project.model.js');
const { default: DocItem } = await import('../models/DocItem.model.js');
const { default: CalendarEvent } = await import('../models/CalendarEvent.model.js');
const { default: Notification } = await import('../models/Notification.model.js');
const { default: AuditLog } = await import('../models/AuditLog.model.js');
const { clientModels, Client, ClientInvoice, ClientContact, ClientPref } = await import('../models/Client.model.js');
const { signAccessToken } = await import('../utils/jwt.js');

const accounts = {};
let workspace;
let server;
let base;

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([...clientModels, Tenant, User, Project, Notification, AuditLog].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-review-test' });
  const external = await Tenant.create({ name: 'Other', slug: 'other-review-test' });
  for (const [name, role, tenant] of [['Alice', 'manager', workspace], ['Bob', 'user', workspace], ['Mia', 'manager', workspace],
    ['Admin', 'admin', workspace], ['Outsider', 'admin', external]]) {
    const account = await User.create({ name, role, tenantId: tenant._id, email: `${name.toLowerCase()}@review.test`, passwordHash: 'unused' });
    accounts[name] = { id: String(account._id), token: signAccessToken({ userId: account._id, role, tenantId: tenant._id, name }) };
  }
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  await new Promise((resolve) => server ? server.close(resolve) : resolve());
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
const get = (actor, path, status = 200) => call(actor, 'GET', path, undefined, status);
const make = async (actor, body) => (await call(actor, 'POST', '/clients', body, 201)).client;

// ---- Final review fixes ----
const { sendClientReminders } = await import('../services/clients/jobs.js');
const { ClientActivity } = await import('../models/Client.model.js');

test('review: role user never sees an amount in the timeline, new or old; invoice entries are hidden from them', async () => {
  const client = await make('Alice', { name: 'Timeline Money Co' });
  const deal = (await call('Alice', 'POST', `/clients/${client._id}/deals`, { title: 'Big one', value: 50000, stage: 'negotiation' }, 201)).deal;
  await call('Alice', 'PATCH', `/clients/deals/${deal._id}`, { stage: 'won' });
  await ClientActivity.create({ tenantId: workspace._id, clientId: client._id, kind: 'system', body: 'Deal “Legacy” won (12,500 USD)', occurredAt: new Date() });
  await ClientActivity.create({ tenantId: workspace._id, clientId: client._id, kind: 'system', body: 'Invoice INV-2026-0099 paid in full', occurredAt: new Date() });
  const asBob = (await get('Bob', `/clients/${client._id}/activity`)).items;
  const text = asBob.map((e) => e.body).join('\n');
  assert.ok(text.includes('Big one'), 'the deal entry is still there');
  assert.ok(text.includes('Legacy'));
  assert.ok(!/50,000|12,500|USD/.test(text), `no amount: ${text}`);
  assert.ok(!text.includes('INV-2026-0099'));
  const asAlice = (await get('Alice', `/clients/${client._id}/activity`)).items.map((e) => e.body).join('\n');
  assert.ok(asAlice.includes('12,500 USD'), 'money-visible roles still see stored entries');
  assert.ok(!asAlice.includes('50,000'), 'new entries carry no amount');
});

test('review: health for role user ignores invoices and is rescaled to 0-100', async () => {
  const client = await make('Alice', { name: 'Health Scale Co', sentiment: 'happy' });
  const read = async () => (await get('Bob', `/clients/${client._id}`)).health;
  const before = await read();
  const sum = before.factors.reduce((n, f) => n + f.points, 0);
  assert.ok(!before.factors.some((f) => f.key === 'invoices'));
  assert.equal(before.score, Math.round((sum / 75) * 100));
  await ClientInvoice.create({
    tenantId: workspace._id, clientId: client._id, number: 'INV-2026-0150', issueDate: new Date('2025-01-01'), dueDate: new Date('2025-02-01'),
    items: [{ description: 'x', quantity: 1, unitPrice: 100 }], status: 'sent',
  });
  const after = await read();
  assert.equal(after.score, before.score);
  assert.equal(after.band, before.band);
  const managerView = (await get('Alice', `/clients/${client._id}`)).health;
  assert.ok(managerView.factors.some((f) => f.key === 'invoices'));
  const list = await get('Bob', '/clients');
  assert.equal(list.items.find((c) => c._id === client._id).health.score, before.score);
});

test('review: overdue invoice notices go to someone who sees money, never an owner with role user', async () => {
  const client = await make('Alice', { name: 'Owner User Co' });
  await call('Admin', 'PATCH', `/clients/${client._id}`, { ownerId: accounts.Bob.id });
  const owned = await Notification.findOne({ userId: accounts.Bob.id, type: 'client_owner', link: `/clients/${client._id}` }).lean();
  assert.ok(owned && !/invoice/i.test(owned.body), owned?.body);
  await ClientInvoice.create({
    tenantId: workspace._id, clientId: client._id, number: 'INV-2026-0151', issueDate: new Date('2026-01-01'), dueDate: new Date('2026-01-15'),
    items: [{ description: 'x', quantity: 1, unitPrice: 100 }], status: 'sent', createdBy: accounts.Alice.id,
  });
  await sendClientReminders({ now: new Date('2026-03-01T12:00:00Z') });
  assert.equal(await Notification.countDocuments({ userId: accounts.Bob.id, type: 'client_invoice_overdue' }), 0);
  assert.equal(await Notification.countDocuments({ userId: accounts.Alice.id, type: 'client_invoice_overdue', link: `/clients/${client._id}?tab=invoices` }), 1);
});

test('review: an invoice is overdue only after its due day ends (reminders too)', async () => {
  const client = await make('Alice', { name: 'Due Day Co' });
  await ClientInvoice.create({
    tenantId: workspace._id, clientId: client._id, number: 'INV-2026-0152', issueDate: new Date('2026-05-01'), dueDate: new Date('2026-06-15T00:00:00Z'),
    items: [{ description: 'x', quantity: 1, unitPrice: 100 }], status: 'sent', createdBy: accounts.Alice.id,
  });
  const link = `/clients/${client._id}?tab=invoices`;
  await sendClientReminders({ now: new Date('2026-06-15T18:00:00Z') });
  assert.equal(await Notification.countDocuments({ type: 'client_invoice_overdue', link }), 0, 'still the due day');
  await sendClientReminders({ now: new Date('2026-06-16T00:00:01Z') });
  assert.equal(await Notification.countDocuments({ type: 'client_invoice_overdue', link }), 1);
});

test('review: a client with issued invoices is never purged; drafts do not block', async () => {
  const kept = await make('Alice', { name: 'Keep Trash Co' });
  const inv = (await call('Alice', 'POST', `/clients/${kept._id}/invoices`, { items: [{ description: 'x', quantity: 1, unitPrice: 10 }] }, 201)).invoice;
  await call('Alice', 'POST', `/clients/invoices/${inv._id}/send`);
  await call('Alice', 'POST', `/clients/${kept._id}/trash`);
  const refused = await raw('Admin', 'DELETE', `/clients/${kept._id}`);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.message, 'This client has invoices, so it stays in the trash. Restore it instead.');
  assert.equal(await Client.countDocuments({ _id: kept._id }), 1);
  await Client.updateOne({ _id: kept._id }, { $set: { deletedAt: new Date('2020-01-01') } });
  const draftOnly = await make('Alice', { name: 'Draft Trash Co' });
  await call('Alice', 'POST', `/clients/${draftOnly._id}/invoices`, { items: [{ description: 'x', quantity: 1, unitPrice: 10 }] }, 201);
  await call('Alice', 'POST', `/clients/${draftOnly._id}/trash`);
  await Client.updateOne({ _id: draftOnly._id }, { $set: { deletedAt: new Date('2020-01-01') } });
  await sendClientReminders({ now: new Date() });
  assert.equal(await Client.countDocuments({ _id: kept._id }), 1, 'the purge job skips it');
  assert.equal(await ClientInvoice.countDocuments({ clientId: kept._id }), 1);
  assert.equal(await Client.countDocuments({ _id: draftOnly._id }), 0, 'draft-only clients are purged');
  await call('Admin', 'DELETE', `/clients/${draftOnly._id}`, undefined, 404);
});

test('review: status and owner changes write system timeline entries (single and bulk)', async () => {
  const client = await make('Alice', { name: 'Change Log Co' });
  await call('Alice', 'PATCH', `/clients/${client._id}`, { status: 'active', ownerId: accounts.Mia.id });
  const bodies = async () => (await get('Alice', `/clients/${client._id}/activity`)).items.filter((e) => e.kind === 'system').map((e) => e.body);
  let list = await bodies();
  assert.ok(list.includes('Status changed from Lead to Active'), list.join('|'));
  assert.ok(list.includes('Owner changed to Mia'), list.join('|'));
});

test('review: bulk status and owner changes also log', async () => {
  const client = await make('Alice', { name: 'Bulk Log Co' });
  await call('Admin', 'POST', '/clients/bulk', { ids: [client._id], status: 'churned', ownerId: accounts.Mia.id });
  const bodies = (await get('Alice', `/clients/${client._id}/activity`)).items.filter((e) => e.kind === 'system').map((e) => e.body);
  assert.ok(bodies.includes('Status changed from Lead to Churned'), bodies.join('|'));
  assert.ok(bodies.includes('Owner changed to Mia'), bodies.join('|'));
  await call('Admin', 'POST', '/clients/bulk', { ids: [client._id], status: 'churned' });
  const again = (await get('Alice', `/clients/${client._id}/activity`)).items.filter((e) => e.kind === 'system');
  assert.equal(again.length, bodies.length, 'no entry when nothing changed');
});

test('review: pipeline weighted total rounds per deal; a payment under one cent is refused', async () => {
  const client = await make('Alice', { name: 'Rounding Co' });
  for (const title of ['R1', 'R2', 'R3']) await call('Alice', 'POST', `/clients/${client._id}/deals`, { title, value: 0.01, stage: 'negotiation', probability: 50 }, 201);
  const column = (await get('Alice', '/clients/deals')).stages.find((s) => s.stage === 'negotiation');
  assert.equal(column.deals.filter((d) => d.clientName === 'Rounding Co').length, 3);
  const perDeal = column.deals.reduce((n, d) => n + Math.round(((d.value * d.probability) / 100 + Number.EPSILON) * 100) / 100, 0);
  assert.equal(column.weighted, Math.round((perDeal + Number.EPSILON) * 100) / 100);
  const inv = (await call('Alice', 'POST', `/clients/${client._id}/invoices`, { items: [{ description: 'x', quantity: 1, unitPrice: 100 }] }, 201)).invoice;
  await call('Alice', 'POST', `/clients/invoices/${inv._id}/send`);
  const tiny = await raw('Alice', 'POST', `/clients/invoices/${inv._id}/payments`, { amount: 0.004 });
  assert.equal(tiny.status, 422);
  assert.equal((await ClientInvoice.findById(inv._id).lean()).payments.length, 0);
});

test('review: un-archiving a primary contact demotes the current primary', async () => {
  const client = await make('Alice', { name: 'Primary Swap Co' });
  const base = `/clients/${client._id}/contacts`;
  const a = (await call('Alice', 'POST', base, { name: 'Ann' }, 201)).contact;
  await call('Alice', 'PATCH', `${base}/${a._id}`, { archived: true });
  const b = (await call('Alice', 'POST', base, { name: 'Ben' }, 201)).contact;
  assert.equal(b.isPrimary, true);
  await call('Alice', 'PATCH', `${base}/${a._id}`, { archived: false, isPrimary: true });
  const live = (await get('Alice', base)).items;
  assert.deepEqual(live.filter((c) => c.isPrimary).map((c) => c.name), ['Ann']);
});
