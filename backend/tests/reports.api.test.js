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
const { Client, ClientDeal, ClientInvoice, ClientStatusChange } = await import('../models/Client.model.js');
const { DateTime } = await import('luxon');
const { register } = await import('../services/reports/catalog.js');
const { signAccessToken } = await import('../utils/jwt.js');

const accounts = {};
let workspace;
let sales;
let server;
let base;

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([Client, ClientDeal, ClientInvoice, ClientStatusChange, Tenant, User].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-reports-test' });
  const external = await Tenant.create({ name: 'Other', slug: 'other-reports-test' });
  const empty = await Tenant.create({ name: 'Empty', slug: 'empty-reports-test' });
  sales = await Tenant.create({ name: 'Sales', slug: 'sales-reports-test' });
  for (const [name, role, tenant] of [['Alice', 'manager', workspace], ['Bob', 'user', workspace], ['Admin', 'admin', workspace],
    ['Outsider', 'admin', external], ['Newbie', 'admin', empty], ['SalesMgr', 'manager', sales], ['SalesUser', 'user', sales]]) {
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
    currencyPath: 'currency',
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

// ---- Task 2: engine rulings, sales datasets and client lifecycle ----
const DAY = 86_400_000;
const ago = (ms) => new Date(Date.now() - ms);
let invoiceSeq = 0;
const invoice = (client, extra = {}) => ClientInvoice.create({
  tenantId: sales._id, clientId: client._id, number: `S-${++invoiceSeq}`, issueDate: ago(DAY), dueDate: new Date(Date.now() + 30 * DAY),
  items: [{ description: 'Work', quantity: 1, unitPrice: 100 }], status: 'sent', currency: 'USD', ...extra,
});
const salesQuery = (actor, dataset, measure, body = {}, status = 200) => call(actor, 'POST', '/reports/query', { dataset, measure, range: { preset: 'last90' }, ...body }, status);
let acme;
let globex;

test('register refuses a money measure without a currencyPath, and specials are exempt', () => {
  const base = { key: 'bad-money', label: 'Bad', module: 'clients', kind: 'dataset', source: async () => ({}), dateFields: ['createdAt'], dimensions: {} };
  assert.throws(() => register({ ...base, measures: { total: { label: 'T', op: 'sum', path: 'x', money: true } } }), /currencyPath/);
  register({ ...base, key: 'ok-special', kind: 'special', run: async () => ({}), measures: { total: { label: 'T', money: true } } });
});

test('zone must be a real IANA name', async () => {
  for (const zone of ['local', 'system', 'UTC+3']) await query('Alice', { zone }, 422);
  await query('Alice', { zone: 'Asia/Manila' });
});

test('a range of exactly 400 days passes and 401 is refused', async () => {
  const to = DateTime.utc().toISODate();
  await query('Alice', { range: { from: DateTime.utc().minus({ days: 399 }).toISODate(), to } });
  await query('Alice', { range: { from: DateTime.utc().minus({ days: 400 }).toISODate(), to } }, 422);
});

test('mixed currencies are never summed, and the largest currency leads', async () => {
  acme = await Client.create({ tenantId: sales._id, name: 'Acme Co', status: 'active', ownerId: accounts.SalesMgr.id, source: 'referral' });
  globex = await Client.create({ tenantId: sales._id, name: 'Globex', status: 'active' });
  await invoice(acme, { currency: 'USD' });
  await invoice(globex, { currency: 'EUR', items: [{ description: 'Work', quantity: 1, unitPrice: 50 }] });
  await invoice(globex, { currency: 'USD', status: 'void', items: [{ description: 'Void', quantity: 1, unitPrice: 999 }] });
  const data = await salesQuery('SalesMgr', 'invoices', 'total', { filters: { status: 'sent' } });
  assert.deepEqual(data.totals.byCurrency, { USD: 100, EUR: 50 });
  assert.equal(data.totals.value, 100);
  assert.deepEqual(data.meta.currencies, ['USD', 'EUR']);
  assert.deepEqual(data.rows.map((r) => [r.currency, r.value]).sort(), [['EUR', 50], ['USD', 100]]);
  assert.ok(data.rows.every((r) => r.value !== 150));
  const count = await salesQuery('SalesMgr', 'invoices', 'count', { groupBy: ['status'] });
  assert.equal(count.rows.find((r) => r.keys.status.value === 'void').value, 1);
});

test('invoice totals follow invoiceTotals: lines rounded to cents, tax and discount applied', async () => {
  const client = await Client.create({ tenantId: sales._id, name: 'Rounding Ltd' });
  await invoice(client, {
    currency: 'CHF', discount: 1, items: [{ description: 'A', quantity: 3, unitPrice: 0.335, taxRate: 10 }, { description: 'B', quantity: 1, unitPrice: 1.005 }],
  });
  const data = await salesQuery('SalesMgr', 'invoices', 'total', { filters: { currency: 'CHF' } });
  const { invoiceTotals } = await import('../services/clients/money.js');
  const expected = invoiceTotals({ discount: 1, items: [{ quantity: 3, unitPrice: 0.335, taxRate: 10 }, { quantity: 1, unitPrice: 1.005 }] }).total;
  assert.equal(data.totals.value, expected);
});

test('compare: previous returns the previous value and the change', async () => {
  const day = (n) => DateTime.utc().minus({ days: n });
  await invoice(acme, { currency: 'GBP', issueDate: day(3).toJSDate(), items: [{ description: 'Now', quantity: 1, unitPrice: 200 }] });
  await invoice(acme, { currency: 'GBP', issueDate: day(13).toJSDate(), items: [{ description: 'Before', quantity: 1, unitPrice: 100 }] });
  const data = await salesQuery('SalesMgr', 'invoices', 'total', {
    range: { from: day(9).toISODate(), to: day(0).toISODate() }, compare: 'previous', filters: { currency: 'GBP' },
  });
  assert.equal(data.totals.value, 200);
  assert.equal(data.previousTotals.value, 100);
  assert.equal(data.totals.change, 100);
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].previous, 100);
  assert.equal(data.rows[0].change, 100);
});

