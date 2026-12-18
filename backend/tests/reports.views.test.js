import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_reports_views_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { default: Project } = await import('../models/Project.model.js');
const { Client, ClientDeal } = await import('../models/Client.model.js');
const { reportModels, ReportShareLink } = await import('../models/Report.model.js');
const { signAccessToken } = await import('../utils/jwt.js');
const { VIEWS, viewOf, fieldsOf } = await import('../services/reports/views.js');
const { computeFor, loadTarget } = await import('../services/reports/jobs.js');
const { publicData } = await import('../services/reports/share.js');
const { ReportDashboard, SavedReport } = await import('../models/Report.model.js');

const accounts = {};
let workspace;
let server;
let base;

const FUNNEL = { dataset: 'pipelineFunnel', measure: 'value', range: { preset: 'last90' } };
const HEALTH = { dataset: 'clientHealth', measure: 'value', range: { preset: 'last90' } };
const REVENUE = { dataset: 'revenueSummary', measure: 'value', range: { preset: 'last90' } };
const CALENDAR = { dataset: 'calendar', measure: 'value', range: { preset: 'last90' } };
const STATUS = { dataset: 'projects', measure: 'count', groupBy: ['status'], range: { preset: 'today' } };
const CLIENTS = { dataset: 'clients', measure: 'count', groupBy: ['status'], range: { preset: 'last90' } };

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([...reportModels, Tenant, User].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-views-test' });
  for (const [name, role] of [['Alice', 'manager'], ['Bob', 'user'], ['Admin', 'admin']]) {
    const account = await User.create({ name, role, tenantId: workspace._id, email: `${name.toLowerCase()}@views.test`, passwordHash: 'unused' });
    accounts[name] = { id: String(account._id), tenantId: workspace._id, role, name, token: signAccessToken({ userId: account._id, role, tenantId: workspace._id, name }) };
  }
  const client = await Client.create({ tenantId: workspace._id, name: 'Seed client', status: 'active', ownerId: accounts.Alice.id });
  await ClientDeal.create({ tenantId: workspace._id, clientId: client._id, title: 'Lost deal', stage: 'lost', lostReason: 'Went with a cheaper vendor', closedAt: new Date(), value: 100, currency: 'USD', ownerId: accounts.Alice.id });
  // A project created long ago: "as of now" counts it, a last-7-days range would not.
  await Project.create({ tenantId: workspace._id, title: 'Old project', status: 'active', category: 'design', createdBy: accounts.Alice.id, createdAt: new Date(Date.now() - 200 * 86_400_000) });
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
const save = (actor, config, extra = {}) => call(actor, 'POST', '/reports/saved', { name: 'With a view', config, visibility: 'tenant', ...extra }, 201);
const actorOf = (name) => ({ userId: accounts[name].id, tenantId: String(accounts[name].tenantId), role: accounts[name].role, name });
const open = (token) => raw(null, 'GET', `/public/reports/${token}`);
const tokenOf = (link) => link.url.split('/').pop();
const sharedData = async (actor, config) => {
  const report = await save(actor, config);
  const link = await call(actor, 'POST', '/reports/share-links', { savedReportId: report.id, days: 7 }, 201);
  const res = await open(tokenOf(link));
  assert.equal(res.status, 200);
  return res.body.data.data;
};

test('the list of views names a report for each, and every list it needs', () => {
  assert.ok(Object.keys(VIEWS).length >= 17);
  for (const [key, view] of Object.entries(VIEWS)) {
    assert.match(key, /^[a-z]+\.[A-Za-z]+$/);
    assert.equal(typeof view.dataset, 'string', key);
  }
  assert.deepEqual(fieldsOf('clients.atRisk').lists, ['atRisk']);
  assert.deepEqual(fieldsOf('clients.lifecycle').lists, []);
  assert.equal(fieldsOf('nope'), null);
  assert.equal(viewOf({ ...HEALTH, view: 'clients.atRisk' }), 'clients.atRisk');
  assert.equal(viewOf({ ...FUNNEL, view: 'clients.atRisk' }), undefined); // another report's view
  assert.equal(viewOf({ ...FUNNEL, view: 'gone.view' }), undefined);
  assert.equal(viewOf(FUNNEL), undefined);
});

test('a saved report, a widget and a query take only a known view that belongs to their report', async () => {
  const good = { ...HEALTH, view: 'clients.atRisk' };
  const item = await save('Alice', good);
  assert.equal(item.config.view, 'clients.atRisk');
  assert.equal((await call('Alice', 'GET', `/reports/saved/${item.id}`)).config.view, 'clients.atRisk');
  // Unknown view, or a known one on the wrong report or dataset: 422 everywhere a config is taken.
  for (const bad of [{ ...HEALTH, view: 'nope.nothing' }, { ...HEALTH, view: 'pipeline.funnel' }, { ...CLIENTS, view: 'revenue.topClients' }, { ...HEALTH, view: '' }, { ...HEALTH, view: 7 }]) {
    assert.equal((await raw('Alice', 'POST', '/reports/saved', { name: 'Bad', config: bad })).status, 422, JSON.stringify(bad.view));
    assert.equal((await raw('Alice', 'PATCH', `/reports/saved/${item.id}`, { config: bad })).status, 422);
    assert.equal((await raw('Alice', 'POST', '/reports/query', bad)).status, 422);
    assert.equal((await raw('Alice', 'POST', '/reports/dashboards', { name: 'B', widgets: [{ id: 'w', x: 0, y: 0, w: 4, h: 3, config: bad }] })).status, 422);
  }
  const board = await call('Alice', 'POST', '/reports/dashboards', { name: 'Board', widgets: [{ id: 'w1', x: 0, y: 0, w: 4, h: 3, config: good, chart: 'table' }] }, 201);
  assert.equal(board.widgets[0].config.view, 'clients.atRisk');
  const ran = await call('Alice', 'POST', '/reports/query', good);
  assert.ok(Array.isArray(ran.atRisk));
});

test('a config without a view is saved and run exactly as before', async () => {
  const item = await save('Alice', CLIENTS);
  assert.deepEqual(item.config, CLIENTS);
  assert.ok(!('view' in item.config));
  const ran = await call('Alice', 'POST', `/reports/saved/${item.id}/run`, {});
  assert.ok(ran.rows.length >= 1);
});

test('role user gets “unavailable” for a money view, and cannot save one', async () => {
  const item = await save('Alice', { ...REVENUE, view: 'revenue.topClients' });
  assert.deepEqual(await call('Bob', 'POST', `/reports/saved/${item.id}/run`, {}), { unavailable: true, reason: 'money' });
  assert.equal((await raw('Bob', 'POST', '/reports/saved', { name: 'Mine', config: { ...REVENUE, view: 'revenue.topClients' } })).status, 403);
  const manager = await call('Alice', 'POST', `/reports/saved/${item.id}/run`, {});
  assert.ok(Array.isArray(manager.topClients));
});

test('an “as of now” view supplies the date itself: a range cannot change it, and no hidden field is accepted', async () => {
  const item = await save('Alice', { ...STATUS, view: 'projects.byStatus' });
  assert.ok(!JSON.stringify(item.config).includes('_asOf'));
  const now = await call('Alice', 'POST', `/reports/saved/${item.id}/run`, {});
  const total = (result) => result.rows.reduce((n, r) => n + r.value, 0);
  assert.equal(total(now), 1);
  // The reader's range, a comparison and another date field do not move it.
  const narrow = await call('Alice', 'POST', `/reports/saved/${item.id}/run`, { range: { preset: 'last7' }, compare: 'previous' });
  assert.equal(total(narrow), 1);
  assert.equal(narrow.previousTotals, undefined);
  assert.equal(total(await call('Alice', 'POST', '/reports/query', { ...STATUS, view: 'projects.byStatus', range: { preset: 'last7' }, dateField: 'createdAt' })), 1);
  // Without the view the same config is a plain "created in the range" count.
  assert.equal(total(await call('Alice', 'POST', '/reports/query', { ...STATUS, range: { preset: 'last7' } })), 0);
  // The hidden field stays closed to outside input, with or without a view.
  assert.equal((await raw('Alice', 'POST', '/reports/saved', { name: 'X', config: { ...STATUS, view: 'projects.byStatus', dateField: '_asOf' } })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/saved', { name: 'X', config: { ...STATUS, dateField: '_asOf' } })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/query', { ...STATUS, range: { preset: 'last7' }, dateField: '_asOf' })).status, 422);
  // The view belongs to the projects dataset only.
  assert.equal((await raw('Alice', 'POST', '/reports/saved', { name: 'X', config: { ...CLIENTS, view: 'projects.byStatus' } })).status, 422);
});

