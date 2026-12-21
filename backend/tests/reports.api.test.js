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
const { default: Project } = await import('../models/Project.model.js');
const { Team, TeamMember, TeamTask } = await import('../models/Team.model.js');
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
const alice0Has = (cat) => cat.datasets.find((d) => d.key === 'projects').measures.some((m) => m.key === 'budget' && m.money);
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
  const bobProjects = bob.datasets.find((d) => d.key === 'projects');
  assert.deepEqual(bobProjects.measures.map((m) => m.key), ['count']);
  assert.ok(alice0Has(await call('Alice', 'GET', '/reports/catalog')));
  assert.ok(!bob.tabs.includes('revenue') && !bob.tabs.includes('messaging') && bob.tabs.includes('clients'));
  const alice = await call('Alice', 'GET', '/reports/catalog');
  assert.equal(alice.seesMoney, true);
  assert.ok(alice.datasets.some((d) => d.key === 'test-money'));
  // A whole money report says so (the share dialog warns by it); one that only has a money measure does not.
  assert.equal(alice.datasets.find((d) => d.key === 'test-money').money, true);
  assert.equal(alice.datasets.find((d) => d.key === 'clients').money, false);
  assert.ok(alice.tabs.includes('revenue') && !alice.tabs.includes('activity'));
  const admin = await call('Admin', 'GET', '/reports/catalog');
  assert.ok(admin.tabs.includes('messaging') && admin.tabs.includes('activity'));
});

test('the catalog lists each entry’s filters, only ones the engine applies, and no money filters for role user', async () => {
  const { getEntry } = await import('../services/reports/catalog.js');
  const admin = await call('Admin', 'GET', '/reports/catalog');
  const by = (key) => Object.fromEntries(admin.datasets.find((d) => d.key === key).filters.map((f) => [f.key, f]));
  const deals = by('deals');
  assert.equal(deals.stage.kind, 'enum');
  assert.ok(deals.stage.options.some((o) => o.value === 'won' && o.label === 'Won'));
  assert.deepEqual([deals.owner.kind, deals.owner.ref, deals.client.ref], ['reference', 'User', 'Client']);
  assert.equal(deals.currency.moneyOnly, true);
  assert.equal(by('invoices').currency.moneyOnly, undefined, 'currency is a real dimension on invoices');
  assert.deepEqual([by('projects').overdue.kind, by('projects').client.kind], ['flag', 'reference']);
  assert.equal(by('teamTasks').assignee.ref, 'User');
  assert.deepEqual(by('clientHealth').noContactDays.options.map((o) => o.value), ['14', '30', '60', '90']);
  assert.equal(by('clients').tag.kind, 'text');
  assert.ok(by('clientLifecycle').tier.options.length > 0);
  assert.equal(by('messages').conversationType.kind, 'enum');
  // A reference to a document or folder has no picker, so it is not offered.
  assert.equal(by('docActivity').doc, undefined);
  assert.equal(by('documents').folder, undefined);
  assert.deepEqual(Object.keys(by('docActivity')), ['action']);
  for (const dataset of admin.datasets) {
    const entry = getEntry(dataset.key);
    for (const f of dataset.filters) {
      assert.ok(entry.filters.includes(f.key), `${dataset.key}.${f.key} is not a filter the entry declares`);
      assert.ok(f.label && f.kind, `${dataset.key}.${f.key} needs a label and a kind`);
    }
    // A dataset applies a filter through its own dimension, except the ones it reads itself (currency on a money measure).
    if (dataset.kind === 'dataset') for (const f of dataset.filters) assert.ok(dataset.dimensions.some((d) => d.key === f.key) || f.key === 'currency', `${dataset.key}.${f.key} would be ignored`);
  }
  const bob = await call('Bob', 'GET', '/reports/catalog');
  assert.ok(bob.datasets.every((d) => d.filters.every((f) => f.key !== 'currency')), 'no money-only filters for role user');
  // The rule lives in filtersOf itself, so an entry that is not marked money still loses its money-only filter.
  const { filtersOf } = await import('../services/reports/catalog.js');
  const plain = { kind: 'dataset', filters: ['currency'], dimensions: {}, measures: { total: { label: 'T', money: true } }, filterMeta: {} };
  assert.deepEqual(filtersOf(plain, false), []);
  assert.deepEqual(filtersOf(plain, true).map((f) => f.key), ['currency']);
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
    assert.match(rowOf(data, 'status', 'active').drill, /^\/clients\?status=active&createdFrom=[\d-]+&createdTo=[\d-]+&zone=UTC$/);
  }
  const tier = await query('Alice', { groupBy: ['tier'], filters: { owner: alice } });
  assert.equal(tier.totals.value, 2);
  assert.ok(rowOf(tier, 'tier', 'strategic').drill.startsWith(`/clients?tier=strategic&owner=${alice}&createdFrom=`));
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
  assert.equal(other.value, 1, 'one client with ten small tags is one client');
  assert.match(other.drill, /^\/clients\?created.*&miss=group$/);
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
  assert.match(byStage.rows.find((r) => r.keys.stage.value === 'proposal').drill, /^\/clients\/pipeline\?stage=proposal&currency=USD&createdFrom=/);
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
  assert.deepEqual(data.lostReasons.map(({ drill, ...r }) => r), [{ reason: 'Price', count: 2 }, { reason: 'No reason given', count: 1 }]);
  const won = data.rows.find((r) => r.stage === 'won');
  assert.equal(won.count, 2);
  assert.match(won.drill, /^\/clients\/pipeline\?stage=won&currency=USD&createdFrom=/); // counted in USD, so opened in USD
});

