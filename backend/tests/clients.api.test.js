import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_clients_test`;
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { default: Project } = await import('../models/Project.model.js');
const { default: DocItem } = await import('../models/DocItem.model.js');
const { default: CalendarEvent } = await import('../models/CalendarEvent.model.js');
const { default: Notification } = await import('../models/Notification.model.js');
const { default: AuditLog } = await import('../models/AuditLog.model.js');
const { clientModels, Client, ClientInvoice, ClientContact, ClientPref, ClientStatusChange } = await import('../models/Client.model.js');
const { signAccessToken } = await import('../utils/jwt.js');

const accounts = {};
let workspace;
let server;
let base;

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([...clientModels, Tenant, User, Project, Notification, AuditLog].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-clients-test' });
  const external = await Tenant.create({ name: 'Other', slug: 'other-clients-test' });
  for (const [name, role, tenant] of [['Alice', 'manager', workspace], ['Bob', 'user', workspace], ['Mia', 'manager', workspace],
    ['Admin', 'admin', workspace], ['Outsider', 'admin', external]]) {
    const account = await User.create({ name, role, tenantId: tenant._id, email: `${name.toLowerCase()}@clients.test`, passwordHash: 'unused' });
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

test('malformed ids are not found; validation failures use the shared shape; access is by workspace', async () => {
  await get(null, '/clients', 401);
  await get('Alice', '/clients/not-an-id', 404);
  const invalid = await raw('Alice', 'POST', '/clients', { name: '' });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.message, 'Validation failed');
  await call('Alice', 'POST', '/clients', { name: 'Unsafe', website: 'javascript:alert(1)' }, 422);
  await call('Bob', 'POST', '/clients', { name: 'Denied' }, 403);
  const badQuery = await raw('Alice', 'GET', '/clients?status=bogus');
  assert.equal(badQuery.status, 422);
  assert.equal(badQuery.body.message, 'Validation failed');
  assert.ok(badQuery.body.errors.length && badQuery.body.errors.every((m) => !m.includes('"')));
  const client = await make('Alice', { name: 'Globex' });
  await get('Outsider', `/clients/${client._id}`, 404);
  await call('Outsider', 'PATCH', `/clients/${client._id}`, { status: 'active' }, 404);
});

test('create defaults the owner, detects duplicates, and forces past soft matches only', async () => {
  const first = await make('Alice', { name: 'Initech', website: 'https://www.initech.com/about' });
  assert.equal(first.ownerId, accounts.Alice.id);
  assert.equal(first.status, 'lead');
  const exact = await raw('Alice', 'POST', '/clients', { name: '  INITECH ', force: true });
  assert.equal(exact.status, 409);
  assert.equal(exact.body.details.duplicates[0]._id, first._id);
  const byDomain = await raw('Alice', 'POST', '/clients', { name: 'Initech Holdings', website: 'http://initech.com' });
  assert.equal(byDomain.status, 409);
  assert.equal(byDomain.body.details.duplicates[0]._id, first._id);
  const forced = await call('Alice', 'POST', '/clients', { name: 'Initech Holdings', website: 'http://initech.com', force: true }, 201);
  assert.equal(forced.duplicates.length, 1);
  const loose = await raw('Alice', 'POST', '/clients', { name: 'Initech, Inc.' });
  assert.equal(loose.status, 409);
});

test('profile and list: money is stripped for the user role and present for managers', async () => {
  const client = await make('Alice', { name: 'Hooli', status: 'active' });
  await ClientInvoice.create({
    tenantId: workspace._id, clientId: client._id, number: 'INV-2020-0001', issueDate: new Date('2026-01-01'), dueDate: new Date('2026-02-01'),
    items: [{ description: 'Work', quantity: 2, unitPrice: 100 }], status: 'sent', payments: [{ amount: 50, paidAt: new Date('2026-01-10') }],
  });
  const asAlice = await get('Alice', '/clients');
  const row = asAlice.items.find((c) => c._id === client._id);
  assert.equal(row.lifetimeValue, 50);
  assert.equal(row.outstanding, 150);
  assert.equal(row.ownerName, 'Alice');
  assert.ok(row.health && typeof row.health.score === 'number');
  assert.equal(asAlice.canCreate, true);
  assert.ok(asAlice.outstanding >= 150);
  const asBob = await get('Bob', '/clients');
  const bobRow = asBob.items.find((c) => c._id === client._id);
  assert.ok(bobRow);
  assert.ok(!('lifetimeValue' in bobRow) && !('outstanding' in bobRow));
  assert.ok(!('outstanding' in asBob));
  assert.equal(asBob.canCreate, false);
  assert.ok(!bobRow.health.factors.some((f) => f.key === 'invoices'));
  assert.ok(row.health.factors.some((f) => f.key === 'invoices'));
  const profileBob = await get('Bob', `/clients/${client._id}`);
  assert.equal(profileBob.seesMoney, false);
  assert.equal(profileBob.canEdit, false);
  assert.ok(!profileBob.health.factors.some((f) => f.key === 'invoices'));
  assert.ok(!('lifetimeValue' in profileBob.metrics) && !('outstanding' in profileBob.metrics));
  const profileAlice = await get('Alice', `/clients/${client._id}`);
  assert.equal(profileAlice.seesMoney, true);
  assert.equal(profileAlice.canEdit, true);
  assert.equal(profileAlice.metrics.outstanding, 150);
  assert.ok(asAlice.counts.total >= 1 && asAlice.counts.active >= 1);
});

test('editing: owner or admin only; renames keep the unique name key; owner change notifies', async () => {
  const client = await make('Alice', { name: 'Umbrella' });
  const other = await make('Alice', { name: 'Wayne' });
  await call('Bob', 'PATCH', `/clients/${client._id}`, { status: 'active' }, 403);
  await call('Mia', 'PATCH', `/clients/${client._id}`, { status: 'active' }, 403);
  const updated = await call('Alice', 'PATCH', `/clients/${client._id}`, { status: 'active', tags: ['vip'], ownerId: accounts.Mia.id });
  assert.equal(updated.client.status, 'active');
  assert.equal(updated.client.ownerId, accounts.Mia.id);
  const note = await Notification.findOne({ userId: accounts.Mia.id, type: 'client_owner' }).lean();
  assert.equal(note.link, `/clients/${client._id}`);
  await call('Alice', 'PATCH', `/clients/${client._id}`, { status: 'inactive' }, 403);
  await call('Admin', 'PATCH', `/clients/${client._id}`, { ownerId: '0123456789abcdef01234567' }, 422);
  // Renaming onto an existing name is refused, then renaming away frees the old name.
  await call('Alice', 'PATCH', `/clients/${other._id}`, { name: 'umbrella' }, 409);
  await call('Alice', 'PATCH', `/clients/${other._id}`, { name: 'Wayne Enterprises' });
  assert.equal((await Client.findById(other._id).lean()).nameKey, 'wayne enterprises');
  await make('Alice', { name: 'Wayne' });
  await call('Alice', 'PATCH', `/clients/${other._id}`, { name: 'wayne' }, 409);
  assert.ok(await AuditLog.findOne({ action: 'client.updated', 'target.id': client._id }));
});

test('trash hides from the list, keeps projects and invoices, restores, and purges (admin)', async () => {
  const client = await make('Alice', { name: 'Stark' });
  await Project.create({ tenantId: workspace._id, name: 'Armor', client: 'Stark', ownerId: accounts.Alice.id, createdBy: accounts.Alice.id }).catch(async () =>
    Project.collection.insertOne({ tenantId: workspace._id, name: 'Armor', client: 'Stark', createdAt: new Date() }));
  await ClientInvoice.create({
    tenantId: workspace._id, clientId: client._id, number: 'INV-2026-0002', issueDate: new Date(), dueDate: new Date(),
    items: [{ description: 'x', quantity: 1, unitPrice: 10 }], status: 'sent',
  });
  await call('Bob', 'POST', `/clients/${client._id}/trash`, undefined, 403);
  await call('Alice', 'POST', `/clients/${client._id}/trash`);
  assert.ok(!(await get('Alice', '/clients')).items.some((c) => c._id === client._id));
  const trash = await get('Alice', '/clients?trash=true');
  const row = trash.items.find((c) => c._id === client._id);
  assert.ok(row.deletedAt && row.purgeAt);
  await get('Alice', `/clients/${client._id}`, 404);
  assert.equal((await Project.collection.findOne({ name: 'Armor' })).client, 'Stark');
  assert.equal(await ClientInvoice.countDocuments({ clientId: client._id }), 1);
  // The name is free while trashed; restoring over a live duplicate is refused.
  const again = await make('Alice', { name: 'Stark' });
  await call('Alice', 'POST', `/clients/${client._id}/restore`, undefined, 409);
  await call('Alice', 'POST', `/clients/${again._id}/trash`);
  await call('Alice', 'POST', `/clients/${client._id}/restore`);
  await get('Alice', `/clients/${client._id}`);
  await call('Admin', 'DELETE', `/clients/${client._id}`, undefined, 404); // not trashed: purge refused
  await call('Alice', 'POST', `/clients/${client._id}/trash`);
  await call('Alice', 'DELETE', `/clients/${client._id}`, undefined, 403);
  await call('Admin', 'DELETE', `/clients/${client._id}`, undefined, 409); // it has a sent invoice
  await ClientInvoice.deleteMany({ clientId: client._id });
  await call('Admin', 'DELETE', `/clients/${client._id}`);
  assert.equal(await Client.countDocuments({ _id: client._id }), 0);
});

test('prefs round-trip per person; saved views are private and removable', async () => {
  const client = await make('Alice', { name: 'Pied Piper' });
  await call('Bob', 'PATCH', `/clients/${client._id}/prefs`, { starred: true });
  const prefs = await call('Alice', 'PATCH', `/clients/${client._id}/prefs`, { pinned: true });
  assert.deepEqual([prefs.starred, prefs.pinned], [false, true]);
  const rowOf = async (actor) => (await get(actor, '/clients')).items.find((c) => c._id === client._id);
  assert.deepEqual([(await rowOf('Alice')).starred, (await rowOf('Alice')).pinned], [false, true]);
  assert.deepEqual([(await rowOf('Bob')).starred, (await rowOf('Bob')).pinned], [true, false]);
  await call('Alice', 'PATCH', `/clients/${client._id}/prefs`, {}, 422);

  const view = (await call('Alice', 'POST', '/clients/views', { name: 'Active', query: 'status=active' }, 201)).view;
  assert.equal((await get('Alice', '/clients/views')).views.length, 1);
  assert.equal((await get('Bob', '/clients/views')).views.length, 0);
  await call('Bob', 'DELETE', `/clients/views/${view._id}`, undefined, 404);
  await call('Alice', 'DELETE', `/clients/views/${view._id}`);
  assert.equal((await get('Alice', '/clients/views')).views.length, 0);
});

test('bulk updates skip what the caller can’t edit', async () => {
  const mine = await make('Alice', { name: 'Bulk A' });
  const theirs = await make('Mia', { name: 'Bulk B' });
  const ids = [mine._id, theirs._id, '0123456789abcdef01234567'];
  assert.deepEqual(await call('Bob', 'POST', '/clients/bulk', { ids, status: 'active' }), { updated: 0, skipped: 3 });
  assert.deepEqual(await call('Alice', 'POST', '/clients/bulk', { ids, status: 'active', addTag: 'q4' }), { updated: 1, skipped: 2 });
  const fresh = await Client.find({ _id: { $in: [mine._id, theirs._id] } }).lean();
  assert.equal(fresh.find((c) => String(c._id) === mine._id).status, 'active');
  assert.deepEqual(fresh.find((c) => String(c._id) === mine._id).tags, ['q4']);
  assert.equal(fresh.find((c) => String(c._id) === theirs._id).status, 'lead');
  await call('Alice', 'POST', '/clients/bulk', { ids }, 422);
  assert.deepEqual(await call('Admin', 'POST', '/clients/bulk', { ids: [mine._id, theirs._id], ownerId: accounts.Bob.id }), { updated: 2, skipped: 0 });
  assert.deepEqual(await call('Admin', 'POST', '/clients/bulk', { ids: [mine._id], trash: true }), { updated: 1, skipped: 0 });
  assert.ok(!(await get('Alice', '/clients')).items.some((c) => c._id === mine._id));
});

test('contacts: one primary at a time, the first becomes primary, owner or admin manage them', async () => {
  const client = await make('Alice', { name: 'Contacts Co' });
  const base = `/clients/${client._id}/contacts`;
  const first = (await call('Alice', 'POST', base, { name: 'Ann', email: 'ann@example.com', role: 'billing' }, 201)).contact;
  assert.equal(first.isPrimary, true);
  const second = (await call('Alice', 'POST', base, { name: 'Ben', isPrimary: true }, 201)).contact;
  assert.equal(second.isPrimary, true);
  const third = (await call('Alice', 'POST', base, { name: 'Cy' }, 201)).contact;
  assert.equal(third.isPrimary, false);
  let list = (await get('Bob', base)).items;
  assert.deepEqual(list.filter((c) => c.isPrimary).map((c) => c.name), ['Ben']);
  await call('Alice', 'PATCH', `${base}/${third._id}`, { isPrimary: true });
  list = (await get('Alice', base)).items;
  assert.deepEqual(list.filter((c) => c.isPrimary).map((c) => c.name), ['Cy']);
  await call('Bob', 'POST', base, { name: 'Nope' }, 403);
  await call('Bob', 'PATCH', `${base}/${third._id}`, { role: 'technical' }, 403);
  await call('Alice', 'POST', base, { name: '' }, 422);
  await call('Alice', 'PATCH', `${base}/not-an-id`, { role: 'technical' }, 404);
  await call('Outsider', 'GET', base, undefined, 404);
  await call('Alice', 'PATCH', `${base}/${second._id}`, { archived: true });
  assert.equal((await get('Alice', base)).items.length, 2);
  assert.equal((await get('Alice', `${base}?archived=true`)).items.length, 1);
  await call('Alice', 'DELETE', `${base}/${third._id}`);
  assert.ok((await get('Alice', base)).items.some((c) => c.name === 'Ann'), 'a remaining contact is promoted');
  assert.equal((await get('Alice', base)).items.filter((c) => c.isPrimary).length, 1);
  assert.ok(await AuditLog.findOne({ action: 'client.contact_added', 'target.id': client._id }));
});

test('timeline: own entries editable, mentions notify, lastContactAt only moves forward, pinned first', async () => {
  const client = await make('Alice', { name: 'Timeline Co' });
  const base = `/clients/${client._id}/activity`;
  const note = (await call('Bob', 'POST', base, { kind: 'note', body: 'Hello team' }, 201)).entry;
  assert.equal(note.authorId, accounts.Bob.id);
  await call('Bob', 'PATCH', `${base}/${note._id}`, { body: 'Hello, team' });
  const alices = (await call('Alice', 'POST', base, { kind: 'note', body: 'Alice’s note' }, 201)).entry;
  await call('Bob', 'PATCH', `${base}/${alices._id}`, { body: 'hijack' }, 403);
  await call('Bob', 'DELETE', `${base}/${alices._id}`, undefined, 403);
  await call('Alice', 'PATCH', `${base}/${note._id}`, { pinned: true });
  await call('Admin', 'PATCH', `${base}/${alices._id}`, { body: 'Edited by admin' });
  await call('Bob', 'POST', base, { kind: 'system', body: 'fake' }, 422);

  const bobsOwn = (await call('Bob', 'POST', base, { body: 'mine' }, 201)).entry;
  await call('Bob', 'DELETE', `${base}/${bobsOwn._id}`);

  await call('Alice', 'POST', base, { body: 'Ping', mentions: [accounts.Mia.id, accounts.Outsider.id, accounts.Alice.id, '0123456789abcdef01234567'] }, 201);
  assert.equal(await Notification.countDocuments({ userId: accounts.Mia.id, type: 'client_mention' }), 1);
  assert.equal(await Notification.countDocuments({ userId: accounts.Outsider.id }), 0);
  assert.equal(await Notification.countDocuments({ userId: accounts.Alice.id, type: 'client_mention' }), 0);

  const recent = new Date(Date.now() - 3 * 86400000);
  const older = new Date(Date.now() - 30 * 86400000);
  await call('Alice', 'POST', base, { kind: 'call', body: 'Called', occurredAt: recent.toISOString() }, 201);
  assert.equal(new Date((await Client.findById(client._id).lean()).lastContactAt).getTime(), recent.getTime());
  await call('Alice', 'POST', base, { kind: 'meeting', body: 'Old meeting', occurredAt: older.toISOString() }, 201);
  assert.equal(new Date((await Client.findById(client._id).lean()).lastContactAt).getTime(), recent.getTime());
  await call('Alice', 'POST', base, { kind: 'note', body: 'A note', occurredAt: new Date().toISOString() }, 201);
  assert.equal(new Date((await Client.findById(client._id).lean()).lastContactAt).getTime(), recent.getTime());

  const page = await get('Bob', base);
  assert.equal(page.items[0]._id, note._id, 'pinned first');
  assert.ok(page.total >= 5 && page.page === 1);
  const calls = await get('Bob', `${base}?kind=call`);
  assert.deepEqual(calls.items.map((e) => e.kind), ['call']);
  await call('Bob', 'GET', `${base}?kind=bogus`, undefined, 422);
  await call('Outsider', 'POST', base, { body: 'x' }, 404);
  assert.ok(await AuditLog.findOne({ action: 'client.activity_added', 'target.id': client._id }));
});

test('tasks: assignment notifies, done/open filters, mine, own-or-owner editing', async () => {
  const client = await make('Alice', { name: 'Tasks Co' });
  const base = `/clients/${client._id}/tasks`;
  const due = new Date(Date.now() + 86400000).toISOString();
  const mine = (await call('Alice', 'POST', base, { title: 'Send proposal', assigneeId: accounts.Bob.id, dueAt: due, priority: 'high' }, 201)).task;
  assert.equal(await Notification.countDocuments({ userId: accounts.Bob.id, type: 'client_task' }), 1);
  await call('Alice', 'POST', base, { title: 'Self task', assigneeId: accounts.Alice.id }, 201);
  assert.equal(await Notification.countDocuments({ userId: accounts.Alice.id, type: 'client_task' }), 0);
  await call('Alice', 'POST', base, { title: 'Outside', assigneeId: accounts.Outsider.id }, 422);
  const bobs = (await call('Bob', 'POST', base, { title: 'Bob’s own' }, 201)).task;
  await call('Mia', 'PATCH', `${base}/${bobs._id}`, { title: 'hijack' }, 403);
  await call('Mia', 'DELETE', `${base}/${bobs._id}`, undefined, 403);
  await call('Alice', 'PATCH', `${base}/${bobs._id}`, { title: 'Owner edit' }); // client owner may
  const mineList = (await get('Bob', '/clients/tasks/mine')).items;
  assert.ok(mineList.some((t) => t._id === mine._id && t.clientName === 'Tasks Co'));
  const done = (await call('Bob', 'PATCH', `${base}/${mine._id}`, { done: true })).task;
  assert.equal(done.doneBy, accounts.Bob.id);
  assert.ok(done.doneAt);
  assert.ok(!(await get('Bob', '/clients/tasks/mine')).items.some((t) => t._id === mine._id));
  assert.deepEqual((await get('Alice', `${base}?status=done`)).items.map((t) => t._id), [mine._id]);
  assert.ok((await get('Alice', `${base}?status=open`)).items.every((t) => !t.doneAt));
  const reopened = (await call('Bob', 'PATCH', `${base}/${mine._id}`, { done: false })).task;
  assert.equal(reopened.doneAt, null);
  await call('Alice', 'PATCH', `${base}/${mine._id}`, { assigneeId: accounts.Mia.id });
  assert.equal(await Notification.countDocuments({ userId: accounts.Mia.id, type: 'client_task' }), 1);
  await call('Alice', 'DELETE', `${base}/${mine._id}`);
  await get('Alice', `${base}?status=bogus`, 422);
  await call('Alice', 'PATCH', `${base}/${mine._id}`, { title: 'gone' }, 404);
});

test('addSystemActivity writes a system entry without moving lastContactAt', async () => {
  const client = await make('Alice', { name: 'System Co' });
  const { addSystemActivity } = await import('../services/clients/people.js');
  await addSystemActivity(await Client.findById(client._id), { userId: accounts.Alice.id, tenantId: workspace._id }, 'Status changed');
  const entries = (await get('Alice', `/clients/${client._id}/activity`)).items;
  assert.equal(entries[0].kind, 'system');
  assert.equal((await Client.findById(client._id).lean()).lastContactAt, null);
});

test('deals: role user is denied; board totals; won and lost rules; activity; delete', async () => {
  const client = await make('Alice', { name: 'Deals Co' });
  const base2 = `/clients/${client._id}/deals`;
  await get('Bob', '/clients/deals', 403);
  await get('Bob', base2, 403);
  await call('Bob', 'POST', base2, { title: 'x' }, 403);
  const a = (await call('Alice', 'POST', base2, { title: 'Alpha', value: 1000, stage: 'proposal' }, 201)).deal;
  const b = (await call('Alice', 'POST', base2, { title: 'Beta', value: 400, stage: 'proposal', probability: 20 }, 201)).deal;
  assert.equal(a.probability, 50);
  assert.equal(b.order, a.order + 1);
  await call('Mia', 'POST', base2, { title: 'Nope' }, 403);
  await call('Alice', 'POST', base2, { title: 'Bad', value: -1 }, 422);
  const board = await get('Alice', '/clients/deals');
  assert.deepEqual(board.stages.map((s) => s.stage), ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost']);
  const proposal = board.stages.find((s) => s.stage === 'proposal');
  assert.equal(proposal.deals.length, 2);
  assert.equal(proposal.total, 1400);
  assert.equal(proposal.weighted, 580);
  assert.equal(proposal.deals[0].clientName, 'Deals Co');
  await get('Alice', '/clients/deals?stage=bogus', 422);
  assert.equal((await get('Alice', `/clients/deals?ownerId=${accounts.Mia.id}`)).stages.every((s) => s.deals.length === 0), true);
  const lost = await raw('Alice', 'PATCH', `/clients/deals/${a._id}`, { stage: 'lost' });
  assert.equal(lost.status, 422);
  const won = (await call('Alice', 'PATCH', `/clients/deals/${a._id}`, { stage: 'won' })).deal;
  assert.equal(won.probability, 100);
  assert.ok(won.closedAt);
  const reopened = (await call('Alice', 'PATCH', `/clients/deals/${a._id}`, { stage: 'negotiation', order: 5 })).deal;
  assert.equal(reopened.closedAt, null);
  assert.equal(reopened.order, 5);
  const gone = (await call('Alice', 'PATCH', `/clients/deals/${b._id}`, { stage: 'lost', lostReason: 'Budget' })).deal;
  assert.equal(gone.lostReason, 'Budget');
  assert.ok(gone.closedAt);
  const entries = (await get('Alice', `/clients/${client._id}/activity`)).items.filter((e) => e.kind === 'system');
  assert.ok(entries.some((e) => e.body.includes('Alpha') && e.body.includes('won')));
  assert.ok(entries.some((e) => e.body.includes('Beta') && e.body.includes('lost')));
  await call('Mia', 'PATCH', `/clients/deals/${a._id}`, { title: 'hijack' }, 403);
  await call('Outsider', 'PATCH', `/clients/deals/${a._id}`, { title: 'hijack' }, 404);
  await call('Mia', 'DELETE', `/clients/deals/${a._id}`, undefined, 403);
  await call('Alice', 'DELETE', `/clients/deals/${a._id}`);
  assert.equal((await get('Alice', base2)).items.length, 1);
  await get('Alice', '/clients/deals/not-an-id', 404);
});

test('invoices: numbers, totals, draft-only edits, payments, void race, trashed clients', async () => {
  const year = new Date().getFullYear();
  const one = await make('Alice', { name: 'Billing One' });
  const two = await make('Alice', { name: 'Billing Two' });
  const items = [{ description: 'Design', quantity: 0.5, unitPrice: 199.99, taxRate: 7.25 }, { description: 'Build', quantity: 2, unitPrice: 100 }];
  await get('Bob', '/clients/invoices', 403);
  await get('Bob', `/clients/${one._id}/invoices`, 403);
  await call('Alice', 'POST', `/clients/${one._id}/invoices`, { items: [] }, 422);
  await call('Alice', 'POST', `/clients/${one._id}/invoices`, { items: [{ description: 'x', quantity: 0, unitPrice: 1 }] }, 422);
  await call('Alice', 'POST', `/clients/${one._id}/invoices`, { items: [{ description: 'x', quantity: 1, unitPrice: 1, taxRate: 101 }] }, 422);
  await call('Alice', 'POST', `/clients/${one._id}/invoices`, { items: [{ description: 'x', quantity: 1, unitPrice: 10 }], discount: 11 }, 422);
  await call('Mia', 'POST', `/clients/${one._id}/invoices`, { items }, 403);
  const first = (await call('Alice', 'POST', `/clients/${one._id}/invoices`, { items, discount: 5 }, 201)).invoice;
  const second = (await call('Alice', 'POST', `/clients/${two._id}/invoices`, { items }, 201)).invoice;
  assert.equal(first.number, `INV-${year}-0001`);
  assert.equal(second.number, `INV-${year}-0002`);
  assert.equal(first.status, 'draft');
  // line 1: 99.995 -> 100.00 (cents) ... totals computed on the server
  assert.equal(first.totals.total, first.totals.subtotal + first.totals.tax - 5);
  const total = first.totals.total;
  const edited = (await call('Alice', 'PATCH', `/clients/invoices/${first._id}`, { notes: 'Thanks', discount: 0 })).invoice;
  assert.equal(edited.notes, 'Thanks');
  await call('Alice', 'PATCH', `/clients/invoices/${first._id}`, { discount: 100000 }, 422);
  await call('Alice', 'POST', `/clients/invoices/${first._id}/payments`, { amount: 10 }, 409);
  const sent = (await call('Alice', 'POST', `/clients/invoices/${first._id}/send`)).invoice;
  assert.equal(sent.status, 'sent');
  await call('Alice', 'POST', `/clients/invoices/${first._id}/send`, undefined, 409);
  await call('Alice', 'PATCH', `/clients/invoices/${first._id}`, { notes: 'late' }, 409);
  await call('Alice', 'DELETE', `/clients/invoices/${first._id}`, undefined, 409);
  const sentTotal = sent.totals.total;
  assert.equal(sentTotal, total + 5);
  await call('Alice', 'POST', `/clients/invoices/${first._id}/payments`, { amount: sentTotal + 1 }, 422);
  await call('Alice', 'POST', `/clients/invoices/${first._id}/payments`, { amount: 0 }, 422);
  await call('Mia', 'POST', `/clients/invoices/${first._id}/payments`, { amount: 1 }, 403);
  const half = Math.round(sentTotal * 50) / 100;
  const partly = (await call('Alice', 'POST', `/clients/invoices/${first._id}/payments`, { amount: half, method: 'card', reference: 'ch_1' }, 201)).invoice;
  assert.equal(partly.status, 'sent');
  assert.equal(partly.totals.state, 'partly_paid');
  const list = await get('Alice', '/clients/invoices');
  assert.ok(list.totals.outstanding >= sentTotal - half - 0.001);
  assert.equal(list.items.find((i) => i._id === first._id).clientName, 'Billing One');
  assert.equal((await get('Alice', `/clients/${one._id}`)).metrics.lifetimeValue, half);
  const rest = Math.round((sentTotal - half) * 100) / 100;
  const paid = (await call('Alice', 'POST', `/clients/invoices/${first._id}/payments`, { amount: rest }, 201)).invoice;
  assert.equal(paid.status, 'paid');
  assert.equal(paid.totals.balance, 0);
  await call('Alice', 'POST', `/clients/invoices/${first._id}/payments`, { amount: 1 }, 409);
  await call('Alice', 'POST', `/clients/invoices/${first._id}/void`, undefined, 409);
  assert.ok((await get('Alice', '/clients/invoices')).totals.paidThisYear >= sentTotal);
  assert.equal((await get('Alice', `/clients/${one._id}`)).metrics.outstanding, 0);
  // void then pay
  await call('Alice', 'POST', `/clients/invoices/${second._id}/send`);
  await call('Mia', 'POST', `/clients/invoices/${second._id}/void`, undefined, 403);
  const voided = (await call('Alice', 'POST', `/clients/invoices/${second._id}/void`)).invoice;
  assert.equal(voided.status, 'void');
  await call('Alice', 'POST', `/clients/invoices/${second._id}/payments`, { amount: 1 }, 409);
  assert.equal((await ClientInvoice.findById(second._id).lean()).payments.length, 0);
  await call('Alice', 'POST', `/clients/invoices/${second._id}/void`, undefined, 409);
  // two simultaneous payments cannot overpay
  const third = (await call('Alice', 'POST', `/clients/${two._id}/invoices`, { items: [{ description: 'One', quantity: 1, unitPrice: 100 }] }, 201)).invoice;
  assert.equal(third.number, `INV-${year}-0003`);
  await call('Alice', 'POST', `/clients/invoices/${third._id}/send`);
  const results = await Promise.all([1, 2, 3].map(() => raw('Alice', 'POST', `/clients/invoices/${third._id}/payments`, { amount: 60 })));
  assert.ok(results.every((r) => [201, 422, 409].includes(r.status)));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal((await ClientInvoice.findById(third._id).lean()).payments.length, 1);
  // drafts can be deleted; numbers are never reused
  const draft = (await call('Alice', 'POST', `/clients/${one._id}/invoices`, { items }, 201)).invoice;
  assert.equal(draft.number, `INV-${year}-0004`);
  await call('Alice', 'DELETE', `/clients/invoices/${draft._id}`);
  const next = (await call('Alice', 'POST', `/clients/${one._id}/invoices`, { items }, 201)).invoice;
  assert.equal(next.number, `INV-${year}-0005`);
  await call('Outsider', 'GET', `/clients/invoices/${next._id}`, undefined, 404);
  await get('Alice', '/clients/invoices?status=bogus', 422);
  assert.ok((await get('Alice', `/clients/invoices?clientId=${one._id}&status=paid`)).items.every((i) => i.clientId === one._id && i.status === 'paid'));
  const entries = (await get('Alice', `/clients/${one._id}/activity`)).items.filter((e) => e.kind === 'system');
  assert.ok(entries.some((e) => e.body.includes(first.number) && e.body.includes('sent')));
  assert.ok(entries.some((e) => e.body.includes(first.number) && e.body.includes('paid')));
  // trashed client: invoices stay readable, marked trashed
  await call('Alice', 'POST', `/clients/${one._id}/trash`);
  const after = await get('Alice', '/clients/invoices');
  assert.equal(after.items.find((i) => i._id === first._id).clientTrashed, true);
  assert.equal((await get('Alice', `/clients/invoices/${first._id}`)).invoice.clientTrashed, true);
  await call('Alice', 'POST', `/clients/${one._id}/invoices`, { items }, 404);
  await call('Alice', 'POST', `/clients/invoices/${next._id}/send`, undefined, 404);
});

test('invoices: payments are stored verbatim and a partly paid invoice can’t be voided; lost deals keep a reason', async () => {
  const client = await make('Alice', { name: 'Literal Co' });
  const invoice = (await call('Alice', 'POST', `/clients/${client._id}/invoices`, { items: [{ description: 'Work', quantity: 1, unitPrice: 100 }] }, 201)).invoice;
  await call('Alice', 'POST', `/clients/invoices/${invoice._id}/send`);
  await call('Alice', 'POST', `/clients/invoices/${invoice._id}/payments`, { amount: 40, reference: '$payments' }, 201);
  await call('Alice', 'POST', `/clients/invoices/${invoice._id}/payments`, { amount: 10, reference: '$$ROOT' }, 201);
  const stored = (await ClientInvoice.findById(invoice._id).lean()).payments;
  assert.deepEqual(stored.map((p) => p.reference), ['$payments', '$$ROOT']);
  const voided = await raw('Alice', 'POST', `/clients/invoices/${invoice._id}/void`);
  assert.equal(voided.status, 409);
  assert.match(voided.body.message, /payments recorded/);
  assert.equal((await ClientInvoice.findById(invoice._id).lean()).status, 'sent');
  assert.equal((await get('Alice', `/clients/${client._id}`)).metrics.lifetimeValue, 50);
  const deal = (await call('Alice', 'POST', `/clients/${client._id}/deals`, { title: 'Gone', stage: 'lost', lostReason: 'Budget' }, 201)).deal;
  await call('Alice', 'PATCH', `/clients/deals/${deal._id}`, { lostReason: '' }, 422);
  assert.equal((await call('Alice', 'PATCH', `/clients/deals/${deal._id}`, { lostReason: 'Timing' })).deal.lostReason, 'Timing');
});

test('custom fields: admins define them, values are validated by type on PATCH and unknown keys are refused', async () => {
  await call('Alice', 'PUT', '/clients/fields', { fields: [] }, 403);
  await call('Admin', 'PUT', '/clients/fields', { fields: [{ key: 'bad key', label: 'Bad' }] }, 422);
  await call('Admin', 'PUT', '/clients/fields', { fields: [{ key: 'tier_x', label: 'Tier', type: 'select' }] }, 422);
  await call('Admin', 'PUT', '/clients/fields', { fields: [{ key: 'a', label: 'A' }, { key: 'a', label: 'B' }] }, 422);
  await call('Admin', 'PUT', '/clients/fields', { fields: Array.from({ length: 31 }, (_, i) => ({ key: `f${i}`, label: `F${i}` })) }, 422);
  const set = await call('Admin', 'PUT', '/clients/fields', { fields: [
    { key: 'region', label: 'Region', type: 'select', options: ['emea', 'apac'] },
    { key: 'seats', label: 'Seats', type: 'number' },
    { key: 'renewal', label: 'Renewal', type: 'date' },
    { key: 'portal', label: 'Portal', type: 'url' },
    { key: 'notes', label: 'Notes' },
  ] });
  assert.deepEqual(set.fields.map((f) => f.key), ['region', 'seats', 'renewal', 'portal', 'notes']);
  assert.equal((await get('Bob', '/clients/fields')).fields.length, 5);
  await get('Outsider', '/clients/fields').then((d) => assert.equal(d.fields.length, 0));
  const client = await make('Alice', { name: 'Customised' });
  const patch = (custom, status = 200) => call('Alice', 'PATCH', `/clients/${client._id}`, { custom }, status);
  await patch({ region: 'mars' }, 422);
  await patch({ seats: '12' }, 422);
  await patch({ seats: true }, 422);
  await patch({ renewal: 'tomorrow' }, 422);
  await patch({ portal: 'javascript:alert(1)' }, 422);
  await patch({ notes: 'x'.repeat(501) }, 422);
  await patch({ nope: 'x' }, 422);
  const ok = await patch({ region: 'emea', seats: 12, renewal: '2027-01-31', portal: 'https://portal.example.com', notes: 'Hi' });
  assert.deepEqual(ok.client.custom, { region: 'emea', seats: 12, renewal: '2027-01-31', portal: 'https://portal.example.com', notes: 'Hi' });
  assert.equal((await patch({ notes: '' })).client.custom.notes, undefined);
  assert.equal((await patch({ seats: 13 })).client.custom.region, 'emea');
  // removing a definition hides, but keeps, stored values
  await call('Admin', 'PUT', '/clients/fields', { fields: [{ key: 'seats', label: 'Seats', type: 'number' }] });
  assert.deepEqual((await get('Alice', `/clients/${client._id}`)).client.custom, { seats: 13 });
  assert.equal((await Client.findById(client._id).lean()).custom.region, 'emea');
  await patch({ region: 'emea' }, 422);
});

test('import: dry run writes nothing, the real run imports valid rows only, duplicates are skipped, 1,000 rows work', async () => {
  await call('Bob', 'POST', '/clients/import', { rows: [{ name: 'X' }] }, 403);
  await call('Alice', 'POST', '/clients/import', { rows: [] }, 422);
  await call('Alice', 'POST', '/clients/import', { rows: Array.from({ length: 1001 }, (_, i) => ({ name: `N${i}` })) }, 422);
  const existing = await make('Alice', { name: 'Already Here', website: 'https://already.example.org' });
  const rows = [
    { name: 'Imp One', email: 'one@imp.example.com', tags: 'a;b', owner: 'mia@clients.test', status: ' Active ', paymentTermsDays: '45' },
    { name: '', email: 'blank@imp.example.com' },
    { name: 'Imp Bad Status', status: 'bogus' },
    { name: 'Imp Bad Owner', owner: 'nobody@clients.test' },
    { name: 'already here, inc.' },
    { name: 'Other Name', website: 'https://www.already.example.org/x' },
    { name: 'Imp One' },
    { name: 'Imp Two', unknownColumn: 'x' },
    { name: 'Imp Three', website: 'https://three.imp.test' },
  ];
  const before = await Client.countDocuments({ tenantId: workspace._id });
  const dry = await call('Alice', 'POST', '/clients/import', { rows, dryRun: true });
  assert.equal(dry.created, 3);
  assert.deepEqual(dry.ignoredColumns, ['unknownColumn']);
  assert.equal(await Client.countDocuments({ tenantId: workspace._id }), before);
  assert.deepEqual(dry.errors.map((e) => e.row), [2, 3, 4, 7]);
  assert.ok(dry.errors.every((e) => e.messages.length && e.messages.every((m) => !m.includes('"'))));
  assert.deepEqual(dry.duplicates, [{ row: 5, clientId: existing._id }, { row: 6, clientId: existing._id }]);
  const real = await call('Alice', 'POST', '/clients/import', { rows });
  assert.equal(real.created, 3);
  assert.deepEqual(real.errors, dry.errors);
  const one = await Client.findOne({ tenantId: workspace._id, nameKey: 'imp one' }).lean();
  assert.equal(String(one.ownerId), accounts.Mia.id);
  assert.deepEqual(one.tags, ['a', 'b']);
  assert.equal(one.paymentTermsDays, 45);
  assert.equal(String((await Client.findOne({ tenantId: workspace._id, nameKey: 'imp three' }).lean()).ownerId), accounts.Alice.id);
  assert.equal(await Client.countDocuments({ tenantId: workspace._id }), before + 3);
  assert.ok(await AuditLog.exists({ action: 'client.imported', tenantId: workspace._id }));
  // importing again only reports duplicates
  const again = await call('Alice', 'POST', '/clients/import', { rows: [{ name: 'Imp One' }, { name: 'Imp Four' }] });
  assert.equal(again.created, 1);
  assert.equal(again.duplicates.length, 1);
  // 1,000 rows, some invalid
  const big = Array.from({ length: 1000 }, (_, i) => (i % 100 === 0 ? { name: `Bulk ${i}`, email: 'not-an-email' } : { name: `Bulk ${i}`, 'custom.seats': '' }));
  const beforeBig = await Client.countDocuments({ tenantId: workspace._id });
  const result = await call('Alice', 'POST', '/clients/import', { rows: big });
  assert.equal(result.created, 990);
  assert.equal(result.errors.length, 10);
  assert.equal(result.errors[0].row, 1);
  assert.equal(await Client.countDocuments({ tenantId: workspace._id }), beforeBig + 990);
});

test('merge: one primary (the target’s), tags unioned, children and links relinked, source gone', async () => {
  const a = await make('Admin', { name: 'Merge A', tags: ['x', 'shared'], industry: 'Retail', phone: '555', website: 'https://merge-a.test', address: { city: 'Oslo' } });
  const b = await make('Admin', { name: 'Merge B', tags: ['shared', 'y'], address: { country: 'Norway' } });
  await call('Admin', 'PUT', '/clients/fields', { fields: [{ key: 'seats', label: 'Seats', type: 'number' }] });
  await call('Admin', 'PATCH', `/clients/${a._id}`, { custom: { seats: 5 } });
  const contact = async (client, name, isPrimary) => (await call('Admin', 'POST', `/clients/${client._id}/contacts`, { name, isPrimary }, 201)).contact;
  const aPrimary = await contact(a, 'A Primary', true);
  const aOther = await contact(a, 'A Other');
  const bPrimary = await contact(b, 'B Primary', true);
  await call('Admin', 'POST', `/clients/${a._id}/deals`, { title: 'A deal', value: 10 }, 201);
  const invoice = (await call('Admin', 'POST', `/clients/${a._id}/invoices`, { items: [{ description: 'W', quantity: 1, unitPrice: 5 }] }, 201)).invoice;
  await call('Admin', 'POST', `/clients/${a._id}/activity`, { body: 'Called' }, 201);
  await call('Admin', 'POST', `/clients/${a._id}/tasks`, { title: 'Follow up' }, 201);
  await call('Admin', 'PATCH', `/clients/${a._id}/prefs`, { starred: true });
  await call('Admin', 'PATCH', `/clients/${b._id}/prefs`, { pinned: true });
  const project = await Project.create({ title: 'P', tenantId: workspace._id, client: 'Merge A', clientId: a._id, createdBy: accounts.Admin.id, owner: accounts.Admin.id });
  const event = await CalendarEvent.create({ title: 'E', slug: 'e-merge', start: new Date(), end: new Date(), tenantId: workspace._id, createdBy: accounts.Admin.id, clientId: a._id });
  const doc = await DocItem.create({ tenantId: workspace._id, kind: 'folder', name: 'D', clientIds: [a._id, b._id] });
  const doc2 = await DocItem.create({ tenantId: workspace._id, kind: 'folder', name: 'D2', clientIds: [a._id] });

  await call('Alice', 'POST', `/clients/${a._id}/merge`, { intoId: b._id }, 403);
  await call('Admin', 'POST', `/clients/${a._id}/merge`, { intoId: a._id }, 422);
  await call('Admin', 'POST', `/clients/${a._id}/merge`, { intoId: 'nope' }, 422);
  await call('Admin', 'POST', `/clients/${a._id}/merge`, { intoId: accounts.Admin.id }, 404);
  await call('Outsider', 'POST', `/clients/${a._id}/merge`, { intoId: b._id }, 404);

  const merged = await call('Admin', 'POST', `/clients/${a._id}/merge`, { intoId: b._id });
  assert.equal(merged.client._id, b._id);
  await get('Admin', `/clients/${a._id}`, 404);
  assert.equal(await Client.countDocuments({ _id: a._id }), 0);
  const target = (await get('Admin', `/clients/${b._id}`)).client;
  assert.deepEqual([...target.tags].sort(), ['shared', 'x', 'y']);
  assert.equal(target.industry, 'Retail');
  assert.equal(target.website, 'https://merge-a.test');
  assert.deepEqual(target.address, { city: 'Oslo', country: 'Norway' });
  assert.equal(target.custom.seats, 5);
  const contacts = (await get('Admin', `/clients/${b._id}/contacts`)).items;
  assert.equal(contacts.length, 3);
  assert.deepEqual(contacts.filter((c) => c.isPrimary).map((c) => c._id), [bPrimary._id]);
  assert.ok([aPrimary, aOther].every((c) => contacts.some((m) => m._id === c._id)));
  assert.equal((await get('Admin', `/clients/${b._id}/deals`)).items.length, 1);
  assert.equal((await get('Admin', `/clients/${b._id}/invoices`)).items.find((i) => i._id === invoice._id).clientId, b._id);
  const timeline = (await get('Admin', `/clients/${b._id}/activity`)).items;
  assert.ok(timeline.some((e) => e.body === 'Called'));
  assert.ok(timeline.some((e) => e.kind === 'system' && e.body.includes('Merge A')));
  assert.equal((await get('Admin', `/clients/${b._id}/tasks`)).items.length, 1);
  const pref = await ClientPref.findOne({ clientId: b._id, userId: accounts.Admin.id }).lean();
  assert.deepEqual([pref.starred, pref.pinned], [true, true]);
  assert.equal(await ClientPref.countDocuments({ clientId: a._id }), 0);
  const p = await Project.findById(project._id).lean();
  assert.equal(String(p.clientId), b._id);
  assert.equal(p.client, 'Merge B');
  assert.equal(String((await CalendarEvent.findById(event._id).lean()).clientId), b._id);
  assert.deepEqual((await DocItem.findById(doc._id).lean()).clientIds.map(String), [b._id]);
  assert.deepEqual((await DocItem.findById(doc2._id).lean()).clientIds.map(String), [b._id]);
  assert.ok(await AuditLog.exists({ action: 'client.merged', tenantId: workspace._id }));
});

test('merge: the source’s primary carries over when the target has none', async () => {
  const a = await make('Admin', { name: 'Primary From A' });
  const b = await make('Admin', { name: 'No Contacts B' });
  const only = (await call('Admin', 'POST', `/clients/${a._id}/contacts`, { name: 'Solo' }, 201)).contact;
  await call('Admin', 'POST', `/clients/${a._id}/merge`, { intoId: b._id });
  const kept = await ClientContact.find({ clientId: b._id }).lean();
  assert.deepEqual(kept.filter((c) => c.isPrimary).map((c) => String(c._id)), [only._id]);
});

test('import: CSV strings are coerced (numbers, dates, enum case, bare domains, extra columns)', async () => {
  await call('Admin', 'PUT', '/clients/fields', { fields: [{ key: 'seats', label: 'Seats', type: 'number' }, { key: 'since', label: 'Since', type: 'date' }] });
  const rows = [
    { name: 'Csv Co', 'custom.seats': ' 12 ', 'custom.since': ' 2026-03-01 ', Notes: 'x', status: 'Active', tier: 'KEY', website: 'csvco.com' },
    { name: 'Csv Www', website: 'www.csvwww.com/about' },
    { name: 'Csv Bad Seats', 'custom.seats': 'many' },
  ];
  const result = await call('Alice', 'POST', '/clients/import', { rows });
  assert.equal(result.created, 2);
  assert.deepEqual(result.ignoredColumns, ['Notes']);
  assert.deepEqual(result.errors.map((e) => e.row), [3]);
  const c = await Client.findOne({ tenantId: workspace._id, nameKey: 'csv co' }).lean();
  assert.deepEqual([c.custom.seats, c.custom.since, c.status, c.tier, c.website], [12, '2026-03-01', 'active', 'key', 'https://csvco.com']);
  assert.equal((await Client.findOne({ tenantId: workspace._id, nameKey: 'csv www' }).lean()).website, 'https://www.csvwww.com/about');
});

test('status changes are recorded: create, single, bulk, import, merge and purge', async () => {
  const changes = (clientId) => ClientStatusChange.find({ tenantId: workspace._id, clientId }).sort({ at: 1 }).lean();
  // Create: a lead writes nothing; anything else writes from: null.
  const lead = await make('Alice', { name: 'Status Lead' });
  assert.equal((await changes(lead._id)).length, 0);
  const born = await make('Alice', { name: 'Status Born Active', status: 'active' });
  const [first] = await changes(born._id);
  assert.equal(first.from, null);
  assert.equal(first.to, 'active');
  assert.equal(String(first.byId), accounts.Alice.id);
  // Single: only a real change writes.
  await call('Alice', 'PATCH', `/clients/${lead._id}`, { status: 'active' });
  await call('Alice', 'PATCH', `/clients/${lead._id}`, { status: 'active', industry: 'Retail' });
  const single = await changes(lead._id);
  assert.equal(single.length, 1);
  assert.deepEqual([single[0].from, single[0].to, String(single[0].byId)], ['lead', 'active', accounts.Alice.id]);
  // Bulk.
  const other = await make('Alice', { name: 'Status Bulk' });
  await call('Alice', 'POST', '/clients/bulk', { ids: [lead._id, other._id], status: 'churned' });
  assert.deepEqual((await changes(lead._id)).map((c) => c.to), ['active', 'churned']);
  assert.deepEqual((await changes(other._id)).map((c) => [c.from, c.to]), [['lead', 'churned']]);
  // Import: a non-lead status writes from: null, a lead writes nothing.
  const imported = await call('Alice', 'POST', '/clients/import', { rows: [{ name: 'Status Imp Active', status: 'active' }, { name: 'Status Imp Lead' }] });
  assert.equal(imported.created, 2);
  const impActive = await Client.findOne({ tenantId: workspace._id, name: 'Status Imp Active' }).lean();
  const impLead = await Client.findOne({ tenantId: workspace._id, name: 'Status Imp Lead' }).lean();
  assert.deepEqual((await changes(impActive._id)).map((c) => [c.from, c.to]), [[null, 'active']]);
  assert.equal((await changes(impLead._id)).length, 0);
  // Merge moves the source's records to the survivor.
  await call('Admin', 'POST', `/clients/${other._id}/merge`, { intoId: born._id });
  assert.equal((await changes(other._id)).length, 0);
  assert.deepEqual((await changes(born._id)).map((c) => c.to), ['active', 'churned']);
  // Purge removes them.
  await call('Admin', 'POST', `/clients/${born._id}/trash`);
  await call('Admin', 'DELETE', `/clients/${born._id}`);
  assert.equal((await changes(born._id)).length, 0);
});