test('a stored snapshot carries its view and the list that view draws, within the row cap', async () => {
  const report = await save('Alice', { ...FUNNEL, view: 'pipeline.lostReasons' });
  const target = await loadTarget(actorOf('Alice'), { savedReportId: report.id });
  const out = await computeFor(actorOf('Alice'), { timeZone: 'UTC' }, target, new Date(), async () => {});
  assert.equal(out.data.view, 'pipeline.lostReasons');
  assert.equal(out.data.config.view, 'pipeline.lostReasons');
  assert.deepEqual(out.data.result.lostReasons.map(({ drill, ...r }) => r), [{ reason: 'Went with a cheaper vendor', count: 1 }]);
  // No view, no `view` key.
  const plain = await save('Alice', FUNNEL);
  const plainOut = await computeFor(actorOf('Alice'), { timeZone: 'UTC' }, await loadTarget(actorOf('Alice'), { savedReportId: plain.id }), new Date(), async () => {});
  assert.ok(!('view' in plainOut.data));
  // A dashboard's widgets carry theirs.
  const board = await call('Alice', 'POST', '/reports/dashboards', { name: 'Board', widgets: [
    { id: 'a', x: 0, y: 0, w: 4, h: 3, config: { ...HEALTH, view: 'clients.noContact' } },
    { id: 'b', x: 4, y: 0, w: 4, h: 3, savedReportId: report.id },
    { id: 'c', x: 8, y: 0, w: 4, h: 3, config: CLIENTS },
  ] }, 201);
  const dash = await computeFor(actorOf('Alice'), { timeZone: 'UTC' }, await loadTarget(actorOf('Alice'), { dashboardId: board.id }), new Date(), async () => {});
  assert.deepEqual(dash.data.widgets.map((w) => w.view), ['clients.noContact', 'pipeline.lostReasons', undefined]);
  assert.ok(Array.isArray(dash.data.widgets[0].result.noContact));
});