test('a payment at 23:30 UTC on 31 March lands in April for Asia/Manila (and March for UTC)', async () => {
  const client = await Client.create({ tenantId: sales._id, name: 'Manila Trading' });
  await invoice(client, {
    currency: 'JPY', issueDate: new Date('2026-03-01T00:00:00Z'), status: 'paid',
    payments: [{ amount: 100, paidAt: new Date('2026-03-31T23:30:00Z'), method: 'card' }],
  });
  const body = { range: { from: '2026-03-01', to: '2026-05-31' }, interval: 'month', filters: { currency: 'JPY' } };
  const manila = await salesQuery('SalesMgr', 'payments', 'amount', { ...body, zone: 'Asia/Manila' });
  const value = (data, key) => data.rows.find((r) => r.keys.date.value === key)?.value;
  assert.equal(value(manila, '2026-04-01'), 100);
  assert.equal(value(manila, '2026-03-01'), 0);
  const utc = await salesQuery('SalesMgr', 'payments', 'amount', body);
  assert.equal(value(utc, '2026-03-01'), 100);
  assert.equal(value(utc, '2026-04-01'), 0);
});

test('payments leave out void invoices', async () => {
  const client = await Client.create({ tenantId: sales._id, name: 'Voided Inc' });
  await invoice(client, { currency: 'AUD', status: 'void', payments: [{ amount: 70, paidAt: ago(DAY) }] });
  await invoice(client, { currency: 'AUD', status: 'paid', payments: [{ amount: 30, paidAt: ago(DAY), method: 'cash' }] });
  const data = await salesQuery('SalesMgr', 'payments', 'amount', { groupBy: ['method'], filters: { currency: 'AUD' } });
  assert.equal(data.totals.value, 30);
  assert.equal(data.rows.length, 1);
});

test('money datasets and specials are denied to role user; lifecycle and health are not', async () => {
  for (const [dataset, measure] of [['deals', 'count'], ['invoices', 'count'], ['payments', 'amount'], ['pipelineFunnel', 'count'], ['forecast', 'count'], ['invoiceAgeing', 'count'], ['revenueSummary', 'count']]) {
    const denied = await raw('SalesUser', 'POST', '/reports/query', { dataset, measure, range: { preset: 'last90' } });
    assert.equal(denied.status, 403, dataset);
    assert.equal(denied.body.message, 'You don’t have access to money figures.');
  }
  await salesQuery('Bob', 'clientLifecycle', 'count');
  await salesQuery('Bob', 'clientHealth', 'count');
  const catalog = await call('SalesUser', 'GET', '/reports/catalog');
  assert.ok(!catalog.datasets.some((d) => ['deals', 'invoices', 'payments'].includes(d.key)));
});

