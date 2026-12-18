import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_reports_share_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { Client } = await import('../models/Client.model.js');
const { SavedReport, ReportDashboard, ReportShareLink, reportModels } = await import('../models/Report.model.js');
const { default: AuditLog } = await import('../models/AuditLog.model.js');
const { register } = await import('../services/reports/catalog.js');
const { signAccessToken } = await import('../utils/jwt.js');

const accounts = {};
let workspace;
let server;
let base;

const CLIENTS = { dataset: 'clients', measure: 'count', groupBy: ['status'], range: { preset: 'last90' } };
const OWNERS = { dataset: 'clients', measure: 'count', groupBy: ['owner'], range: { preset: 'last90' } };
const MONEY = { dataset: 'test-money', measure: 'total', range: { preset: 'last90' } };
const HEALTH = { dataset: 'clientHealth', measure: 'count', range: { preset: 'last90' } };
const CLOSED = 'This link has expired or was turned off.';

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([...reportModels, Tenant, User, AuditLog].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-share-test' });
  const external = await Tenant.create({ name: 'Other', slug: 'other-share-test' });
  for (const [name, role, tenant] of [['Alice', 'manager', workspace], ['Bob', 'user', workspace], ['Carol', 'manager', workspace], ['Dan', 'manager', workspace],
    ['Admin', 'admin', workspace], ['Outsider', 'admin', external]]) {
    const account = await User.create({ name, role, tenantId: tenant._id, email: `${name.toLowerCase()}@share.test`, passwordHash: 'unused' });
    accounts[name] = { id: String(account._id), tenantId: tenant._id, token: signAccessToken({ userId: account._id, role, tenantId: tenant._id, name }) };
  }
  register({
    key: 'test-money', label: 'Test money', module: 'clients', kind: 'dataset', money: true,
    source: async (user) => ({ model: Client, match: { tenantId: user.tenantId, deletedAt: null } }),
    dateFields: ['createdAt'], defaultDateField: 'createdAt', dimensions: {}, currencyPath: 'currency',
    measures: { total: { label: 'Total', op: 'count', money: true, format: 'money' } }, filters: [],
  });
  register({
    key: 'test-admin-only', label: 'Admin only', module: 'clients', kind: 'dataset', money: false, roles: ['admin', 'superadmin'],
    source: async (user) => ({ model: Client, match: { tenantId: user.tenantId, deletedAt: null } }),
    dateFields: ['createdAt'], defaultDateField: 'createdAt', dimensions: {},
    measures: { count: { label: 'Count', op: 'count' } }, filters: [],
  });
  await Client.create({ tenantId: workspace._id, name: 'Seed client', status: 'active', ownerId: accounts.Alice.id });
  await Client.create({ tenantId: workspace._id, name: 'Second client', status: 'lead', ownerId: accounts.Carol.id });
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
  return { status: response.status, body: await response.json(), headers: response.headers };
}
async function call(actor, method, path, body, status = 200) {
  const { status: got, body: payload } = await raw(actor, method, path, body);
  assert.equal(got, status, `${method} ${path} as ${actor}: ${JSON.stringify(payload)}`);
  return payload.data;
}
const save = (actor, config = CLIENTS, extra = {}) => call(actor, 'POST', '/reports/saved', { name: 'Shared report', config, visibility: 'tenant', ...extra }, 201);
const dash = (actor, widgets, extra = {}) => call(actor, 'POST', '/reports/dashboards', { name: 'Board', visibility: 'tenant', widgets, ...extra }, 201);
const widget = (id, extra) => ({ id, x: 0, y: 0, w: 4, h: 3, ...extra });
const share = (actor, body, status = 201) => call(actor, 'POST', '/reports/share-links', { days: 7, ...body }, status);
const open = (token) => raw(null, 'GET', `/public/reports/${token}`);
const tokenOf = (link) => link.url.split('/').pop();
const settle = () => new Promise((resolve) => setTimeout(resolve, 200)); // audit writes are fire-and-forget