test('a long list in a snapshot is cut to the same cap as its rows', async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ client: { id: String(i), name: `Client ${i}` }, days: i }));
  const { cutResult } = await import('../services/reports/jobs.js');
  const cut = cutResult({ rows: [], noContact: many, atRisk: many }, 20, 'clients.noContact');
  assert.equal(cut.noContact.length, 20);
  assert.equal(cut.atRisk.length, 20);
  assert.equal(cut.rowsTruncated, true); // a list that was cut says so too
  assert.equal(cutResult({ rows: [], noContact: many.slice(0, 5) }, 20).rowsTruncated, false);
  // Only a cut of something the view draws counts: another view's long list is cut but not reported.
  assert.equal(cutResult({ rows: [], noContact: many, atRisk: many.slice(0, 5) }, 20, 'clients.noContact').rowsTruncated, true);
  assert.equal(cutResult({ rows: [], noContact: many, atRisk: many.slice(0, 5) }, 20, 'clients.atRisk').rowsTruncated, false);
  assert.equal(cutResult({ rows: [], noContact: many, atRisk: many.slice(0, 5) }, 20, 'clients.atRisk').noContact.length, 20);
  const longRows = Array.from({ length: 30 }, (_, i) => ({ label: String(i) }));
  assert.equal(cutResult({ rows: longRows, topClients: many.slice(0, 3) }, 20, 'revenue.topClients').rowsTruncated, false); // rows aren't drawn
  assert.equal(cutResult({ rows: longRows }, 20, 'teams.workload').rowsTruncated, true);
  assert.equal(cutResult({ rows: longRows }, 20).rowsTruncated, true);
  assert.equal(cutResult({ rows: [], meta: { perWeekday: many, resources: many } }, 20, 'calendar.weekday').rowsTruncated, true);
  assert.equal(cutResult({ rows: [], meta: { perWeekday: many.slice(0, 5), resources: many } }, 20, 'calendar.weekday').rowsTruncated, false);
  // The lists a view keeps in `meta` (resources, categories) are cut the same way.
  const resources = Array.from({ length: 30 }, (_, i) => ({ name: `R${i}`, utilization: 0.5 }));
  const wide = cutResult({ rows: [], meta: { resources, currency: 'USD' } }, 20, 'calendar.resources');
  assert.equal(wide.meta.resources.length, 20);
  assert.equal(wide.meta.currency, 'USD');
  assert.equal(wide.rowsTruncated, true);
});

test('a share link carries only the list its own view draws, in both directions', async () => {
  const funnel = await sharedData('Alice', { ...FUNNEL, view: 'pipeline.funnel' });
  assert.equal(funnel.view, 'pipeline.funnel');
  assert.equal(funnel.result.lostReasons, undefined);
  const reasons = await sharedData('Alice', { ...FUNNEL, view: 'pipeline.lostReasons' });
  assert.equal(reasons.view, 'pipeline.lostReasons');
  assert.deepEqual(reasons.result.lostReasons, [{ reason: 'Went with a cheaper vendor', count: 1 }]);
  const plain = await sharedData('Alice', FUNNEL);
  assert.ok(!('view' in plain));
  assert.equal(plain.result.lostReasons, undefined); // as before: no view, no extra list

  const health = (view) => sharedData('Alice', { ...HEALTH, view });
  const risk = await health('clients.atRisk');
  assert.ok(Array.isArray(risk.result.atRisk));
  assert.equal(risk.result.noContact, undefined);
  const silent = await health('clients.noContact');
  assert.ok(silent.result.noContact.length >= 1);
  assert.equal(silent.result.atRisk, undefined);
  assert.equal(silent.result.noContact[0].client.name, 'Seed client');
  assert.equal(silent.result.noContact[0].client.id, undefined);

  const weekday = await sharedData('Alice', { ...CALENDAR, view: 'calendar.weekday' });
  assert.equal(weekday.result.meta.perWeekday.length, 7);
  assert.equal(weekday.result.meta.perCategory, undefined);
  assert.equal(weekday.result.meta.resources, undefined);
  const category = await sharedData('Alice', { ...CALENDAR, view: 'calendar.category' });
  assert.ok(Array.isArray(category.result.meta.perCategory));
  assert.equal(category.result.meta.perWeekday, undefined);

  const money = await sharedData('Alice', { ...REVENUE, view: 'revenue.topClients' });
  assert.ok(Array.isArray(money.result.topClients));
  assert.equal(money.result.topLifetime, undefined);
  assert.equal((await sharedData('Alice', { ...REVENUE, view: 'revenue.topLifetime' })).result.topClients, undefined);
});

test('a dashboard share gives each widget only its own view’s list', async () => {
  const board = await call('Alice', 'POST', '/reports/dashboards', { name: 'Board', visibility: 'tenant', widgets: [
    { id: 'a', x: 0, y: 0, w: 4, h: 3, config: { ...HEALTH, view: 'clients.atRisk' } },
    { id: 'b', x: 4, y: 0, w: 4, h: 3, config: { ...HEALTH, view: 'clients.noContact' } },
    { id: 'c', x: 8, y: 0, w: 4, h: 3, config: HEALTH },
  ] }, 201);
  const link = await call('Alice', 'POST', '/reports/share-links', { dashboardId: board.id, days: 7 }, 201);
  const widgets = (await open(tokenOf(link))).body.data.data.widgets;
  assert.deepEqual(widgets.map((w) => w.view), ['clients.atRisk', 'clients.noContact', undefined]);
  assert.ok(widgets[0].result.atRisk && !widgets[0].result.noContact);
  assert.ok(widgets[1].result.noContact && !widgets[1].result.atRisk);
  assert.ok(!widgets[2].result.atRisk && !widgets[2].result.noContact);
});