test('forecast: weighted per deal by expected month, “No date” row, won and lost left out', async () => {
  const next = DateTime.utc().plus({ months: 1 });
  const deal = (extra) => ClientDeal.create({ tenantId: sales._id, clientId: globex._id, title: 'F', currency: 'SEK', value: 333, ...extra });
  await deal({ stage: 'qualified', expectedCloseAt: next.set({ day: 10 }).toJSDate() });
  await deal({ stage: 'negotiation', probability: 90, expectedCloseAt: next.set({ day: 12 }).toJSDate() });
  await deal({ stage: 'proposal' });
  await deal({ stage: 'won', expectedCloseAt: next.toJSDate() });
  // Open, but its month has gone by: still in the forecast, in a row of its own.
  await deal({ stage: 'proposal', value: 200, expectedCloseAt: next.minus({ months: 3 }).toJSDate() });
  const data = await salesQuery('SalesMgr', 'forecast', 'weighted', { filters: { currency: 'SEK' } });
  assert.equal(data.rows.length, 8);
  assert.deepEqual([data.rows[0].label, data.rows[0].value, data.rows[0].count], ['Past due', 100, 1]);
  assert.match(data.rows[0].drill, /outcome=open/);
  const month = data.rows.find((r) => r.month === next.startOf('month').toISODate());
  assert.equal(month.value, Math.round((333 * 25 / 100 + 333 * 90 / 100) * 100) / 100);
  assert.equal(month.count, 2);
  const none = data.rows.at(-1);
  assert.equal(none.label, 'No date');
  assert.equal(none.month, null);
  assert.equal(none.value, 166.5);
  assert.equal(data.totals.value, Math.round((100 + 166.5 + month.value) * 100) / 100);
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

// ---- projects, teams and calendar ----
const project = (extra = {}) => Project.create({ tenantId: workspace._id, title: 'P', createdBy: accounts.Alice.id, ...extra });
const work = (actor, dataset, measure, body = {}, status = 200) => call(actor, 'POST', '/reports/query', { dataset, measure, range: { preset: 'last90' }, ...body }, status);

test('projects: role user sees only their own, grouped and with drill links', async () => {
  await project({ title: 'Alice 1', status: 'active', category: 'design' });
  await project({ title: 'Alice 2', status: 'archived', category: 'design' });
  await project({ title: 'Bob 1', status: 'active', category: 'research', createdBy: accounts.Bob.id });
  await project({ title: 'Trashed', deleted: true, createdBy: accounts.Bob.id });
  const bob = await work('Bob', 'projects', 'count', { groupBy: ['status'] });
  assert.equal(bob.totals.value, 1);
  assert.equal(rowOf(bob, 'status', 'active').value, 1);
  assert.match(rowOf(bob, 'status', 'active').drill, /^\/projects\?status=active&createdFrom=/);
  const alice = await work('Alice', 'projects', 'count', { groupBy: ['category'] });
  assert.equal(alice.totals.value, 3);
  assert.equal(rowOf(alice, 'category', 'design').value, 2);
  const byOwner = await work('Alice', 'projects', 'count', { groupBy: ['owner'] });
  assert.equal(byOwner.rows.find((r) => r.keys.owner.label === 'Bob').value, 1);
  const denied = await raw('Bob', 'POST', '/reports/query', { dataset: 'projects', measure: 'budget', range: { preset: 'last90' } });
  assert.equal(denied.status, 403);
});

test('projects: overdue means not completed and past due; completed late is not overdue', async () => {
  const owner = accounts.Alice.id;
  await project({ title: 'Late', dueDate: ago(5 * DAY), createdBy: owner });
  await project({ title: 'Finished late', dueDate: ago(5 * DAY), completedAt: ago(DAY), createdBy: owner });
  await project({ title: 'Future', dueDate: new Date(Date.now() + 5 * DAY), createdBy: owner });
  const data = await work('Alice', 'projects', 'count', { groupBy: ['overdue'], dateField: 'dueDate' });
  assert.equal(rowOf(data, 'overdue', true)?.value, 1);
  assert.match(rowOf(data, 'overdue', true).drill, /^\/projects\?overdue=1&dueFrom=\d{4}-\d{2}-\d{2}&dueTo=\d{4}-\d{2}-\d{2}&zone=UTC$/);
  assert.equal(rowOf(data, 'overdue', false)?.value, 1); // “Future” is due after the range ends
  const only = await work('Alice', 'projects', 'count', { filters: { overdue: true }, dateField: 'dueDate' });
  assert.equal(only.totals.value, 1);
});

test('projects: budget and spent split by the linked client’s currency, defaulting to USD', async () => {
  const eur = await Client.create({ tenantId: workspace._id, name: 'Euro Client', currency: 'EUR' });
  await project({ title: 'EUR job', clientId: eur._id, budget: 1000, spent: 400 });
  await project({ title: 'No client', client: 'Walk-in Ltd', budget: 300, spent: 100 });
  const data = await work('Alice', 'projects', 'budget');
  const rows = data.rows.filter((r) => r.currency);
  assert.ok(rows.find((r) => r.currency === 'EUR' && r.value === 1000));
  assert.ok(rows.find((r) => r.currency === 'USD' && r.value === 300));
  assert.ok(data.meta.currencies.includes('EUR') && data.meta.currencies.includes('USD'));
  const named = await work('Alice', 'projects', 'count', { groupBy: ['client'] });
  assert.ok(named.rows.find((r) => r.keys.client.label === 'Euro Client'));
  assert.ok(named.rows.find((r) => r.keys.client.label === 'Walk-in Ltd'));
});

test('projectBudget counts only same-currency invoices of the linked client in range', async () => {
  const client = await Client.create({ tenantId: sales._id, name: 'Budget Co', currency: 'EUR' });
  await Project.create({ tenantId: sales._id, title: 'Over', createdBy: accounts.SalesMgr.id, clientId: client._id, budget: 100, spent: 150 });
  await Project.create({ tenantId: sales._id, title: 'Under', createdBy: accounts.SalesMgr.id, clientId: client._id, budget: 1000, spent: 100 });
  await invoice(client, { currency: 'EUR', items: [{ description: 'W', quantity: 2, unitPrice: 100 }] });
  await invoice(client, { currency: 'USD', items: [{ description: 'W', quantity: 1, unitPrice: 999 }] });
  await invoice(client, { currency: 'EUR', issueDate: ago(300 * DAY), items: [{ description: 'Old', quantity: 1, unitPrice: 777 }] });
  await invoice(client, { currency: 'EUR', status: 'draft', items: [{ description: 'Draft', quantity: 1, unitPrice: 555 }] });
  const data = await salesQuery('SalesMgr', 'projectBudget', 'count', { filters: { currency: 'EUR' } });
  const over = data.rows.find((r) => r.project.title === 'Over');
  assert.deepEqual([over.currency, over.budget, over.spent, over.usedPct, over.invoiced, over.overBudget], ['EUR', 100, 150, 150, 200, true]);
  assert.equal(data.rows.find((r) => r.project.title === 'Under').overBudget, false);
  assert.equal(data.rows[0].project.title, 'Over');
  assert.equal(data.meta.currency, 'EUR');
  await salesQuery('SalesUser', 'projectBudget', 'count', {}, 403);
});

test('teamTasks: a private team’s tasks count for its member, not for a non-member', async () => {
  const team = await Team.create({ tenantId: workspace._id, name: 'Secret', nameKey: 'secret', ownerId: accounts.Alice.id, visibility: 'private' });
  const open = await Team.create({ tenantId: workspace._id, name: 'Open', nameKey: 'open', ownerId: accounts.Alice.id, visibility: 'public' });
  await TeamMember.create({ tenantId: workspace._id, teamId: team._id, userId: accounts.Bob.id, role: 'member', joinedAt: ago(DAY), availability: 'limited' });
  const task = (teamId, extra = {}) => TeamTask.create({ tenantId: workspace._id, teamId, title: 'T', createdBy: accounts.Alice.id, ...extra });
  await task(team._id, { assigneeId: accounts.Bob.id });
  await task(team._id, { status: 'blocked', assigneeId: accounts.Bob.id });
  await task(open._id, { assigneeId: accounts.Alice.id });
  await task(team._id, { deletedAt: new Date() });
  const bob = await work('Bob', 'teamTasks', 'count', { groupBy: ['team'] });
  assert.equal(rowOf(bob, 'team', String(team._id)).value, 2);
  assert.ok(rowOf(bob, 'team', String(team._id)).drill.startsWith(`/teams/${team._id}?tab=work&createdFrom=`));
  assert.equal(rowOf(bob, 'team', String(open._id)), undefined);
  const alice = await work('Alice', 'teamTasks', 'count', { groupBy: ['status'] });
  assert.equal(alice.totals.value, 3);
  assert.equal(rowOf(alice, 'status', 'blocked').drill, '/teams?miss=tasks');
  const stranger = await work('Outsider', 'teamTasks', 'count');
  assert.equal(stranger.totals.value, 0);
  const nonMember = await work('Admin', 'teamTasks', 'count');
  assert.equal(nonMember.totals.value, 3);
  const load = await work('Bob', 'teamWorkload', 'count');
  const bobRow = load.rows.find((r) => r.user.id === accounts.Bob.id);
  assert.deepEqual([bobRow.open, bobRow.blocked, bobRow.overdue, bobRow.completed, bobRow.availability], [2, 1, 0, 0, 'limited']);
  assert.ok(!load.rows.some((r) => r.user.id === accounts.Alice.id && r.open > 0));
});

test('teamTasks: a reopened task is not counted as completed, and overdue ignores finished tasks', async () => {
  const team = await Team.create({ tenantId: workspace._id, name: 'Reopen', nameKey: 'reopen', ownerId: accounts.Alice.id, visibility: 'public' });
  const task = (extra) => TeamTask.create({ tenantId: workspace._id, teamId: team._id, title: 'T', createdBy: accounts.Alice.id, assigneeId: accounts.Alice.id, ...extra });
  await task({ status: 'completed', completedAt: ago(2 * DAY) });
  await task({ status: 'todo', completedAt: ago(2 * DAY) });
  await task({ status: 'in_progress', dueAt: ago(DAY) });
  await task({ status: 'completed', completedAt: ago(DAY), dueAt: ago(3 * DAY) });
  const done = await work('Alice', 'teamTasks', 'count', { dateField: 'completedAt', filters: { team: String(team._id) } });
  assert.equal(done.totals.value, 2);
  const over = await work('Alice', 'teamTasks', 'count', { filters: { team: String(team._id), overdue: true } });
  assert.equal(over.totals.value, 1);
  const load = await work('Alice', 'teamWorkload', 'count', { filters: { team: String(team._id) } });
  const row = load.rows.find((r) => r.user.id === accounts.Alice.id);
  assert.deepEqual([row.open, row.overdue, row.completed], [2, 1, 2]);
  const empty = await work('Newbie', 'teamWorkload', 'count');
  assert.deepEqual(empty.rows, []);
});

test('calendar report: managers get the insights payload, role user gets 403', async () => {
  await work('Bob', 'calendar', 'count', {}, 403);
  const data = await work('Alice', 'calendar', 'count', { range: { preset: 'last30' }, compare: 'previous' });
  assert.ok(Array.isArray(data.rows) && data.rows.length >= 4);
  assert.match(data.rows[0].drill, /^\/calendar\?date=\d{4}-\d{2}-\d{2}&view=week&miss=events/);
  assert.equal(data.meta.insights, '/calendar/insights?range=last30');
  assert.equal(typeof data.totals.events, 'number');
  assert.ok(data.meta.perWeekday && data.meta.resources);
  assert.ok(data.previousTotals);
  const admin = await work('Admin', 'calendar', 'count');
  assert.ok(admin.rows.length >= 12);
});

// ---- Task 4: documents, messaging, activity and the overview ----
const { default: DocItem } = await import('../models/DocItem.model.js');
const { default: DocActivity } = await import('../models/DocActivity.model.js');
const { default: DocShareLink } = await import('../models/DocShareLink.model.js');
const { default: Conversation } = await import('../models/Conversation.model.js');
const { default: Message } = await import('../models/Message.model.js');
const { default: MessageReport } = await import('../models/MessageReport.model.js');
const { default: AuditLog } = await import('../models/AuditLog.model.js');

const contentQuery = (actor, dataset, measure, body = {}, status = 200) => call(actor, 'POST', '/reports/query', { dataset, measure, range: { preset: 'last90' }, ...body }, status);
const fileOf = (owner, name, ext, size, extra = {}) => DocItem.create({
  tenantId: workspace._id, kind: 'file', name, ownerId: owner, visibility: 'private',
  versions: [{ no: 1, fileId: new mongoose.Types.ObjectId(), size, mimeType: 'x/y', ext }], ...extra,
});

test('documents: a private file the viewer cannot open is not counted, trashed files never are', async () => {
  const folder = await DocItem.create({ tenantId: workspace._id, kind: 'folder', name: 'Shared', ownerId: accounts.Alice.id, visibility: 'view' });
  const hidden = await DocItem.create({ tenantId: workspace._id, kind: 'folder', name: 'Hidden', ownerId: accounts.Alice.id, visibility: 'private' });
  await fileOf(accounts.Alice.id, 'Private plan', 'xlsx', 500);
  await fileOf(accounts.Alice.id, 'Handbook', 'pdf', 1000, { visibility: 'view', parentId: folder._id, ancestors: [folder._id] });
  await fileOf(accounts.Alice.id, 'Photo', 'png', 200, { visibility: 'view' });
  await fileOf(accounts.Alice.id, 'Old', 'pdf', 9999, { visibility: 'view', deleted: true, deletedAt: new Date() });
  await fileOf(accounts.Alice.id, 'Nested secret', 'pdf', 40, { visibility: 'private', parentId: hidden._id, ancestors: [hidden._id], access: [{ userId: accounts.Bob.id, role: 'viewer' }] });
  const alice = await contentQuery('Alice', 'documents', 'count');
  assert.equal(alice.totals.value, 4);
  const bob = await contentQuery('Bob', 'documents', 'count');
  assert.equal(bob.totals.value, 3); // Handbook, Photo and the file shared with him by name
  const admin = await contentQuery('Admin', 'documents', 'count');
  assert.equal(admin.totals.value, 2); // private means private, even for administrators
  const types = await contentQuery('Bob', 'documents', 'count', { groupBy: ['type'] });
  assert.deepEqual(Object.fromEntries(types.rows.map((r) => [r.keys.type.value, r.value])), { pdf: 2, image: 1 });
  assert.match(types.rows.find((r) => r.keys.type.value === 'pdf').drill, /^\/documents\?files=1&type=pdf&createdFrom=/);
  const bytes = await contentQuery('Bob', 'documents', 'bytes');
  assert.equal(bytes.totals.value, 1240);
  const folders = await contentQuery('Bob', 'documents', 'count', { groupBy: ['folder'] });
  const labelsOf = folders.rows.map((r) => r.keys.folder.label).sort();
  assert.deepEqual(labelsOf, ['Library root', 'Shared', 'Shared with you']); // a folder Bob cannot open is not named
  const owners = await contentQuery('Bob', 'documents', 'count', { groupBy: ['owner'] });
  assert.equal(owners.rows[0].keys.owner.label, 'Alice');
});

test('docActivity and docShares only cover documents the viewer can see', async () => {
  const mine = await DocItem.findOne({ tenantId: workspace._id, name: 'Handbook' });
  const secret = await DocItem.findOne({ tenantId: workspace._id, name: 'Private plan' });
  const log = (doc, action) => DocActivity.create({ tenantId: workspace._id, docId: doc._id, action, actor: { userId: accounts.Alice.id, name: 'Alice' } });
  await log(mine, 'viewed'); await log(mine, 'viewed'); await log(mine, 'downloaded'); await log(secret, 'viewed');
  const bob = await contentQuery('Bob', 'docActivity', 'count', { groupBy: ['action'] });
  assert.deepEqual(Object.fromEntries(bob.rows.map((r) => [r.keys.action.value, r.value])), { viewed: 2, downloaded: 1 });
  const alice = await contentQuery('Alice', 'docActivity', 'count', { groupBy: ['doc'] });
  assert.ok(alice.rows.some((r) => r.keys.doc.label === 'Private plan'));
  const link = (doc, extra) => DocShareLink.create({ tenantId: workspace._id, docId: doc._id, token: `t${Math.random()}`, expiresAt: new Date(Date.now() + DAY), ...extra });
  await link(mine, {}); await link(mine, { expiresAt: new Date(Date.now() - DAY) }); await link(mine, { revokedAt: new Date() }); await link(secret, {});
  const shares = await contentQuery('Bob', 'docShares', 'count');
  assert.deepEqual(shares.rows.map((r) => [r.key, r.count]), [['active', 1], ['expired', 1], ['revoked', 1]]);
  assert.equal(shares.totals.value, 3);
  const aliceShares = await contentQuery('Alice', 'docShares', 'count');
  assert.equal(aliceShares.totals.active, 2);
});

test('messages, message reports and audit are admin only; messages carry no per-person data', async () => {
  const group = await Conversation.create({ tenantId: workspace._id, type: 'group', name: 'Team', createdBy: accounts.Alice.id });
  const direct = await Conversation.create({ tenantId: workspace._id, type: 'direct', directKey: 'a:b', createdBy: accounts.Alice.id });
  const say = (conv, who, seq, extra = {}) => Message.create({ tenantId: workspace._id, conversationId: conv._id, seq, senderId: accounts[who].id, text: 'secret words', ...extra });
  await say(group, 'Alice', 1); await say(group, 'Bob', 2); await say(direct, 'Alice', 1); await say(direct, 'Bob', 2);
  await say(group, 'Bob', 3, { kind: 'system', text: '' });
  await contentQuery('Alice', 'messages', 'count', {}, 403);
  await contentQuery('Alice', 'messageReports', 'count', {}, 403);
  await contentQuery('Alice', 'audit', 'count', {}, 403);
  const byType = await contentQuery('Admin', 'messages', 'count', { groupBy: ['conversationType'] });
  assert.deepEqual(Object.fromEntries(byType.rows.map((r) => [r.keys.conversationType.value, r.value])), { group: 2, direct: 2 });
  const active = await contentQuery('Admin', 'messages', 'activeConversations');
  assert.equal(active.totals.value, 2);
  const series = await contentQuery('Admin', 'messages', 'activeConversations', { interval: 'month', groupBy: ['conversationType'] });
  assert.ok(series.rows.every((r) => r.value <= 1));
  const text = JSON.stringify([byType, active, series]);
  assert.ok(!/secret words|senderId|userId|"user"|sender/i.test(text));
  const catalog = (await call('Admin', 'GET', '/reports/catalog')).datasets.find((d) => d.key === 'messages');
  assert.deepEqual(catalog.dimensions.map((d) => d.key), ['conversationType']);

  const m = await Message.findOne({ tenantId: workspace._id });
  await MessageReport.create({ tenantId: workspace._id, reporterId: accounts.Bob.id, conversationId: m.conversationId, messageId: m._id, reportedUserId: accounts.Alice.id, reason: 'spam' });
  const reports = await contentQuery('Admin', 'messageReports', 'count', { groupBy: ['reason'] });
  assert.equal(reports.rows[0].keys.reason.value, 'spam');
  assert.match(reports.rows[0].drill, /^\/message-reports\?reason=spam&from=/);

  await AuditLog.create([
    { tenantId: workspace._id, actor: { userId: accounts.Alice.id, name: 'Alice' }, action: 'user.login', category: 'auth', status: 'success' },
    { tenantId: workspace._id, actor: { userId: accounts.Alice.id, name: 'Alice' }, action: 'user.login', category: 'auth', status: 'failure' },
  ]);
  const byUser = await contentQuery('Admin', 'audit', 'count', { groupBy: ['user'] });
  assert.equal(byUser.rows[0].keys.user.label, 'Alice');
  const byCategory = await contentQuery('Admin', 'audit', 'count', { groupBy: ['category'], filters: { status: 'failure' } });
  assert.match(byCategory.rows[0].drill, /^\/audit-trail\?category=auth&status=failure&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}&zone=UTC$/);
  const other = await contentQuery('Outsider', 'audit', 'count');
  assert.equal(other.totals.value, 0);
});

test('overview: role user gets exactly the non-money KPIs; the others get all ten in order', async () => {
  const bob = await call('Bob', 'GET', '/reports/overview?range=last30&compare=previous');
  assert.deepEqual(bob.kpis.map((k) => k.key), ['newClients', 'atRiskClients', 'activeProjects', 'overdueProjects', 'tasksCompleted']);
  const alice = await call('Alice', 'GET', '/reports/overview?range=last30&compare=previous&zone=Asia/Manila');
  assert.deepEqual(alice.kpis.map((k) => k.key), ['collected', 'outstanding', 'overdue', 'winRate', 'newClients', 'atRiskClients', 'activeProjects', 'overdueProjects', 'tasksCompleted', 'eventsHeld']);
  for (const k of alice.kpis) assert.ok(Array.isArray(k.spark) && (typeof k.value === 'number' || k.key === 'winRate') && typeof k.drill === 'string' && k.label, k.key);
  await call('Alice', 'GET', '/reports/overview?zone=Not/AZone', undefined, 422);
  await call('Alice', 'GET', '/reports/overview?range=bogus', undefined, 422);
  await call(null, 'GET', '/reports/overview', undefined, 401);
});

// Workspaces made for the overview tests, so no earlier test's data is in them.
async function freshAccount(name, role) {
  const tenant = await Tenant.create({ name, slug: `${name.toLowerCase()}-overview-test` });
  const account = await User.create({ name, role, tenantId: tenant._id, email: `${name.toLowerCase()}@overview.test`, passwordHash: 'unused' });
  accounts[name] = { id: String(account._id), tenantId: tenant._id, token: signAccessToken({ userId: account._id, role, tenantId: tenant._id, name }) };
  return tenant;
}

test('overview: a figure that fails says so and takes no other with it; only when all fail does the page', async () => {
  const { getEntry } = await import('../services/reports/catalog.js');
  const health = getEntry('clientHealth');
  register({ ...health, run: async () => { throw Object.assign(new Error('This report took too long. Try a shorter range or fewer groups.'), { status: 422 }); } });
  try {
    const { kpis } = await call('Alice', 'GET', '/reports/overview?range=last30&compare=previous');
    const failed = kpis.filter((k) => k.failed);
    assert.deepEqual(failed.map((k) => [k.key, k.value, k.change, k.drill]), [['atRiskClients', null, null, null]]);
    assert.equal(kpis.length, 10);
    assert.equal(typeof kpis.find((k) => k.key === 'newClients').value, 'number');
  } finally {
    register(health);
  }
  const keys = ['clientHealth', 'clientLifecycle', 'projects', 'teamTasks'];
  const kept = keys.map(getEntry);
  const boom = async () => { throw Object.assign(new Error('Too long'), { status: 422 }); };
  for (const entry of kept) register({ ...entry, run: boom, source: boom });
  try {
    await call('Bob', 'GET', '/reports/overview', undefined, 422);
  } finally {
    kept.forEach(register);
  }
});

test('distinct values and tags are counted once in “Other”, over the groups and over time', async () => {
  await freshAccount('Merger', 'admin');
  const tenantId = accounts.Merger.tenantId;
  const when = (days) => new Date(Date.now() - days * DAY);
  // Six groups; `source` (a, b, b, ...) is the distinct value, shared across the groups.
  const rows = [['lead', 'a'], ['lead', 'b'], ['lead', 'c'], ['active', 'a'], ['active', 'b'], ['inactive', 'a'], ['churned', 'a']];
  await Client.collection.insertMany(rows.map(([status, source], i) => ({ tenantId, name: `M${i}`, nameKey: `m${i}`, status, source, tags: i === 0 ? ['big', 'x'] : i < 3 ? ['big'] : ['x', 'y', `t${i}`], createdAt: when(i), deletedAt: null, mergedInto: null })));
  const { getEntry } = await import('../services/reports/catalog.js');
  const clients = getEntry('clients');
  register({ ...clients, key: 'test-distinct', measures: { sources: { label: 'Sources', op: 'distinct', path: 'source', format: 'number' }, count: clients.measures.count } });
  const ask = (body) => call('Merger', 'POST', '/reports/query', { dataset: 'test-distinct', range: { preset: 'last90' }, ...body });
  const split = await ask({ measure: 'sources', groupBy: ['status'], limit: 2 });
  assert.deepEqual(split.rows.map((r) => [r.keys.status.label, r.value]), [['Lead', 3], ['Active', 2], ['Other', 1]], 'inactive and churned share one source');
  assert.equal(split.totals.value, 3);
  const tags = await ask({ measure: 'count', groupBy: ['tag'], limit: 1, compare: 'previous' });
  assert.deepEqual(tags.rows.map((r) => [r.keys.tag.label, r.value]), [['X', 5], ['Other', 7]], 'every client has another tag: each once');
  const months = await ask({ measure: 'count', groupBy: ['tag'], interval: 'year', limit: 1, range: { preset: 'last90' } });
  assert.equal(months.rows.filter((r) => r.keys.tag.label === 'Other').reduce((n, r) => n + r.value, 0), 7);
});

test('both periods are read in one currency', async () => {
  await freshAccount('Swap', 'admin');
  const tenantId = accounts.Swap.tenantId;
  const client = await Client.create({ tenantId, name: 'Swap' });
  const deal = (currency, value, days) => ({ tenantId, clientId: client._id, title: currency, stage: 'lead', currency, value, order: 0, createdAt: new Date(Date.now() - days * DAY) });
  await ClientDeal.collection.insertMany([deal('USD', 500, 2), deal('EUR', 100, 2), deal('EUR', 9000, 40), deal('USD', 250, 40)]);
  for (const shape of [{}, { groupBy: ['stage'] }]) {
    const data = await call('Swap', 'POST', '/reports/query', { dataset: 'deals', measure: 'value', range: { preset: 'last30' }, compare: 'previous', ...shape });
    assert.deepEqual([data.meta.currencies[0], data.totals.value, data.previousTotals.value, data.totals.change], ['USD', 500, 250, 100]);
  }
  await ClientDeal.deleteMany({ tenantId, createdAt: { $gte: new Date(Date.now() - 10 * DAY) } });
  const none = await call('Swap', 'POST', '/reports/query', { dataset: 'deals', measure: 'value', range: { preset: 'last30' }, compare: 'previous' });
  assert.deepEqual([none.meta.currencies, none.totals.value, none.previousTotals.value], [['EUR'], 0, 9000], 'nothing now: the earlier figure names the currency');
});

test('overview: an empty workspace shows zeros and no change', async () => {
  await freshAccount('Quiet', 'admin');
  const empty = await call('Quiet', 'GET', '/reports/overview?range=last30&compare=previous');
  assert.equal(empty.kpis.length, 10);
  for (const k of empty.kpis) {
    assert.equal(k.value, k.key === 'winRate' ? null : 0, k.key); // nothing closed is no win rate, not 0%
    assert.equal(k.change, null, k.key);
    assert.ok(k.spark.every(Number.isFinite), k.key);
  }
  const none = await call('Quiet', 'GET', '/reports/overview');
  assert.ok(none.kpis.every((k) => k.change === null && k.previous === null));
});

test('overview: money KPIs are built from the specials, per currency, and never mix', async () => {
  const mgr = 'Banker';
  const bank = await freshAccount('Banker', 'manager');
  const overviewOf = (qs = '') => call(mgr, 'GET', `/reports/overview?range=last30&compare=previous${qs}`);
  const client = await Client.create({ tenantId: bank._id, name: 'Overview Co' });
  const invoice = (c, extra = {}) => ClientInvoice.create({
    tenantId: bank._id, clientId: c._id, number: `B-${++invoiceSeq}`, issueDate: ago(DAY), dueDate: new Date(Date.now() + 30 * DAY),
    items: [{ description: 'Work', quantity: 1, unitPrice: 100 }], status: 'sent', currency: 'USD', ...extra,
  });
  await invoice(client, { currency: 'USD', status: 'paid', payments: [{ amount: 100, paidAt: ago(2 * DAY) }] });
  await invoice(client, { currency: 'EUR', status: 'paid', items: [{ description: 'W', quantity: 1, unitPrice: 900 }], payments: [{ amount: 900, paidAt: ago(2 * DAY) }] });
  await invoice(client, { currency: 'EUR', dueDate: ago(5 * DAY), items: [{ description: 'W', quantity: 1, unitPrice: 300 }] });
  await invoice(client, { currency: 'EUR', items: [{ description: 'W', quantity: 1, unitPrice: 50 }] });
  const data = await overviewOf();
  const kpi = (d, key) => d.kpis.find((k) => k.key === key);
  assert.equal(kpi(data, 'collected').currency, 'EUR');
  assert.equal(kpi(data, 'collected').value, 900);
  assert.equal(kpi(data, 'collected').format, 'money');
  assert.ok(kpi(data, 'collected').spark.length >= 4 && kpi(data, 'collected').spark.reduce((a, b) => a + b, 0) === 900);
  assert.equal(kpi(data, 'outstanding').value, 350);
  assert.equal(kpi(data, 'overdue').value, 300);
  assert.match(kpi(data, 'overdue').drill, /^\/clients\/invoices\?/);
  const usd = await overviewOf('&currency=USD');
  assert.equal(kpi(usd, 'collected').value, 100);
  assert.equal(kpi(usd, 'collected').currency, 'USD');
  assert.equal(kpi(usd, 'outstanding').value, 0);
  // The win rate follows a chosen currency, its previous period and its link too; the Pipeline tab shows the same.
  const deal = (currency, stage, at) => ClientDeal.create({ tenantId: bank._id, clientId: client._id, title: `${currency} ${stage}`, stage, currency, value: 10, closedAt: at, createdBy: accounts.Banker.id });
  await deal('EUR', 'won', ago(2 * DAY));
  await deal('USD', 'lost', ago(2 * DAY));
  await deal('EUR', 'lost', ago(40 * DAY));
  await deal('USD', 'won', ago(40 * DAY));
  const all = kpi(await overviewOf(), 'winRate');
  assert.deepEqual([all.value, all.previous, all.currency], [50, 50, undefined]);
  assert.ok(!all.drill.includes('currency='));
  const eur = kpi(await overviewOf('&currency=EUR'), 'winRate');
  assert.deepEqual([eur.value, eur.previous, eur.currency], [100, 0, 'EUR']);
  assert.match(eur.drill, /currency=EUR/);
  assert.equal(kpi(data, 'newClients').value, 1);
  assert.equal(kpi(data, 'newClients').previous, 0);
  assert.equal(kpi(data, 'newClients').change, null);
});

test('overview: active and overdue projects are counted as they stand now, whatever the range', async () => {
  const old = await project({ title: 'Long running', status: 'active', dueDate: ago(10 * DAY) });
  await Project.collection.updateOne({ _id: old._id }, { $set: { createdAt: ago(300 * DAY) } });
  const before = await call('Alice', 'GET', '/reports/overview?range=last7');
  const kpi = (d, key) => d.kpis.find((k) => k.key === key);
  const bobBefore = kpi(await call('Bob', 'GET', '/reports/overview?range=last7'), 'activeProjects').value;
  assert.ok(kpi(before, 'activeProjects').value >= 1 && kpi(before, 'overdueProjects').value >= 1);
  assert.equal(kpi(before, 'activeProjects').previous, null);
  assert.equal(kpi(before, 'overdueProjects').drill, '/projects?status=active&overdue=1');
  assert.equal(bobBefore, 1); // only his own
  const catalog = await call('Alice', 'GET', '/reports/catalog');
  assert.ok(catalog.datasets.every((d) => d.dateFields.every((f) => !f.startsWith('_'))));
});

// ---- A1 and A2: the whole chain, from the days asked for to the buckets and the links ----
test('a custom range keeps its days from the request to the buckets and the drill dates, in New York, Manila and UTC', async () => {
  const tenant = await Tenant.create({ name: 'Days', slug: 'days-reports-test' });
  const boss = await User.create({ name: 'Days', role: 'admin', tenantId: tenant._id, email: 'days@reports.test', passwordHash: 'unused' });
  accounts.Days = { id: String(boss._id), tenantId: tenant._id, token: signAccessToken({ userId: boss._id, role: 'admin', tenantId: tenant._id, name: 'Days' }) };
  const client = await seed(tenant._id, 'Daily');
  const line = { items: [{ description: 'x', quantity: 1, unitPrice: 10 }], status: 'sent', currency: 'USD', tenantId: tenant._id, clientId: client._id, dueDate: new Date('2026-12-30') };
  let n = 0;
  for (const zone of ['America/New_York', 'Asia/Manila', 'UTC']) {
    await ClientInvoice.deleteMany({ tenantId: tenant._id });
    for (const day of ['2026-11-03', '2026-11-04', '2026-11-06', '2026-11-07']) {
      n += 1;
      await ClientInvoice.create({ ...line, number: `D-${n}`, issueDate: DateTime.fromISO(day, { zone }).toJSDate() });
    }
    for (const range of [{ from: '2026-11-04', to: '2026-11-06' }, { from: '2026-11-04T00:00:00.000Z', to: '2026-11-06T00:00:00.000Z' }]) {
      const data = await query('Days', { dataset: 'invoices', measure: 'count', interval: 'day', range, zone });
      assert.deepEqual(data.rows.map((r) => [r.keys.date.value, r.value]), [['2026-11-04', 1], ['2026-11-05', 0], ['2026-11-06', 1]], zone);
      const whole = await query('Days', { dataset: 'invoices', measure: 'count', groupBy: ['status'], range, zone });
      assert.equal(whole.rows[0].value, 2);
      assert.match(whole.rows[0].drill, /issuedFrom=2026-11-04&issuedTo=2026-11-06/);
    }
  }
});

test('a project’s due date is a plain date: it is counted on that day whatever the zone', async () => {
  const { id, tenantId } = accounts.Days;
  await Project.create({ tenantId, createdBy: id, title: 'Due on the fourth', dueDate: new Date('2026-11-04') });
  for (const zone of ['America/New_York', 'Asia/Manila', 'UTC']) {
    const data = await query('Days', { dataset: 'projects', measure: 'count', dateField: 'dueDate', interval: 'day', range: { from: '2026-11-03', to: '2026-11-05' }, zone });
    assert.deepEqual(data.rows.map((r) => r.value), [0, 1, 0], zone);
  }
});