test('invoice ageing: due 24h ago is 1-30, due 23h ago is still current; per currency', async () => {
  const client = await Client.create({ tenantId: sales._id, name: 'Ageing Co' });
  const cur = 'NZD';
  const due = (ms) => ({ currency: cur, dueDate: ago(ms) });
  await invoice(client, due(DAY));
  await invoice(client, due(23 * 3_600_000));
  await invoice(client, due(45 * DAY));
  await invoice(client, due(120 * DAY));
  await invoice(client, { ...due(DAY), status: 'paid', payments: [{ amount: 100, paidAt: ago(DAY) }] });
  await invoice(client, { ...due(DAY), status: 'draft' });
  await invoice(client, { currency: cur, dueDate: ago(70 * DAY), items: [{ description: 'Part', quantity: 1, unitPrice: 100 }], payments: [{ amount: 40, paidAt: ago(2 * DAY) }] });
  const data = await salesQuery('SalesMgr', 'invoiceAgeing', 'balance', { filters: { currency: cur } });
  const bucket = (key) => data.rows.find((r) => r.bucket === key);
  assert.deepEqual(data.rows.map((r) => r.bucket), ['current', '1-30', '31-60', '61-90', '90+']);
  assert.equal(bucket('current').value, 100);
  assert.equal(bucket('1-30').value, 100);
  assert.equal(bucket('31-60').value, 100);
  assert.equal(bucket('61-90').value, 60);
  assert.equal(bucket('90+').value, 100);
  assert.equal(bucket('1-30').drill, `/clients/invoices?ageing=1-30&currency=${cur}`);
  assert.equal(data.totals.value, 460);
  const all = await salesQuery('SalesMgr', 'invoiceAgeing', 'balance');
  assert.ok(all.meta.currencies.includes('NZD') && all.meta.currencies.includes('USD'));
  assert.ok(all.rows.every((r) => Object.keys(r.values).every((c) => all.meta.currencies.includes(c))));
});

test('deals: grouped by stage, owner and the client’s source; trashed clients drop out', async () => {
  const deal = (client, extra) => ClientDeal.create({ tenantId: sales._id, clientId: client._id, title: 'D', value: 1000, currency: 'USD', ...extra });
  await deal(acme, { stage: 'proposal', ownerId: accounts.SalesMgr.id });
  await deal(acme, { stage: 'proposal', value: 500, ownerId: accounts.SalesMgr.id });
  await deal(globex, { stage: 'lead', currency: 'EUR', value: 300 });
  const trashed = await Client.create({ tenantId: sales._id, name: 'Trashed', deletedAt: new Date() });
  await deal(trashed, { stage: 'proposal', value: 7777 });
  const byStage = await salesQuery('SalesMgr', 'deals', 'value', { groupBy: ['stage'], filters: { currency: 'USD' } });
  assert.equal(byStage.rows.find((r) => r.keys.stage.value === 'proposal').value, 1500);
  assert.equal(byStage.rows.find((r) => r.keys.stage.value === 'proposal').drill, '/clients/pipeline?stage=proposal');
  const bySource = await salesQuery('SalesMgr', 'deals', 'count', { groupBy: ['source'] });
  assert.equal(bySource.rows.find((r) => r.keys.source.value === 'referral').value, 2);
  const avg = await salesQuery('SalesMgr', 'deals', 'avgValue', { filters: { currency: 'USD' } });
  assert.equal(avg.totals.value, 750);
});