const walk = (value, visit, path = '') => {
  visit(value, path);
  if (Array.isArray(value)) value.forEach((v, i) => walk(v, visit, `${path}[${i}]`));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, visit, `${path}.${k}`);
};

test('the public lists hold labels and numbers only: no ids, emails, drill links or tenant data', async () => {
  const dirty = {
    kind: 'report',
    chart: 'table',
    view: 'clients.noContact',
    result: {
      rows: [],
      noContact: [{ client: { id: '0123456789abcdef01234567', name: 'Acme', email: 'a@b.co' }, lastContactAt: new Date('2026-03-01T00:00:00Z'), days: 9, drill: '/clients/0123456789abcdef01234567', tenantId: 'x' }],
      atRisk: [{ client: { name: 'Other' }, score: 3 }],
      topClients: [{ client: { name: 'Other' }, revenue: 3 }],
      lostReasons: [{ reason: 'mail me at a@b.co', count: 2 }],
    },
  };
  const out = publicData(dirty);
  const text = JSON.stringify(out);
  assert.deepEqual(Object.keys(out.result).sort(), ['meta', 'noContact', 'rows', 'totals']);
  assert.equal(out.result.noContact[0].client.name, 'Acme');
  assert.equal(out.result.noContact[0].days, 9);
  assert.equal(out.result.noContact[0].lastContactAt, '2026-03-01');
  assert.ok(!/[a-f0-9]{24}|@|drill|tenant|"id"/i.test(text), text);
  // Again over its own output: unchanged.
  assert.deepEqual(publicData(out), out);
  // A list of a reason that holds an email is not let through under another view either.
  const reasons = publicData({ ...dirty, view: 'pipeline.lostReasons' });
  assert.ok(!JSON.stringify(reasons).includes('@'));
  walk(reasons, (v) => { if (typeof v === 'string') assert.ok(!/^\//.test(v)); });
  // An unknown view draws as plain: no view, no extra list.
  const unknown = publicData({ ...dirty, view: 'gone.view' });
  assert.ok(!('view' in unknown));
  assert.deepEqual(Object.keys(unknown.result).sort(), ['meta', 'rows']);
});

test('a share stored before views existed still opens, and a stored unknown view opens as plain', async () => {
  const report = await save('Alice', CLIENTS);
  const link = await call('Alice', 'POST', '/reports/share-links', { savedReportId: report.id, days: 7 }, 201);
  const token = tokenOf(link);
  const stored = await ReportShareLink.findOne({ token }).select('+token').lean();
  assert.ok(!('view' in stored.snapshot.data));
  assert.equal((await open(token)).status, 200);
  await ReportShareLink.updateOne({ token }, { $set: { 'snapshot.data.view': 'removed.view' } });
  const res = await open(token);
  assert.equal(res.status, 200);
  assert.ok(!('view' in res.body.data.data));
});

// ---------------------------------------------------------------- fix round: a share carries what its card draws

const ID = 'abcdef0123456789abcdef01';
const FAT_ROW = {
  keys: { date: { value: '2026-01-01', label: 'Jan' } }, label: 'Label', key: 'k', stage: 'lead', band: 'risk', week: '2026-01-05',
  count: 1, value: 2, values: { USD: 3 }, conversion: 4, previous: 5, change: 6, currency: 'USD', byCurrency: { USD: { invoiced: 1 } },
  invoiced: 7, collected: 8, outstanding: 9, new: 1, churned: 2, reactivated: 3, net: -1,
  project: { id: ID, title: 'Project' }, client: { id: ID, name: 'Client' }, budget: 10, spent: 11, usedPct: 12, overBudget: true,
  user: { id: ID, name: 'Person' }, availability: 'available', open: 1, blocked: 2, overdue: 3, completed: 4, drill: '/x',
};
const FAT = () => ({
  rows: [FAT_ROW],
  totals: {
    value: 1, deals: 2, winRate: 3, avgCycleDays: 4, avgDealValue: 5, avgDealValueByCurrency: { USD: 5 }, invoiced: 6, collected: 7, outstanding: 8,
    avgDaysToPay: 9, byCurrency: { USD: 1 }, clients: 10, atRisk: 11, noContact: 12, budget: 13, spent: 14, projects: 15, open: 16, change: 17, events: 18,
  },
  previousTotals: { value: 1, invoiced: 2 },
  truncated: true,
  rowsTruncated: false,
  topClients: [{ client: { id: ID, name: 'Top' }, revenue: 1 }],
  topLifetime: [{ client: { id: ID, name: 'Life' }, revenue: 2 }],
  lostReasons: [{ reason: 'Price', count: 3 }],
  atRisk: [{ client: { id: ID, name: 'Risky' }, score: 4, ownerName: 'Owner Name' }],
  noContact: [{ client: { id: ID, name: 'Quiet' }, lastContactAt: new Date('2026-03-01T13:45:00Z'), days: 9 }],
  bands: { risk: 1 },
  meta: {
    measure: 'count', format: 'number', dims: ['status'], interval: 'month', currency: 'USD', currencies: ['USD'], noContactDays: 30,
    historyStart: new Date('2025-11-05T09:30:00Z'), perWeekday: [{ weekday: 1, count: 2 }], perCategory: [{ name: 'Cat', count: 1 }],
    resources: [{ id: ID, name: 'Room', type: 'room', utilization: 0.5, bookedHours: 3 }], insights: '/calendar/insights', secret: 'x',
  },
});

// What each view's public payload holds, written out on its own: the fields of a row, of the totals and of the meta,
// and the extra lists. Anything else is private, so a new field in a result stays private until it is added here.
const COUNTS = ['stage', 'label', 'count'];
const MONEY_META = ['currency', 'currencies', 'interval'];
const AS_OF = { rows: ['keys', 'value', 'currency'], totals: [], meta: ['format', 'dims', 'currency', 'currencies'], lists: [] };
const PUBLIC = {
  'revenue.collectedVsInvoiced': { rows: ['keys', 'invoiced', 'collected'], totals: [], meta: MONEY_META, lists: [] },
  'revenue.outstanding': { rows: ['keys', 'outstanding'], totals: [], meta: MONEY_META, lists: [] },
  'revenue.topClients': { rows: [], totals: [], meta: ['currency', 'currencies'], lists: ['topClients'] },
  'revenue.topLifetime': { rows: [], totals: [], meta: ['currency', 'currencies'], lists: ['topLifetime'] },
  'pipeline.funnel': { rows: COUNTS, totals: [], meta: [], lists: [] },
  'pipeline.lostReasons': { rows: [], totals: [], meta: [], lists: ['lostReasons'] },
  'clients.lifecycle': { rows: ['keys', 'new', 'churned', 'reactivated', 'net'], totals: [], meta: ['interval', 'historyStart'], lists: [] },
  'clients.atRisk': { rows: [], totals: ['atRisk'], meta: [], lists: ['atRisk'] },
  'clients.noContact': { rows: [], totals: ['noContact'], meta: [], lists: ['noContact'] },
  'projects.budget': { rows: ['project', 'client', 'budget', 'spent', 'usedPct', 'invoiced', 'overBudget'], totals: [], meta: ['currency', 'currencies'], lists: [] },
  'teams.workload': { rows: ['label', 'availability', 'open', 'blocked', 'overdue', 'completed'], totals: [], meta: [], lists: [] },
  'calendar.weekday': { rows: [], totals: [], meta: ['perWeekday'], lists: [] },
  'calendar.category': { rows: [], totals: [], meta: ['perCategory'], lists: [] },
  'calendar.resources': { rows: [], totals: [], meta: ['resources'], lists: [] },
  'projects.byStatus': AS_OF,
  'projects.byCategory': AS_OF,
  'projects.overdue': AS_OF,
};
const present = (want, row) => want.filter((k) => k in row).sort();

test('every view has a row in the table of public fields, and the table has no extra view', () => {
  assert.deepEqual(Object.keys(PUBLIC).sort(), Object.keys(VIEWS).sort());
});

for (const [view, want] of Object.entries(PUBLIC)) {
  test(`share payload of ${view} holds exactly the fields its card draws`, () => {
    const out = publicData({ kind: 'report', chart: 'table', view, result: FAT() });
    const result = out.result;
    // Rows: only the listed fields of a row; none at all for a card that draws a list instead.
    assert.deepEqual(result.rows.length ? Object.keys(result.rows[0]).sort() : [], present(want.rows, FAT_ROW));
    if (!want.rows.length) assert.deepEqual(result.rows, []);
    // Only a list that can be cut carries a total: its own full count, for “Showing 20 of 35”.
    assert.deepEqual(result.totals, Object.fromEntries(want.totals.map((key) => [key, FAT().totals[key]])), 'totals');
    assert.equal(result.previousTotals, undefined);
    assert.deepEqual(Object.keys(result.meta).sort(), [...want.meta].sort(), 'meta');
    assert.deepEqual(Object.keys(result).sort(), ['meta', 'rows', 'rowsTruncated', 'totals', 'truncated', ...want.lists].sort(), 'result keys');
    // Whatever the view, no id, link or address leaves.
    assert.ok(!/[a-f0-9]{24}|"drill"|"id"|@/.test(JSON.stringify(out)), JSON.stringify(out));
    // Safe to run twice: the second pass applies the same rules.
    assert.deepEqual(publicData(out), out);
    const again = publicData({ kind: 'dashboard', widgets: [{ x: 0, y: 0, w: 4, h: 3, chart: 'table', view, result: FAT() }] });
    assert.deepEqual(again.widgets[0].result, result);
    assert.deepEqual(publicData(again), again);
  });
}

test('named figures a card does not draw stay out of its share', () => {
  const share = (view) => publicData({ kind: 'report', view, result: FAT() }).result;
  const reasons = share('pipeline.lostReasons');
  assert.ok(!('avgDealValue' in reasons.totals) && !('avgDealValueByCurrency' in reasons.totals) && reasons.rows.length === 0, 'deal values');
  assert.ok(share('pipeline.funnel').rows.every((r) => !('value' in r) && !('values' in r) && !('conversion' in r)), 'funnel deal values');
  const top = share('revenue.topClients');
  assert.ok(top.rows.length === 0 && !('invoiced' in top.totals) && !('collected' in top.totals) && !('outstanding' in top.totals), 'monthly money');
  const risk = share('clients.atRisk');
  assert.ok(!('noContact' in risk) && !('noContact' in risk.totals) && risk.totals.atRisk === 11, 'counts of the other list');
  const silent = share('clients.noContact');
  assert.ok(!('atRisk' in silent) && silent.totals.noContact === 12 && !('atRisk' in silent.totals) && silent.meta.noContactDays === undefined);
  assert.equal(risk.atRisk[0].ownerName, 'Owner Name'); // drawn by that card only
  assert.ok(!JSON.stringify(share('clients.noContact')).includes('Owner Name'));
  assert.ok(!JSON.stringify(share('teams.workload')).includes('Owner Name'));
});

test('ownerName and availability go out only with the views that draw them', () => {
  const noView = publicData({ kind: 'report', result: FAT() });
  const text = JSON.stringify(noView);
  assert.ok(!text.includes('Owner Name') && !text.includes('available'), text);
  assert.ok(!('atRisk' in noView.result) && !('noContact' in noView.result));
  // A team-workload share with no view is what it was before views: the same rows, no availability.
  const row = noView.result.rows[0];
  assert.equal(row.availability, undefined);
  assert.equal(row.user.name, 'Person');
  assert.equal(row.open, 1);
  assert.equal(noView.result.totals.value, 1);
  assert.deepEqual(noView.result.previousTotals, { value: 1, invoiced: 2 });
  assert.deepEqual(Object.keys(noView.result.meta).sort(), ['currencies', 'currency', 'dims', 'format', 'interval', 'measure']);
});

test('“new, churned and reactivated” keeps the day its history starts, and nothing else of the clock', () => {
  const out = publicData({ kind: 'report', view: 'clients.lifecycle', result: FAT() });
  assert.equal(out.result.meta.historyStart, '2025-11-05');
  assert.deepEqual(publicData(out).result.meta.historyStart, '2025-11-05');
  const none = publicData({ kind: 'report', view: 'clients.lifecycle', result: { ...FAT(), meta: { interval: 'month', historyStart: null } } });
  assert.equal(none.result.meta.historyStart, null);
  // Another view does not carry it; a stored copy that held the full time is shortened on the way out.
  assert.equal(publicData({ kind: 'report', view: 'clients.atRisk', result: FAT() }).result.meta.historyStart, undefined);
  const stored = publicData({ kind: 'report', view: 'clients.lifecycle', result: { ...FAT(), meta: { historyStart: '2025-11-05T09:30:00.000Z' } } });
  assert.equal(stored.result.meta.historyStart, '2025-11-05');
});

test('the last contact is published as a day, without the time', () => {
  const out = publicData({ kind: 'report', view: 'clients.noContact', result: FAT() });
  assert.equal(out.result.noContact[0].lastContactAt, '2026-03-01');
  assert.equal(publicData(out).result.noContact[0].lastContactAt, '2026-03-01');
  const stored = publicData({ kind: 'report', view: 'clients.noContact', result: { ...FAT(), noContact: [{ client: { name: 'Q' }, lastContactAt: '2026-03-01T13:45:00.000Z', days: 1 }, { client: { name: 'N' }, lastContactAt: null, days: null }] } });
  assert.deepEqual(stored.result.noContact.map((r) => r.lastContactAt), ['2026-03-01', null]);
});

const BOARD_RANGE = { preset: 'last7' };
const noTick = async () => {};

test('an as-of report is stored with no range and a marker, and a plain one keeps the range it ran with', async () => {
  const as = actorOf('Alice');
  const item = await save('Alice', { dataset: 'projects', measure: 'count', groupBy: ['status'], view: 'projects.byStatus' });
  const out = await computeFor(as, { timeZone: 'UTC' }, await loadTarget(as, { savedReportId: item.id }), new Date(), noTick);
  assert.equal(out.range, null);
  assert.equal(out.data.asOf, true);
  // A config with no range of its own and no view really does run over the last 90 days.
  const plain = await save('Alice', { dataset: 'clients', measure: 'count', groupBy: ['status'] });
  const outPlain = await computeFor(as, { timeZone: 'UTC' }, await loadTarget(as, { savedReportId: plain.id }), new Date(), noTick);
  assert.ok(outPlain.range.start && outPlain.range.end && /90|Sep|Oct|Nov|Dec/.test(outPlain.range.label || 'last 90 days'));
  assert.ok(!('asOf' in outPlain.data));
  // A dashboard's range is not shown over an as-of widget: the widget says so itself.
  const board = await call('Alice', 'POST', '/reports/dashboards', { name: 'Mixed', range: BOARD_RANGE, widgets: [
    { id: 'a', x: 0, y: 0, w: 4, h: 3, config: { dataset: 'projects', measure: 'count', groupBy: ['status'], view: 'projects.byStatus' } },
    { id: 'b', x: 4, y: 0, w: 4, h: 3, config: CLIENTS },
  ] }, 201);
  const dash = await computeFor(as, { timeZone: 'UTC' }, await loadTarget(as, { dashboardId: board.id }), new Date(), noTick);
  assert.ok(dash.range);
  assert.deepEqual(dash.data.widgets.map((w) => w.asOf), [true, undefined]);
});

test('a share of an as-of report has no range and says it is as of now; so does a dashboard widget', async () => {
  const item = await save('Alice', { dataset: 'projects', measure: 'count', groupBy: ['status'], view: 'projects.byStatus' });
  const link = await call('Alice', 'POST', '/reports/share-links', { savedReportId: item.id, days: 7 }, 201);
  const stored = await ReportShareLink.findOne({ token: tokenOf(link) }).select('+token').lean();
  assert.equal(stored.snapshot.range, null);
  const opened = (await open(tokenOf(link))).body.data;
  assert.equal(opened.range, null);
  assert.equal(opened.data.asOf, true);
  // Not just on the way in: a stored copy that says as-of without the marker still opens with it.
  await ReportShareLink.updateOne({ token: tokenOf(link) }, { $unset: { 'snapshot.data.asOf': 1 } });
  assert.equal((await open(tokenOf(link))).body.data.data.asOf, true);

  const board = await call('Alice', 'POST', '/reports/dashboards', { name: 'Mixed', visibility: 'tenant', range: BOARD_RANGE, widgets: [
    { id: 'a', x: 0, y: 0, w: 4, h: 3, config: { dataset: 'projects', measure: 'count', groupBy: ['status'], view: 'projects.byStatus' } },
    { id: 'b', x: 4, y: 0, w: 4, h: 3, config: CLIENTS },
  ] }, 201);
  const dashLink = await call('Alice', 'POST', '/reports/share-links', { dashboardId: board.id, days: 7 }, 201);
  const shared = (await open(tokenOf(dashLink))).body.data;
  assert.ok(shared.range && shared.range.start, 'the dashboard keeps its own range');
  assert.deepEqual(shared.data.widgets.map((w) => w.asOf), [true, undefined]);
  // A plain share is unchanged: a range, no marker.
  const plainLink = await call('Alice', 'POST', '/reports/share-links', { savedReportId: (await save('Alice', CLIENTS)).id, days: 7 }, 201);
  const plain = (await open(tokenOf(plainLink))).body.data;
  assert.ok(plain.range.start);
  assert.ok(!('asOf' in plain.data));
});

test('a goal or an alert cannot use an “as of now” view, or one that is not this report’s', async () => {
  const asOf = { dataset: 'projects', measure: 'count', view: 'projects.byStatus' };
  const goal = { name: 'G', config: asOf, target: 5, period: 'month' };
  assert.equal((await raw('Alice', 'POST', '/reports/goals', goal)).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/goals', { ...goal, config: { ...asOf, view: 'revenue.topClients' } })).status, 422);
  const alert = { name: 'A', config: { ...asOf, range: { preset: 'last7' } }, condition: 'above', threshold: 1 };
  assert.equal((await raw('Alice', 'POST', '/reports/alerts', alert)).status, 422);
  // The same number without the view is fine, so the 422 is about the view.
  const plain = { dataset: 'projects', measure: 'count' };
  const made = await call('Alice', 'POST', '/reports/goals', { ...goal, config: plain }, 201);
  assert.equal((await raw('Alice', 'PATCH', `/reports/goals/${made.goal.id}`, { config: asOf })).status, 422);
  const watch = await call('Alice', 'POST', '/reports/alerts', { ...alert, config: { ...plain, range: { preset: 'last7' } } }, 201);
  assert.equal((await raw('Alice', 'PATCH', `/reports/alerts/${watch.id}`, { config: { ...asOf, range: { preset: 'last7' } } })).status, 422);
});

test('a report whose view has since been removed still duplicates, shares, schedules and saves; a new unknown view is refused', async () => {
  const item = await save('Alice', { ...HEALTH, view: 'clients.atRisk' });
  await SavedReport.updateOne({ _id: item.id }, { $set: { 'config.view': 'removed.view' } });
  const stored = (await call('Alice', 'GET', `/reports/saved/${item.id}`)).config;
  assert.equal(stored.view, 'removed.view');
  assert.ok(Array.isArray((await call('Alice', 'POST', `/reports/saved/${item.id}/run`, {})).rows));
  assert.equal((await call('Alice', 'POST', `/reports/saved/${item.id}/duplicate`, undefined, 201)).config.dataset, 'clientHealth');
  const link = await call('Alice', 'POST', '/reports/share-links', { savedReportId: item.id, days: 1 }, 201);
  const shared = (await open(tokenOf(link))).body.data.data;
  assert.ok(!('view' in shared), 'drawn plain');
  assert.ok(!('atRisk' in shared.result));
  await call('Alice', 'POST', '/reports/schedules', { savedReportId: item.id, frequency: 'daily', hour: 8, recipients: [accounts.Alice.id] }, 201);
  // Saving it again (a rename, or the whole config sent back as it was) works; changing it to another unknown view does not.
  assert.equal((await raw('Alice', 'PATCH', `/reports/saved/${item.id}`, { name: 'Renamed' })).status, 200);
  assert.equal((await raw('Alice', 'PATCH', `/reports/saved/${item.id}`, { config: stored })).status, 200);
  assert.equal((await raw('Alice', 'PATCH', `/reports/saved/${item.id}`, { config: { ...stored, view: 'another.gone' } })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/saved', { name: 'New', config: { ...HEALTH, view: 'removed.view' } })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/query', { ...HEALTH, view: 'removed.view' })).status, 422);
  // The same on a dashboard: a widget with the removed view keeps saving, a new one with it does not.
  const board = await call('Alice', 'POST', '/reports/dashboards', { name: 'Old', widgets: [{ id: 'w', x: 0, y: 0, w: 4, h: 3, config: { ...HEALTH, view: 'clients.atRisk' } }] }, 201);
  await ReportDashboard.updateOne({ _id: board.id }, { $set: { 'widgets.0.config.view': 'removed.view' } });
  const fresh = await call('Alice', 'GET', `/reports/dashboards/${board.id}`);
  assert.equal((await raw('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'Still old', widgets: fresh.widgets })).status, 200);
  assert.equal((await raw('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { widgets: [{ ...fresh.widgets[0], id: 'z', config: { ...HEALTH, view: 'never.was' } }] })).status, 422);
});

// ---------------------------------------------------------------- fix round 2

test('a shared as-of report on a money measure keeps each row’s currency, and the currencies it has', async () => {
  // A project's currency is its client's.
  const owner = async (name, currency) => (await Client.create({ tenantId: workspace._id, name, status: 'active', currency, ownerId: accounts.Alice.id }))._id;
  const [usd, eur] = [await owner('Dollar client', 'USD'), await owner('Euro client', 'EUR')];
  const mk = (title, budget, clientId) => Project.create({ tenantId: workspace._id, title, status: 'archived', category: 'research', budget, clientId, createdBy: accounts.Alice.id });
  await Promise.all([mk('Dollar job', 100, usd), mk('Euro job', 50, eur)]);
  const cfg = (groupBy) => ({ dataset: 'projects', measure: 'budget', groupBy, view: 'projects.byStatus', filters: { status: 'archived' } });
  for (const groupBy of [['status'], ['status', 'category']]) {
    const shared = await sharedData('Alice', cfg(groupBy));
    const rows = shared.result.rows;
    assert.deepEqual(rows.map((r) => r.currency).sort(), ['EUR', 'USD']);
    assert.deepEqual(rows.map((r) => [r.currency, r.value]).sort(), [['EUR', 50], ['USD', 100]]);
    assert.ok(shared.result.meta.currencies.includes('USD') && shared.result.meta.currencies.includes('EUR'));
    assert.equal(shared.result.meta.format, 'money');
  }
});

test('a stored view is excused only when it is unknown and the dataset has not changed', async () => {
  const item = await save('Alice', { ...HEALTH, view: 'clients.atRisk' });
  // The known view stays on its own report only.
  const toProjects = { dataset: 'projects', measure: 'count', view: 'clients.atRisk' };
  assert.equal((await raw('Alice', 'PATCH', `/reports/saved/${item.id}`, { config: toProjects })).status, 422);
  // An unknown stored view is excused for the same dataset, not for another.
  await SavedReport.updateOne({ _id: item.id }, { $set: { 'config.view': 'removed.view' } });
  assert.equal((await raw('Alice', 'PATCH', `/reports/saved/${item.id}`, { config: { ...HEALTH, view: 'removed.view' } })).status, 200);
  assert.equal((await raw('Alice', 'PATCH', `/reports/saved/${item.id}`, { config: { dataset: 'projects', measure: 'count', view: 'removed.view' } })).status, 422);
});

test('an as-of share or snapshot stored with a date range opens with none', async () => {
  const as = actorOf('Alice');
  const item = await save('Alice', { dataset: 'projects', measure: 'count', groupBy: ['status'], view: 'projects.byStatus' });
  const link = await call('Alice', 'POST', '/reports/share-links', { savedReportId: item.id, days: 7 }, 201);
  // As an older version stored it: a range, and no marker.
  await ReportShareLink.updateOne({ token: tokenOf(link) }, { $set: { 'snapshot.range': { start: new Date(), end: new Date(), label: 'Last 90 days' } }, $unset: { 'snapshot.data.asOf': 1 } });
  const opened = (await open(tokenOf(link))).body.data;
  assert.equal(opened.range, null);
  assert.equal(opened.data.asOf, true);
  const { ReportSnapshot } = await import('../models/Report.model.js');
  const { getSnapshot, listSnapshots } = await import('../services/reports/jobs.js');
  const target = await loadTarget(as, { savedReportId: item.id });
  const computed = await computeFor(as, { timeZone: 'UTC' }, target, new Date(), noTick);
  const old = await ReportSnapshot.create({ tenantId: workspace._id, recipientId: accounts.Alice.id, title: 'Old', range: { label: 'Last 90 days' }, data: { ...computed.data, asOf: undefined } });
  assert.equal((await getSnapshot(as, old._id)).range, null);
  assert.equal((await listSnapshots(as)).find((s) => s.id === String(old._id)).range, null);
  const plain = await save('Alice', CLIENTS);
  const plainOut = await computeFor(as, { timeZone: 'UTC' }, await loadTarget(as, { savedReportId: plain.id }), new Date(), noTick);
  const kept = await ReportSnapshot.create({ tenantId: workspace._id, recipientId: accounts.Alice.id, title: 'Plain', ...plainOut });
  assert.ok((await getSnapshot(as, kept._id)).range.label);
});