test('only managers and administrators create links, for a report they can see, with exactly 1, 7 or 30 days', async () => {
  const report = await save('Alice');
  await call(null, 'POST', '/reports/share-links', { savedReportId: report.id, days: 7 }, 401);
  await share('Bob', { savedReportId: report.id }, 403);
  const link = await share('Carol', { savedReportId: report.id });
  assert.equal(link.status, 'active');
  assert.equal(link.title, 'Shared report');
  for (const days of [1, 30]) await share('Alice', { savedReportId: report.id, days });
  for (const days of [0, 2, 8, 90, '7', null]) assert.equal((await raw('Alice', 'POST', '/reports/share-links', { savedReportId: report.id, days })).status, 422, `days ${days}`);
  assert.equal((await raw('Alice', 'POST', '/reports/share-links', { savedReportId: report.id })).status, 422);
  const board = await dash('Alice', [widget('w1', { config: CLIENTS })]);
  assert.equal((await raw('Alice', 'POST', '/reports/share-links', { savedReportId: report.id, dashboardId: board.id, days: 7 })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/share-links', { days: 7 })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/share-links', { savedReportId: 'nope', days: 7 })).status, 422);
});

test('a private report of someone else, a missing one and another workspace’s are 404; data the creator can’t run is 403', async () => {
  const mine = await save('Alice', CLIENTS, { visibility: 'private' });
  await share('Carol', { savedReportId: mine.id }, 404);
  await share('Admin', { savedReportId: mine.id }, 404); // admins see only what anyone would
  await share('Alice', { savedReportId: '0123456789abcdef01234567' }, 404);
  await share('Outsider', { savedReportId: mine.id }, 404);
  const adminOnly = await save('Admin', { dataset: 'test-admin-only', measure: 'count', range: { preset: 'last90' } });
  await share('Alice', { savedReportId: adminOnly.id }, 403);
  await share('Admin', { savedReportId: adminOnly.id });
  const board = await dash('Admin', [widget('w1', { config: { dataset: 'test-admin-only', measure: 'count' } })]);
  await share('Alice', { dashboardId: board.id }, 403);
});

test('a link opens without a sign-in, is never cached or indexed, and is not guessable', async () => {
  const report = await save('Alice');
  const link = await share('Alice', { savedReportId: report.id });
  const token = tokenOf(link);
  assert.ok(token.length >= 43);
  assert.equal(link.token, token);
  const first = await open(token);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.match(first.headers.get('x-robots-tag'), /noindex/);
  assert.deepEqual(Object.keys(first.body.data).sort(), ['data', 'expiresAt', 'range', 'takenAt', 'title']);
  assert.equal(first.body.data.title, 'Shared report');
  assert.ok(first.body.data.data.result.rows.length >= 1);
  assert.equal(first.body.data.data.chart, 'bar');
  assert.equal(new Date(first.body.data.expiresAt).getTime(), new Date(link.expiresAt).getTime());
  const closed = await open('x'.repeat(43));
  assert.equal(closed.status, 404);
  assert.equal(closed.headers.get('cache-control'), 'no-store');
});

test('the stored snapshot never changes, even after new data, a rename or an edit', async () => {
  const report = await save('Alice', CLIENTS, { name: 'Before' });
  const link = await share('Alice', { savedReportId: report.id });
  const before = (await open(tokenOf(link))).body.data;
  const total = (data) => data.data.result.rows.reduce((n, r) => n + r.value, 0);
  await Client.create({ tenantId: workspace._id, name: 'Late client', status: 'active', ownerId: accounts.Alice.id });
  await call('Alice', 'PATCH', `/reports/saved/${report.id}`, { name: 'After', config: { ...CLIENTS, groupBy: ['owner'] } });
  const after = (await open(tokenOf(link))).body.data;
  assert.equal(after.title, 'Before');
  assert.deepEqual(after.data, before.data);
  assert.deepEqual(after.range, before.range);
  assert.equal(after.takenAt, before.takenAt);
  assert.equal(total(after), total(before));
  const fresh = await share('Alice', { savedReportId: report.id });
  assert.equal((await open(tokenOf(fresh))).body.data.title, 'After');
  await Client.deleteOne({ name: 'Late client' });
});