test('pipeline funnel: win rate is null when nothing closed; then counts and rates fill in', async () => {
  const open = await salesQuery('SalesMgr', 'pipelineFunnel', 'count');
  assert.equal(open.totals.winRate, null);
  assert.deepEqual(open.rows.map((r) => r.stage), ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost']);
  assert.equal(open.rows[0].count, 1);
  assert.equal(open.rows[0].conversion, 100);
  const deal = (extra) => ClientDeal.create({ tenantId: sales._id, clientId: acme._id, title: 'Closed', value: 400, currency: 'USD', ...extra });
  await deal({ stage: 'won', createdAt: ago(10 * DAY), closedAt: ago(DAY) });
  await deal({ stage: 'won', createdAt: ago(20 * DAY), closedAt: ago(DAY), value: 600 });
  await deal({ stage: 'lost', closedAt: ago(DAY), lostReason: 'Price' });
  await deal({ stage: 'lost', closedAt: ago(DAY) });
  await deal({ stage: 'lost', closedAt: ago(DAY), lostReason: 'Price' });
  const data = await salesQuery('SalesMgr', 'pipelineFunnel', 'count', { filters: { currency: 'USD' } });
  assert.equal(data.totals.winRate, 40);
  assert.equal(data.totals.avgCycleDays, 14);
  assert.equal(data.totals.avgDealValue, 500);
  assert.deepEqual(data.lostReasons, [{ reason: 'Price', count: 2 }, { reason: 'No reason given', count: 1 }]);
  const won = data.rows.find((r) => r.stage === 'won');
  assert.equal(won.count, 2);
  assert.equal(won.drill, '/clients/pipeline?stage=won');
});

test('forecast: weighted per deal by expected month, “No date” row, won and lost left out', async () => {
  const next = DateTime.utc().plus({ months: 1 });
  const deal = (extra) => ClientDeal.create({ tenantId: sales._id, clientId: globex._id, title: 'F', currency: 'SEK', value: 333, ...extra });
  await deal({ stage: 'qualified', expectedCloseAt: next.set({ day: 10 }).toJSDate() });
  await deal({ stage: 'negotiation', probability: 90, expectedCloseAt: next.set({ day: 12 }).toJSDate() });
  await deal({ stage: 'proposal' });
  await deal({ stage: 'won', expectedCloseAt: next.toJSDate() });
  const data = await salesQuery('SalesMgr', 'forecast', 'weighted', { filters: { currency: 'SEK' } });
  assert.equal(data.rows.length, 7);
  const month = data.rows.find((r) => r.month === next.startOf('month').toISODate());
  assert.equal(month.value, Math.round((333 * 25 / 100 + 333 * 90 / 100) * 100) / 100);
  assert.equal(month.count, 2);
  const none = data.rows.at(-1);
  assert.equal(none.label, 'No date');
  assert.equal(none.month, null);
  assert.equal(none.value, 166.5);
  assert.equal(data.totals.value, Math.round((166.5 + month.value) * 100) / 100);
});

test('revenue summary: invoiced, collected, outstanding, days to pay and top clients per currency', async () => {
  const client = await Client.create({ tenantId: sales._id, name: 'Revenue Corp' });
  await invoice(client, { currency: 'CAD', issueDate: ago(12 * DAY), items: [{ description: 'A', quantity: 1, unitPrice: 1000 }], status: 'paid', payments: [{ amount: 1000, paidAt: ago(2 * DAY) }] });
  await invoice(client, { currency: 'CAD', issueDate: ago(3 * DAY), items: [{ description: 'B', quantity: 1, unitPrice: 500 }] });
  await invoice(client, { currency: 'CAD', status: 'draft', issueDate: ago(DAY), items: [{ description: 'C', quantity: 1, unitPrice: 9999 }] });
  const data = await salesQuery('SalesMgr', 'revenueSummary', 'invoiced', { interval: 'month', filters: { currency: 'CAD' } });
  assert.equal(data.totals.invoiced, 1500);
  assert.equal(data.totals.collected, 1000);
  assert.equal(data.totals.outstanding, 500);
  assert.equal(data.totals.avgDaysToPay, 10);
  assert.equal(data.meta.currency, 'CAD');
  assert.equal(data.rows.reduce((n, r) => n + r.invoiced, 0), 1500);
  assert.equal(data.rows.at(-1).outstanding, 500);
  assert.deepEqual(data.topClients, [{ client: { id: String(client._id), name: 'Revenue Corp' }, revenue: 1000 }]);
  assert.equal(data.topLifetime[0].revenue, 1000);
  const mixed = await salesQuery('SalesMgr', 'revenueSummary', 'invoiced', { interval: 'month' });
  assert.ok(mixed.meta.currencies.length > 1);
  assert.ok(mixed.rows.every((r) => r.byCurrency && typeof r.byCurrency === 'object'));
});

test('client lifecycle counts new, churned and reactivated per interval and reports where history starts', async () => {
  const client = await Client.create({ tenantId: sales._id, name: 'Lifecycle Co', status: 'active' });
  const change = (from, to, extra = {}) => ClientStatusChange.create({ tenantId: sales._id, clientId: client._id, from, to, at: ago(DAY), byId: accounts.SalesMgr.id, ...extra });
  await change('active', 'churned');
  await change('churned', 'active');
  await change('active', 'inactive');
  await change('inactive', 'active');
  await ClientStatusChange.create({ tenantId: sales._id, clientId: new mongoose.Types.ObjectId(), from: 'active', to: 'churned', at: ago(DAY) });
  const trashed = await Client.create({ tenantId: sales._id, name: 'Gone Lifecycle', deletedAt: new Date() });
  await ClientStatusChange.create({ tenantId: sales._id, clientId: trashed._id, from: 'active', to: 'churned', at: ago(DAY) });
  const early = await ClientStatusChange.create({ tenantId: sales._id, clientId: client._id, from: null, to: 'active', at: new Date('2026-01-05T00:00:00Z') });
  const data = await salesQuery('SalesUser', 'clientLifecycle', 'net', { interval: 'month' });
  assert.equal(data.totals.churned, 1);
  assert.equal(data.totals.reactivated, 2);
  assert.ok(data.totals.new >= 5);
  assert.equal(data.totals.net, data.totals.new - 1);
  assert.equal(data.rows.reduce((n, r) => n + r.churned, 0), 1);
  assert.equal(data.rows.every((r) => r.net === r.new - r.churned && r.keys.date), true);
  assert.equal(new Date(data.meta.historyStart).toISOString(), early.at.toISOString());
  const none = await salesQuery('Newbie', 'clientLifecycle', 'net', { interval: 'month' });
  assert.equal(none.meta.historyStart, null);
  assert.deepEqual([none.totals.churned, none.totals.reactivated], [0, 0]);
});

test('client health: bands, at-risk list and the no-contact list', async () => {
  const quiet = await Client.create({ tenantId: sales._id, name: 'Quiet Co', status: 'active', lastContactAt: ago(15 * DAY), ownerId: accounts.SalesMgr.id });
  const fresh = await Client.create({ tenantId: sales._id, name: 'Fresh Co', status: 'active', lastContactAt: ago(2 * DAY) });
  const never = await Client.create({ tenantId: sales._id, name: 'Never Co', status: 'lead' });
  const risky = await Client.create({ tenantId: sales._id, name: 'Risky Co', status: 'active', sentiment: 'at_risk', lastContactAt: ago(200 * DAY) });
  await invoice(risky, { dueDate: ago(40 * DAY), currency: 'USD' });
  const names = (list) => list.map((r) => r.client.name);
  const d14 = await salesQuery('SalesMgr', 'clientHealth', 'count', { filters: { noContactDays: 14 } });
  assert.ok(names(d14.noContact).includes(quiet.name));
  assert.ok(!names(d14.noContact).includes(fresh.name));
  const neverRow = d14.noContact.find((r) => r.client.name === never.name);
  assert.equal(neverRow.lastContactAt, null);
  assert.equal(neverRow.days, null);
  assert.equal(d14.noContact.find((r) => r.client.name === quiet.name).days, 15);
  const d30 = await salesQuery('SalesMgr', 'clientHealth', 'count');
  assert.ok(!names(d30.noContact).includes(quiet.name));
  assert.ok(names(d30.noContact).includes(risky.name));
  const total = d30.bands.healthy + d30.bands.attention + d30.bands.risk;
  assert.ok(total >= 4);
  assert.ok(d30.atRisk.length <= 20 && names(d30.atRisk).includes(risky.name));
  assert.equal(d30.atRisk.find((r) => r.client.name === risky.name).ownerName, null);
  assert.equal(d30.atRisk.find((r) => r.client.name === risky.name).client.id, String(risky._id));
  const asUser = await salesQuery('SalesUser', 'clientHealth', 'count');
  assert.ok(asUser.bands.healthy + asUser.bands.attention + asUser.bands.risk >= 4);
  assert.ok(!JSON.stringify(asUser).includes('overdue'));
});
