import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_reports_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { Client } = await import('../models/Client.model.js');
const { register } = await import('../services/reports/catalog.js');
const { signAccessToken } = await import('../utils/jwt.js');

const accounts = {};
let workspace;
let server;
let base;

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([Client, Tenant, User].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-reports-test' });
  const external = await Tenant.create({ name: 'Other', slug: 'other-reports-test' });
  const empty = await Tenant.create({ name: 'Empty', slug: 'empty-reports-test' });
  for (const [name, role, tenant] of [['Alice', 'manager', workspace], ['Bob', 'user', workspace], ['Admin', 'admin', workspace],
    ['Outsider', 'admin', external], ['Newbie', 'admin', empty]]) {
    const account = await User.create({ name, role, tenantId: tenant._id, email: `${name.toLowerCase()}@reports.test`, passwordHash: 'unused' });
    accounts[name] = { id: String(account._id), tenantId: tenant._id, token: signAccessToken({ userId: account._id, role, tenantId: tenant._id, name }) };
  }
  // A test-only money dataset: nothing like it exists in production code yet.
  register({
    key: 'test-money',
    label: 'Test money',
    module: 'clients',
    kind: 'dataset',
    money: true,
    source: async (user) => ({ model: Client, match: { tenantId: user.tenantId, deletedAt: null } }),
    dateFields: ['createdAt'],
    defaultDateField: 'createdAt',
    dimensions: {},
    measures: { total: { label: 'Total', op: 'count', money: true, format: 'money' } },
    filters: [],
  });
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
const query = (actor, body, status = 200) => call(actor, 'POST', '/reports/query', { dataset: 'clients', measure: 'count', range: { preset: 'last90' }, ...body }, status);
const seed = (tenant, name, extra = {}) => Client.create({ tenantId: tenant, name, ...extra });
const rowOf = (data, dim, value) => data.rows.find((r) => r.keys[dim].value === value);

test('requires sign-in and validates the body', async () => {
  await call(null, 'POST', '/reports/query', {}, 401);
  await call(null, 'GET', '/reports/catalog', undefined, 401);
  const invalid = await raw('Alice', 'POST', '/reports/query', { dataset: 'clients' });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.message, 'Validation failed');
});

test('an empty workspace answers with no rows and a zero total', async () => {
  const data = await query('Newbie', { groupBy: ['status'] });
  assert.deepEqual(data.rows, []);
  assert.equal(data.totals.value, 0);
  assert.equal(data.truncated, false);
  const series = await query('Newbie', { interval: 'month', range: { preset: 'last90' }, compare: 'previous' });
  assert.ok(series.rows.length >= 3 && series.rows.every((r) => r.value === 0 && r.change === null));
});

test('the catalog hides money from role user and lists tabs by role', async () => {
  const bob = await call('Bob', 'GET', '/reports/catalog');
  assert.equal(bob.seesMoney, false);
  assert.ok(bob.datasets.some((d) => d.key === 'clients'));
  assert.ok(!bob.datasets.some((d) => d.key === 'test-money'));
  assert.ok(bob.datasets.every((d) => d.measures.every((m) => !m.money)));
  assert.ok(!bob.tabs.includes('revenue') && !bob.tabs.includes('messaging') && bob.tabs.includes('clients'));
  const alice = await call('Alice', 'GET', '/reports/catalog');
  assert.equal(alice.seesMoney, true);
  assert.ok(alice.datasets.some((d) => d.key === 'test-money'));
  assert.ok(alice.tabs.includes('revenue') && !alice.tabs.includes('activity'));
  const admin = await call('Admin', 'GET', '/reports/catalog');
  assert.ok(admin.tabs.includes('messaging') && admin.tabs.includes('activity'));
});

test('role user querying money gets 403 with the money message; others get through', async () => {
  const denied = await raw('Bob', 'POST', '/reports/query', { dataset: 'test-money', measure: 'total', range: { preset: 'last90' } });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.message, 'You don’t have access to money figures.');
  await call('Alice', 'POST', '/reports/query', { dataset: 'test-money', measure: 'total', range: { preset: 'last90' } });
});

