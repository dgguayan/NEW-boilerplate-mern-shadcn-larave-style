import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_clients_links_test`;
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { default: Project } = await import('../models/Project.model.js');
const { default: DocItem } = await import('../models/DocItem.model.js');
const { default: CalendarEvent } = await import('../models/CalendarEvent.model.js');
const { default: Notification } = await import('../models/Notification.model.js');
const { default: AuditLog } = await import('../models/AuditLog.model.js');
const { clientModels, Client, ClientInvoice, ClientTask } = await import('../models/Client.model.js');
const { signAccessToken } = await import('../utils/jwt.js');

const accounts = {};
let workspace;
let server;
let base;

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([...clientModels, Tenant, User, Project, Notification, AuditLog].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-links-test' });
  const external = await Tenant.create({ name: 'Other', slug: 'other-links-test' });
  for (const [name, role, tenant] of [['Alice', 'manager', workspace], ['Bob', 'user', workspace], ['Mia', 'manager', workspace],
    ['Admin', 'admin', workspace], ['Outsider', 'admin', external]]) {
    const account = await User.create({ name, role, tenantId: tenant._id, email: `${name.toLowerCase()}@links.test`, passwordHash: 'unused' });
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


const { sendClientReminders } = await import('../services/clients/jobs.js');

test('projects: clientId sets the client name, rename propagates, foreign or trashed clients are refused, invoices check the project', async () => {
  const c = await make('Admin', { name: 'Link Co' });
  const other = await make('Admin', { name: 'Other Link Co' });
  const foreign = await make('Outsider', { name: 'Foreign Link Co' });
  const created = (await call('Alice', 'POST', '/projects', { title: 'Site', client: 'typed text', clientId: c._id }, 201)).project;
  assert.equal(created.client, 'Link Co');
  assert.equal(String(created.clientId), c._id);
  const free = (await call('Alice', 'POST', '/projects', { title: 'Free text', client: 'Someone' }, 201)).project;
  assert.equal(free.client, 'Someone');
  assert.equal(free.clientId, null);
  await call('Alice', 'POST', '/projects', { title: 'Bad', clientId: foreign._id }, 422);
  await call('Alice', 'POST', '/projects', { title: 'Bad', clientId: accounts.Admin.id }, 422);
  await call('Alice', 'PUT', `/projects/${free._id}`, { clientId: foreign._id }, 422);
  const moved = (await call('Alice', 'PUT', `/projects/${free._id}`, { clientId: other._id })).project;
  assert.equal(moved.client, 'Other Link Co');

  await call('Admin', 'PATCH', `/clients/${c._id}`, { name: 'Link Company' });
  assert.equal((await Project.findById(created._id).lean()).client, 'Link Company');
  assert.equal((await Project.findById(free._id).lean()).client, 'Other Link Co');

  const list = await get('Alice', `/clients/${c._id}/projects`);
  assert.deepEqual(list.items.map((p) => p.title), ['Site']);
  await get('Outsider', `/clients/${c._id}/projects`, 404);

  const mine = (await call('Admin', 'POST', `/clients/${c._id}/invoices`, { items: [{ description: 'W', quantity: 1, unitPrice: 5 }], projectId: created._id }, 201)).invoice;
  assert.equal(String(mine.projectId), created._id);
  await call('Admin', 'POST', `/clients/${c._id}/invoices`, { items: [{ description: 'W', quantity: 1, unitPrice: 5 }], projectId: free._id }, 422);
  const foreignProject = (await call('Outsider', 'POST', '/projects', { title: 'Theirs' }, 201)).project;
  await call('Admin', 'POST', `/clients/${c._id}/invoices`, { items: [{ description: 'W', quantity: 1, unitPrice: 5 }], projectId: foreignProject._id }, 422);
  await call('Admin', 'PATCH', `/clients/invoices/${mine._id}`, { projectId: foreignProject._id }, 422);
  const noClient = (await call('Alice', 'POST', '/projects', { title: 'No client' }, 201)).project;
  await call('Admin', 'PATCH', `/clients/invoices/${mine._id}`, { projectId: noClient._id });

  await call('Admin', 'POST', `/clients/${other._id}/trash`);
  await call('Alice', 'POST', '/projects', { title: 'Trashed client', clientId: other._id }, 422);
});

test('projects: late and on-track projects feed the health score', async () => {
  const c = await make('Admin', { name: 'Health Link Co' });
  const before = (await get('Admin', `/clients/${c._id}`)).health.factors.find((f) => f.key === 'projects').points;
  assert.equal(before, 20);
  const past = new Date(Date.now() - 5 * 86_400_000).toISOString();
  await call('Alice', 'POST', '/projects', { title: 'Late one', clientId: c._id, dueDate: past }, 201);
  await call('Alice', 'POST', '/projects', { title: 'Fine one', clientId: c._id }, 201);
  const after = (await get('Admin', `/clients/${c._id}`)).health.factors.find((f) => f.key === 'projects').points;
  assert.equal(after, 10);
});

test('documents: attach and detach clients, listing respects what the caller can see', async () => {
  const c = await make('Admin', { name: 'Docs Co' });
  const open = await DocItem.create({ tenantId: workspace._id, kind: 'folder', name: 'Open folder', ownerId: accounts.Admin.id, visibility: 'view' });
  const secret = await DocItem.create({ tenantId: workspace._id, kind: 'folder', name: 'Secret folder', ownerId: accounts.Admin.id, visibility: 'private' });
  const attached = await call('Admin', 'PUT', `/documents/${open._id}/clients/${c._id}`);
  assert.deepEqual(attached.item.clientIds, [c._id]);
  await call('Admin', 'PUT', `/documents/${open._id}/clients/${c._id}`);
  assert.equal((await DocItem.findById(open._id).lean()).clientIds.length, 1);
  await call('Admin', 'PUT', `/documents/${secret._id}/clients/${c._id}`);
  await call('Admin', 'PUT', `/documents/${open._id}/clients/${(await make('Outsider', { name: 'Doc Foreign' }))._id}`, undefined, 404);
  await call('Outsider', 'PUT', `/documents/${open._id}/clients/${c._id}`, undefined, 404);
  assert.deepEqual((await get('Alice', `/clients/${c._id}/documents`)).items.map((d) => d.name), ['Open folder']);
  assert.deepEqual((await get('Admin', `/clients/${c._id}/documents`)).items.map((d) => d.name).sort(), ['Open folder', 'Secret folder']);
  await call('Admin', 'DELETE', `/documents/${open._id}/clients/${c._id}`);
  assert.equal((await DocItem.findById(open._id).lean()).clientIds.length, 0);
});

test('events: clientId is validated in the workspace and listed upcoming and recent', async () => {
  const c = await make('Admin', { name: 'Events Co' });
  const foreign = await make('Outsider', { name: 'Events Foreign' });
  const day = 86_400_000;
  const when = (days) => ({ start: new Date(Date.now() + days * day).toISOString(), end: new Date(Date.now() + days * day + 3_600_000).toISOString() });
  await call('Alice', 'POST', '/calendar/events', { title: 'Bad', ...when(1), clientId: foreign._id }, 422);
  const soon = (await call('Alice', 'POST', '/calendar/events', { title: 'Kickoff', ...when(2), clientId: c._id }, 201)).event;
  await call('Alice', 'POST', '/calendar/events', { title: 'Retro', ...when(-3), clientId: c._id }, 201);
  await call('Alice', 'POST', '/calendar/events', { title: 'Unlinked', ...when(2) }, 201);
  await call('Alice', 'PUT', `/calendar/events/${soon._id}`, { data: { clientId: foreign._id } }, 422);
  const res = await get('Bob', `/clients/${c._id}/events`);
  assert.deepEqual(res.upcoming.map((e) => e.title), ['Kickoff']);
  assert.deepEqual(res.recent.map((e) => e.title), ['Retro']);
  await get('Outsider', `/clients/${c._id}/events`, 404);
});

test('reminders: task due today and newly overdue invoices notify once across runs; old trash is purged', async () => {
  const c = await make('Admin', { name: 'Reminder Co', ownerId: accounts.Mia.id });
  const now = new Date();
  const task = (await call('Admin', 'POST', `/clients/${c._id}/tasks`, { title: 'Call back', assigneeId: accounts.Bob.id, dueAt: now.toISOString() }, 201)).task;
  await call('Admin', 'POST', `/clients/${c._id}/tasks`, { title: 'Later', assigneeId: accounts.Bob.id, dueAt: new Date(+now + 3 * 86_400_000).toISOString() }, 201);
  const inv = (await call('Admin', 'POST', `/clients/${c._id}/invoices`, { items: [{ description: 'W', quantity: 1, unitPrice: 50 }], issueDate: '2026-01-01', dueDate: '2026-01-15' }, 201)).invoice;
  await call('Admin', 'POST', `/clients/invoices/${inv._id}/send`);
  const old = await make('Admin', { name: 'Old Trash Co' });
  const fresh = await make('Admin', { name: 'Fresh Trash Co' });
  await call('Admin', 'POST', `/clients/${old._id}/deals`, { title: 'Gone', value: 1 }, 201);
  await call('Admin', 'POST', `/clients/${old._id}/trash`);
  await call('Admin', 'POST', `/clients/${fresh._id}/trash`);
  await Client.updateOne({ _id: old._id }, { $set: { deletedAt: new Date(+now - 31 * 86_400_000) } });
  await Client.updateOne({ _id: fresh._id }, { $set: { deletedAt: new Date(+now - 5 * 86_400_000) } });
  const linked = await Project.create({ title: 'Orphan', tenantId: workspace._id, client: 'Old Trash Co', clientId: old._id, createdBy: accounts.Admin.id });

  const first = await sendClientReminders({ now });
  assert.equal(first.tasks, 1);
  assert.equal(first.invoices, 1);
  assert.equal(first.purged, 1);
  await sendClientReminders({ now: new Date(+now + 60_000) });
  assert.equal(await Notification.countDocuments({ userId: accounts.Bob.id, type: 'client_task_due' }), 1);
  assert.equal(await Notification.countDocuments({ userId: accounts.Mia.id, type: 'client_invoice_overdue' }), 1);
  assert.ok((await ClientTask.findById(task._id).lean()).dueNotifiedAt);
  assert.equal(await Client.countDocuments({ _id: old._id }), 0);
  assert.equal(await ClientInvoice.countDocuments({ clientId: old._id }) + await ClientTask.countDocuments({ clientId: old._id }), 0);
  assert.equal(await Client.countDocuments({ _id: fresh._id }), 1);
  const kept = await Project.findById(linked._id).lean();
  assert.equal(kept.client, 'Old Trash Co');
  assert.equal(kept.clientId, null);
  assert.ok(await AuditLog.exists({ action: 'client.purged', tenantId: workspace._id }));
});

test('documents: a read-only viewer can’t attach or detach clients', async () => {
  const c = await make('Admin', { name: 'Readonly Docs Co' });
  const shared = await DocItem.create({ tenantId: workspace._id, kind: 'folder', name: 'View only', ownerId: accounts.Admin.id, visibility: 'view' });
  await call('Bob', 'PUT', `/documents/${shared._id}/clients/${c._id}`, undefined, 403);
  assert.equal((await DocItem.findById(shared._id).lean()).clientIds.length, 0);
  await call('Admin', 'PUT', `/documents/${shared._id}/clients/${c._id}`);
  await call('Bob', 'DELETE', `/documents/${shared._id}/clients/${c._id}`, undefined, 403);
  assert.equal((await DocItem.findById(shared._id).lean()).clientIds.length, 1);
});

test('projects: resending an unchanged clientId after the client was trashed still saves', async () => {
  const c = await make('Admin', { name: 'Trashed Later Co' });
  const p = (await call('Alice', 'POST', '/projects', { title: 'Keeps link', clientId: c._id }, 201)).project;
  await call('Admin', 'POST', `/clients/${c._id}/trash`);
  const saved = (await call('Alice', 'PUT', `/projects/${p._id}`, { title: 'Renamed', clientId: c._id })).project;
  assert.equal(saved.title, 'Renamed');
  assert.equal(String(saved.clientId), c._id);
  await call('Alice', 'PUT', `/projects/${p._id}`, { clientId: null });
});
