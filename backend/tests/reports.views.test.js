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
const { VIEWS, viewOf, listsOf } = await import('../services/reports/views.js');
const { computeFor, loadTarget } = await import('../services/reports/jobs.js');
const { publicData } = await import('../services/reports/share.js');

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
  assert.deepEqual(listsOf('clients.atRisk'), ['atRisk']);
  assert.deepEqual(listsOf('clients.lifecycle'), []);
  assert.deepEqual(listsOf('nope'), []);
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
  assert.deepEqual(out.data.result.lostReasons, [{ reason: 'Went with a cheaper vendor', count: 1 }]);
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
  assert.equal(cut.rowsTruncated, false);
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
  assert.deepEqual(Object.keys(out.result).sort(), ['meta', 'noContact', 'rows']);
  assert.equal(out.result.noContact[0].client.name, 'Acme');
  assert.equal(out.result.noContact[0].days, 9);
  assert.equal(out.result.noContact[0].lastContactAt, '2026-03-01T00:00:00.000Z');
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