test('grouping counts the workspace’s clients and never another workspace’s', async () => {
  const alice = accounts.Alice.id;
  await seed(workspace._id, 'Acme A', { status: 'active', tier: 'strategic', ownerId: alice, tags: ['vip'] });
  await seed(workspace._id, 'Acme B', { status: 'active', ownerId: alice });
  await seed(workspace._id, 'Acme C', { status: 'lead' });
  await seed(workspace._id, 'Acme Gone', { status: 'lead', deletedAt: new Date() });
  await seed(accounts.Outsider.tenantId, 'Elsewhere', { status: 'active' });
  for (const actor of ['Alice', 'Bob']) {
    const data = await query(actor, { groupBy: ['status'] });
    assert.equal(rowOf(data, 'status', 'active').value, 2);
    assert.equal(rowOf(data, 'status', 'active').keys.status.label, 'Active');
    assert.equal(rowOf(data, 'status', 'lead').value, 1);
    assert.equal(data.totals.value, 3);
    assert.equal(rowOf(data, 'status', 'active').drill, '/clients?status=active');
  }
  const tier = await query('Alice', { groupBy: ['tier'], filters: { owner: alice } });
  assert.equal(tier.totals.value, 2);
  assert.equal(rowOf(tier, 'tier', 'strategic').drill, `/clients?tier=strategic&owner=${alice}`);
});

test('an owner who no longer exists is a “Former account”; no owner is “Unassigned”', async () => {
  const gone = new mongoose.Types.ObjectId();
  await seed(workspace._id, 'Orphan', { status: 'inactive', ownerId: gone });
  const data = await query('Alice', { groupBy: ['owner'] });
  assert.equal(rowOf(data, 'owner', accounts.Alice.id).keys.owner.label, 'Alice');
  assert.equal(rowOf(data, 'owner', String(gone)).keys.owner.label, 'Former account');
  assert.equal(rowOf(data, 'owner', null).keys.owner.label, 'Unassigned');
});

test('time series fill empty buckets and compare with the previous span', async () => {
  const data = await query('Alice', { interval: 'month', range: { preset: 'last90' }, compare: 'previous' });
  assert.ok(data.rows.length >= 3);
  assert.equal(data.rows.reduce((sum, r) => sum + r.value, 0), data.totals.value);
  assert.equal(data.previousTotals.value, 0);
  assert.equal(data.totals.change, null);
  assert.ok(data.rows.every((r) => r.previous === 0 && r.change === null));
});

test('more than 50 groups become the top 50 plus Other', async () => {
  const tags = Array.from({ length: 60 }, (_, i) => `tag-${String(i).padStart(2, '0')}`);
  await seed(accounts.Newbie.tenantId, 'Taggy', { tags });
  const data = await query('Newbie', { groupBy: ['tag'] });
  assert.equal(data.rows.length, 51);
  assert.equal(data.truncated, true);
  const other = data.rows.at(-1);
  assert.equal(other.keys.tag.value, '__other');
  assert.equal(other.keys.tag.label, 'Other');
  assert.equal(other.value, 10);
  assert.equal(other.drill, '/clients');
});

test('unknown dataset is 404, bad measure or dimension or range is 422, role gating is 403', async () => {
  await query('Alice', { dataset: 'nope' }, 404);
  await query('Alice', { measure: 'bogus' }, 422);
  await query('Alice', { groupBy: ['bogus'] }, 422);
  await query('Alice', { range: { from: '2024-01-01', to: '2026-02-05' } }, 422);
  await query('Alice', { zone: 'Not/AZone' }, 422);
  register({ key: 'test-admin', label: 'Admin only', module: 'admin', kind: 'special', roles: ['admin', 'superadmin'], dateFields: [], run: async () => ({ rows: [] }) });
  await query('Alice', { dataset: 'test-admin' }, 403);
  await query('Admin', { dataset: 'test-admin' });
});