test('every closed case gives the same 404, word for word', async () => {
  const fresh = async (who = 'Alice', owner = who) => {
    const report = await save(owner, CLIENTS, { name: `Closed ${Math.random()}` });
    return { report, link: await share(who, { savedReportId: report.id }) };
  };
  const answers = {};
  const record = async (name, token) => {
    const res = await open(token);
    answers[name] = { status: res.status, body: res.body, cache: res.headers.get('cache-control'), robots: res.headers.get('x-robots-tag') };
  };
  await record('unknown', 'A'.repeat(43));
  await record('malformed', 'not a token!');
  await record('short', 'abc');
  await record('long', 'a'.repeat(5000));
  await record('undecodable', '%E0%A4%A');

  let made = await fresh();
  await ReportShareLink.updateOne({ _id: made.link.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await record('expired', tokenOf(made.link));

  made = await fresh();
  await call('Alice', 'POST', `/reports/share-links/${made.link.id}/revoke`);
  await record('revoked', tokenOf(made.link));

  made = await fresh('Dan');
  await User.updateOne({ _id: accounts.Dan.id }, { $set: { isActive: false } });
  await record('deactivated', tokenOf(made.link));
  await User.updateOne({ _id: accounts.Dan.id }, { $set: { isActive: true } });
  await open(tokenOf(made.link)).then((res) => assert.equal(res.status, 200)); // reactivated: open again, nothing was lost

  made = await fresh('Dan');
  await User.deleteOne({ _id: accounts.Dan.id });
  await record('deleted', tokenOf(made.link));
  await User.create({ _id: accounts.Dan.id, name: 'Dan', role: 'manager', tenantId: workspace._id, email: 'dan@share.test', passwordHash: 'unused' });

  made = await fresh('Dan');
  await User.updateOne({ _id: accounts.Dan.id }, { $set: { role: 'user' } });
  await record('demoted', tokenOf(made.link));
  await User.updateOne({ _id: accounts.Dan.id }, { $set: { role: 'manager' } });

  made = await fresh();
  await call('Alice', 'DELETE', `/reports/saved/${made.report.id}`);
  await record('report deleted', tokenOf(made.link));

  const board = await dash('Alice', [widget('w1', { config: CLIENTS })]);
  made = { link: await share('Alice', { dashboardId: board.id }) };
  await call('Alice', 'DELETE', `/reports/dashboards/${board.id}`);
  await record('dashboard deleted', tokenOf(made.link));

  made = await fresh();
  await Tenant.updateOne({ _id: workspace._id }, { $set: { isActive: false } });
  await record('workspace inactive', tokenOf(made.link));
  await Tenant.updateOne({ _id: workspace._id }, { $set: { isActive: true } });

  // Alice shares Carol’s workspace-wide report; Carol makes it private, so Alice can no longer see it.
  made = await fresh('Alice', 'Carol');
  await SavedReport.updateOne({ _id: made.report.id }, { $set: { visibility: 'private' } });
  await record('creator lost access', tokenOf(made.link));

  const expected = answers.unknown;
  assert.equal(expected.status, 404);
  assert.equal(expected.body.message, CLOSED);
  assert.deepEqual(Object.keys(expected.body).sort(), ['message', 'success']);
  for (const [name, answer] of Object.entries(answers)) assert.deepEqual(answer, expected, name);
  assert.equal(Object.keys(answers).length, 14);
});

test('the creator and a link in another workspace: ids and links never cross', async () => {
  const report = await save('Alice');
  const link = await share('Alice', { savedReportId: report.id });
  await call('Outsider', 'POST', `/reports/share-links/${link.id}/revoke`, undefined, 404);
  await call('Dan', 'POST', `/reports/share-links/${link.id}/revoke`, undefined, 404);
  await call('Outsider', 'POST', '/reports/share-links', { savedReportId: report.id, days: 7 }, 404);
  assert.deepEqual((await call('Outsider', 'GET', '/reports/share-links')), []);
  assert.equal((await open(tokenOf(link))).status, 200);
  await call('Admin', 'POST', '/reports/share-links/not-an-id/revoke', undefined, 404);
});

test('a money report shared by a manager who is then demoted stops opening', async () => {
  const report = await save('Carol', MONEY);
  const link = await share('Carol', { savedReportId: report.id });
  assert.equal((await open(tokenOf(link))).status, 200);
  await User.updateOne({ _id: accounts.Carol.id }, { $set: { role: 'user' } });
  const res = await open(tokenOf(link));
  assert.equal(res.status, 404);
  assert.equal(res.body.message, CLOSED);
  assert.ok(!JSON.stringify(res.body).includes('total'));
  await User.updateOne({ _id: accounts.Carol.id }, { $set: { role: 'manager' } });
});

test('listing: creators see their own, admins see all without any token, snapshots never appear', async () => {
  await ReportShareLink.deleteMany({});
  const report = await save('Alice');
  const mine = await share('Alice', { savedReportId: report.id });
  const theirs = await share('Dan', { savedReportId: report.id, days: 1 });
  const old = await share('Alice', { savedReportId: report.id, days: 30 });
  await ReportShareLink.updateOne({ _id: old.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await call('Alice', 'POST', `/reports/share-links/${theirs.id}/revoke`, undefined, 404);

  const alice = await call('Alice', 'GET', '/reports/share-links');
  assert.deepEqual(alice.map((l) => l.id).sort(), [mine.id, old.id].sort());
  const first = alice.find((l) => l.id === mine.id);
  assert.equal(first.token, tokenOf(mine));
  assert.equal(first.url, `/r/${tokenOf(mine)}`);
  assert.equal(first.creatorName, 'Alice');
  assert.equal(first.status, 'active');
  assert.equal(alice.find((l) => l.id === old.id).status, 'expired');
  assert.equal(first.views, 0);
  assert.ok(first.createdAt && first.expiresAt);

  const admin = await call('Admin', 'GET', '/reports/share-links');
  assert.equal(admin.length, 3);
  for (const entry of admin) {
    assert.equal(entry.token, undefined);
    assert.equal(entry.url, undefined);
    assert.equal(entry.snapshot, undefined);
    assert.equal(entry.data, undefined);
  }
  assert.equal(admin.find((l) => l.id === theirs.id).creatorName, 'Dan');
  const text = JSON.stringify(admin);
  for (const token of [tokenOf(mine), tokenOf(theirs), tokenOf(old)]) assert.ok(!text.includes(token));
  assert.ok(!JSON.stringify(alice).includes(tokenOf(theirs)));
  assert.deepEqual(await call('Bob', 'GET', '/reports/share-links'), []);
  assert.equal((await call('Dan', 'GET', '/reports/share-links')).length, 1);

  // An administrator’s own links show their own token, and only theirs.
  const adminLink = await share('Admin', { savedReportId: report.id });
  const again = await call('Admin', 'GET', '/reports/share-links');
  assert.equal(again.find((l) => l.id === adminLink.id).token, tokenOf(adminLink));
  assert.equal(again.filter((l) => l.token).length, 1);
});

test('revoking: the creator or an administrator; twice is harmless; it is audited once', async () => {
  const report = await save('Alice');
  const link = await share('Alice', { savedReportId: report.id });
  await call('Bob', 'POST', `/reports/share-links/${link.id}/revoke`, undefined, 404);
  await call('Carol', 'POST', `/reports/share-links/${link.id}/revoke`, undefined, 404);
  const first = await call('Alice', 'POST', `/reports/share-links/${link.id}/revoke`);
  assert.equal(first.status, 'revoked');
  assert.equal((await call('Alice', 'POST', `/reports/share-links/${link.id}/revoke`)).status, 'revoked');
  assert.equal((await call('Admin', 'POST', `/reports/share-links/${link.id}/revoke`)).status, 'revoked');
  assert.equal((await open(tokenOf(link))).status, 404);
  const other = await share('Alice', { savedReportId: report.id });
  assert.equal((await call('Admin', 'POST', `/reports/share-links/${other.id}/revoke`)).status, 'revoked');
  await settle();
  assert.equal(await AuditLog.countDocuments({ action: 'report.share_revoked', 'target.id': link.id }), 1);
  assert.equal(await AuditLog.countDocuments({ action: 'report.share_created', 'target.id': link.id }), 1);
});

test('two simultaneous views count two and write one audit entry; the token is in no entry', async () => {
  const report = await save('Alice');
  const link = await share('Alice', { savedReportId: report.id });
  const token = tokenOf(link);
  const both = await Promise.all([open(token), open(token)]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  await settle();
  assert.equal((await ReportShareLink.findById(link.id)).views, 2);
  assert.equal(await AuditLog.countDocuments({ action: 'report.share_viewed', 'target.id': link.id }), 1);
  await open(token);
  await settle();
  assert.equal(await AuditLog.countDocuments({ action: 'report.share_viewed', 'target.id': link.id }), 1); // within the hour
  assert.equal((await ReportShareLink.findById(link.id)).views, 3);
  // An hour later the next view is written again.
  await ReportShareLink.updateOne({ _id: link.id }, { $set: { auditedAt: new Date(Date.now() - 61 * 60_000) } });
  await open(token);
  await settle();
  assert.equal(await AuditLog.countDocuments({ action: 'report.share_viewed', 'target.id': link.id }), 2);
  const entries = await AuditLog.find({ 'target.id': link.id }).lean();
  assert.ok(entries.length >= 3);
  assert.ok(!JSON.stringify(entries).includes(token));
  const viewed = entries.find((e) => e.action === 'report.share_viewed');
  assert.equal(viewed.category, 'reports');
  assert.equal(viewed.actor.userId, undefined);
  // A closed link counts nothing and writes nothing.
  await call('Alice', 'POST', `/reports/share-links/${link.id}/revoke`);
  await open(token);
  await settle();
  assert.equal((await ReportShareLink.findById(link.id)).views, 4);
});

const walk = (value, visit, path = '') => {
  visit(value, path);
  if (Array.isArray(value)) value.forEach((v, i) => walk(v, visit, `${path}[${i}]`));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, visit, `${path}.${k}`);
};
function assertNothingInternal(payload, label) {
  const text = JSON.stringify(payload);
  assert.ok(!/[a-f0-9]{24}/i.test(text), `${label}: a record id leaked: ${text.match(/.{20}[a-f0-9]{24}.{10}/i)?.[0]}`);
  assert.ok(!/[^\s"@]+@[^\s"@]+\.[a-z]+/i.test(text), `${label}: an email leaked`);
  assert.ok(!/drill|tenant|savedReportId|dashboardId|createdBy|config|filters|"id"|"_id"/i.test(text), `${label}: an internal field leaked`);
  for (const id of [workspace._id, ...Object.values(accounts).map((a) => a.id)]) assert.ok(!text.includes(String(id)), `${label}: ${id}`);
  walk(payload, (v, path) => { if (typeof v === 'string') assert.ok(!/^\/(clients|projects|teams|documents|calendar)/.test(v), `${label}: a link at ${path}`); });
}

test('the public payload holds no ids, emails, drill links or tenant data: chart, table-like special and dashboard', async () => {
  const chart = await save('Alice', OWNERS, { name: 'By owner' });
  const special = await save('Alice', HEALTH, { name: 'Health', chart: 'table' });
  const money = await save('Alice', MONEY, { name: 'Money' });
  const board = await dash('Admin', [
    widget('first', { config: CLIENTS, chart: 'bar', title: 'Status' }),
    widget('second', { savedReportId: chart.id }),
    widget('third', { config: HEALTH, chart: 'table' }),
    widget('fourth', { config: { dataset: 'test-admin-only', measure: 'count' } }),
  ]);
  for (const [label, body] of [['chart', { savedReportId: chart.id }], ['special', { savedReportId: special.id }], ['money', { savedReportId: money.id }], ['dashboard', { dashboardId: board.id }]]) {
    const link = await share('Alice', body);
    const res = await open(tokenOf(link));
    assert.equal(res.status, 200, label);
    assertNothingInternal(res.body.data, label);
    assertNothingInternal(link.snapshot ?? {}, label); // never returned, and the stored copy is clean too
    const stored = await ReportShareLink.findById(link.id).lean();
    assertNothingInternal(stored.snapshot, `${label} stored`);
  }
  // What the page needs is still there.
  const owners = (await open(tokenOf(await share('Alice', { savedReportId: chart.id })))).body.data;
  assert.deepEqual(owners.data.result.rows.map((r) => r.keys.owner.label).sort(), ['Alice', 'Carol']);
  assert.ok(owners.data.result.rows.every((r) => typeof r.value === 'number'));
  assert.equal(owners.data.result.meta.measure, 'count');
  const health = (await open(tokenOf(await share('Alice', { savedReportId: special.id })))).body.data;
  assert.equal(health.data.chart, 'table');
  assert.deepEqual(health.data.result.rows.map((r) => r.label), ['Healthy', 'Needs attention', 'At risk']);
  assert.equal(health.data.result.atRisk, undefined);
  assert.equal(health.data.result.noContact, undefined);
  const money1 = (await open(tokenOf(await share('Alice', { savedReportId: money.id })))).body.data;
  assert.ok(Array.isArray(money1.data.result.meta.currencies));
  assert.ok(money1.data.result.rows.every((r) => !('currency' in r) || typeof r.currency === 'string'));
  // The dashboard drops the widget its creator can’t use, entirely, and keeps no widget ids.
  const dashboard = (await open(tokenOf(await share('Alice', { dashboardId: board.id })))).body.data;
  assert.equal(dashboard.data.kind, 'dashboard');
  assert.equal(dashboard.data.widgets.length, 3);
  assert.deepEqual(Object.keys(dashboard.data.widgets[0]).sort(), ['chart', 'h', 'result', 'title', 'w', 'x', 'y']);
  assert.ok(!JSON.stringify(dashboard).includes('first'));
  assert.ok(!JSON.stringify(dashboard).includes('test-admin-only'));
});

test('a dashboard whose widget the creator later loses access to stops opening', async () => {
  const board = await dash('Admin', [widget('a', { config: CLIENTS }), widget('b', { config: { dataset: 'test-admin-only', measure: 'count' } })]);
  const link = await share('Admin', { dashboardId: board.id });
  assert.equal((await open(tokenOf(link))).status, 200);
  await User.updateOne({ _id: accounts.Admin.id }, { $set: { role: 'manager' } });
  assert.equal((await open(tokenOf(link))).status, 404);
  await User.updateOne({ _id: accounts.Admin.id }, { $set: { role: 'admin' } });
  assert.equal((await open(tokenOf(link))).status, 200);
});

test('the link index expires old snapshots 90 days after the link ends, and the token is unique', async () => {
  const indexes = await ReportShareLink.collection.indexes();
  const ttl = indexes.find((i) => i.name === 'share_ttl');
  assert.equal(ttl.expireAfterSeconds, 90 * 24 * 3600);
  assert.deepEqual(ttl.key, { expiresAt: 1 });
  assert.equal(indexes.find((i) => i.name === 'share_token').unique, true);
});

test('shares are audited under reports and a person can hold only so many live links', async () => {
  await ReportShareLink.deleteMany({ createdBy: accounts.Dan.id });
  const report = await save('Dan');
  for (let i = 0; i < 25; i += 1) await share('Dan', { savedReportId: report.id, days: 1 });
  const refused = await raw('Dan', 'POST', '/reports/share-links', { savedReportId: report.id, days: 1 });
  assert.equal(refused.status, 422);
  await settle();
  assert.ok(await AuditLog.countDocuments({ action: 'report.share_created', category: 'reports', 'actor.userId': accounts.Dan.id }) >= 25);
});
