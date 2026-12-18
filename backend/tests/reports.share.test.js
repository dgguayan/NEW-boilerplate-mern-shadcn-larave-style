import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_reports_share_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { Client } = await import('../models/Client.model.js');
const { default: Project } = await import('../models/Project.model.js');
const { maskToken } = await import('../utils/maskToken.js');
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
  assert.equal(viewed.actor.role, 'public');
  assert.equal(viewed.target.type, 'share_link');
  assert.equal(viewed.target.label, 'Shared report');
  assert.equal(viewed.summary, 'Shared report “Shared report” was opened');
  assert.equal(viewed.tenantId.toString(), String(workspace._id));
  assert.deepEqual(entries.map((e) => e.action).sort(), ['report.share_created', 'report.share_viewed', 'report.share_viewed']);
  assert.ok(!JSON.stringify(entries).includes(token.slice(0, 12)));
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
    assert.equal(link.snapshot, undefined); // a snapshot is never returned by the API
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
  assert.deepEqual(Object.keys(dashboard.data.widgets[0]).sort(), ['chart', 'h', 'range', 'result', 'title', 'w', 'x', 'y']);
  assert.deepEqual(Object.keys(dashboard.data.widgets[0].range).sort(), ['end', 'label', 'start']);
  assert.match(dashboard.data.widgets[0].range.label, /\d{4}/);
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


// ---------------------------------------------------------------- fix round 1

// The frontend's own table and pivot helpers, loaded with the one alias import stubbed.
let frontend;
async function frontendFormat() {
  if (frontend) return frontend;
  const source = fs.readFileSync(new URL('../../frontend/src/components/reports/format.js', import.meta.url), 'utf8')
    .replace(/import \{ formatMoney \} from [^\n]+\n/, 'const formatMoney = (n, c) => `${c}${n}`\n');
  const file = path.join(os.tmpdir(), `reports-share-format-${process.pid}.mjs`);
  fs.writeFileSync(file, source);
  frontend = await import(`file://${file.replace(/\\/g, '/')}`);
  return frontend;
}
const shape = (view) => view.rows.map((r) => ({ ...r, drill: null }));

async function sharedAndSigned(actor, config, extra = {}) {
  const report = await save(actor, config, extra);
  const link = await share(actor, { savedReportId: report.id });
  const shared = (await open(tokenOf(link))).body.data.data.result;
  const signed = await call(actor, 'POST', '/reports/query', { ...config, zone: 'UTC' });
  return { shared, signed, link };
}

test('a shared chart groups exactly like the signed-in one: two groupings, and a month series by status', async () => {
  const { tableOf, pivot } = await frontendFormat();
  await Client.create({ tenantId: workspace._id, name: 'Lead client', status: 'lead', ownerId: accounts.Alice.id });
  const configs = [
    { dataset: 'clients', measure: 'count', groupBy: ['owner', 'status'], range: { preset: 'last90' } },
    { dataset: 'clients', measure: 'count', groupBy: ['status'], interval: 'month', range: { preset: 'last90' } },
    CLIENTS,
  ];
  for (const config of configs) {
    const { shared, signed } = await sharedAndSigned('Alice', config);
    const a = pivot(shared);
    const b = pivot(signed);
    // A public copy holds opaque group values, so its series are keyed on those; names and figures are the same.
    assert.deepEqual(a.series.map((s) => s.label), b.series.map((s) => s.label), JSON.stringify(config.groupBy));
    assert.equal(a.rows.length, b.rows.length);
    const drawn = ({ rows, series }) => rows.map((r) => [r.label, r.value, ...series.map((s) => r[s.key])]);
    assert.deepEqual(drawn(a), drawn(b));
    assert.deepEqual(tableOf(shared).rows.map((r) => [r.label, r.value]), tableOf(signed).rows.map((r) => [r.label, r.value]));
    assert.equal(new Set(tableOf(shared).rows.map((r) => r.key)).size, new Set(tableOf(signed).rows.map((r) => r.key)).size);
  }
  // The time bucket keeps its date value; other groups carry opaque ones.
  const { shared } = await sharedAndSigned('Alice', configs[1]);
  assert.match(shared.rows[0].keys.date.value, /^\d{4}-\d{2}/);
  assert.match(shared.rows[0].keys.status.value, /^~\d+$/);
  await Client.deleteOne({ name: 'Lead client' });
});

test('two people with the same name stay two groups', async () => {
  const twins = [];
  for (const email of ['twin1@share.test', 'twin2@share.test']) twins.push(await User.create({ name: 'Twin', role: 'user', tenantId: workspace._id, email, passwordHash: 'unused' }));
  const clients = [];
  for (const [i, twin] of twins.entries()) clients.push(await Client.create({ tenantId: workspace._id, name: `Twin client ${i}`, status: 'active', ownerId: twin._id }));
  const { shared, signed } = await sharedAndSigned('Alice', { dataset: 'clients', measure: 'count', groupBy: ['owner'], range: { preset: 'last90' } });
  const pair = (result) => result.rows.filter((r) => r.keys.owner.label === 'Twin');
  assert.equal(pair(signed).length, 2);
  assert.equal(pair(shared).length, 2);
  assert.notEqual(pair(shared)[0].keys.owner.value, pair(shared)[1].keys.owner.value);
  assertNothingInternal(shared, 'twins');
  await Client.deleteMany({ _id: { $in: clients.map((c) => c._id) } });
  await User.deleteMany({ _id: { $in: twins.map((t) => t._id) } });
});

test('the sanitising is stable: a second pass changes nothing', async () => {
  const { publicData } = await import('../services/reports/share.js');
  const { shared } = await sharedAndSigned('Alice', { dataset: 'clients', measure: 'count', groupBy: ['owner', 'status'], range: { preset: 'last90' } });
  const data = { kind: 'report', chart: 'bar', result: shared };
  assert.deepEqual(publicData(data), data);
});

test('an EUR-filtered project budget keeps its currency', async () => {
  const { tableOf } = await frontendFormat();
  const euro = await Client.create({ tenantId: workspace._id, name: 'Euro Co', currency: 'EUR' }); // a project's currency is its client's
  const dollar = await Client.create({ tenantId: workspace._id, name: 'Dollar Co', currency: 'USD' });
  await Project.create({ tenantId: workspace._id, title: 'Euro job', createdBy: accounts.Alice.id, clientId: euro._id, budget: 150, spent: 40 });
  await Project.create({ tenantId: workspace._id, title: 'Dollar job', createdBy: accounts.Alice.id, clientId: dollar._id, budget: 100, spent: 10 });
  const { shared, signed } = await sharedAndSigned('Alice', { dataset: 'projectBudget', measure: 'count', filters: { currency: 'EUR' }, range: { preset: 'last90' } });
  assert.equal(shared.meta.currency, 'EUR');
  assert.deepEqual(shared.meta.currencies, signed.meta.currencies);
  assert.deepEqual(shared.rows.map((r) => [r.label, r.value, r.currency]), [['Euro job', 40, 'EUR']]);
  assert.deepEqual(tableOf(shared, { currency: shared.meta.currency }).rows.map((r) => r.value), [40]);
  assert.equal(shared.totals.value, signed.totals.value);
  assert.deepEqual(shared.totals.byCurrency, signed.totals.byCurrency);
  assertNothingInternal(shared, 'projectBudget');
});

test('a dashboard link closes when a saved report behind one of its widgets is made private or deleted', async () => {
  for (const how of ['private', 'deleted']) {
    const behind = await save('Carol', CLIENTS, { name: `Behind ${how}` });
    const board = await dash('Alice', [widget('a', { config: CLIENTS }), widget('b', { savedReportId: behind.id })]);
    const link = await share('Alice', { dashboardId: board.id });
    assert.equal((await open(tokenOf(link))).status, 200);
    const other = await share('Alice', { dashboardId: (await dash('Alice', [widget('a', { config: CLIENTS })])).id });
    if (how === 'private') await SavedReport.updateOne({ _id: behind.id }, { $set: { visibility: 'private' } });
    else await call('Carol', 'DELETE', `/reports/saved/${behind.id}`);
    const closed = await open(tokenOf(link));
    assert.equal(closed.status, 404, how);
    assert.equal(closed.body.message, CLOSED);
    assert.equal((await open(tokenOf(other))).status, 200); // other links are unaffected
    // Even after the dashboard drops that widget, the stored ids still decide.
    const mine = await call('Alice', 'GET', '/reports/share-links');
    assert.equal(mine.find((l) => l.id === link.id).status, 'unavailable');
  }
});

test('a widget that fails is a 422 and stores nothing; a widget the creator can’t use is just left out', async () => {
  const before = await ReportShareLink.countDocuments();
  const jobs = await import('../services/reports/jobs.js');
  register({
    key: 'test-boom', label: 'Boom', module: 'clients', kind: 'dataset', money: false,
    source: async () => { throw new Error('boom'); },
    dateFields: ['createdAt'], defaultDateField: 'createdAt', dimensions: {}, measures: { count: { label: 'Count', op: 'count' } }, filters: [],
  });
  const board = await dash('Alice', [widget('a', { config: CLIENTS }), widget('b', { config: { dataset: 'test-boom', measure: 'count' } })]);
  const res = await raw('Alice', 'POST', '/reports/share-links', { dashboardId: board.id, days: 7 });
  assert.equal(res.status, 422);
  assert.match(res.body.message, /try again/i);
  assert.equal(await ReportShareLink.countDocuments(), before);
  assert.ok(jobs.computeFor); // shared with the schedules
});

test('creating a dashboard link says how many widgets were left out because the creator can’t use them', async () => {
  // An administrator’s dashboard, shared by a manager who can’t run two of its widgets.
  const board = await dash('Admin', [widget('a', { config: CLIENTS }), widget('b', { config: { dataset: 'test-admin-only', measure: 'count' } }), widget('c', { config: { dataset: 'test-admin-only', measure: 'count' } })]);
  const made = await call('Alice', 'POST', '/reports/share-links', { dashboardId: board.id, days: 7 }, 201);
  assert.equal(made.leftOut, 2);
  const whole = await dash('Alice', [widget('a', { config: CLIENTS })]);
  assert.equal((await call('Alice', 'POST', '/reports/share-links', { dashboardId: whole.id, days: 7 }, 201)).leftOut, 0);
  // Only on the answer to creating: the list and the public page carry no such count.
  const listed = (await call('Alice', 'GET', '/reports/share-links')).find((l) => l.id === made.id);
  assert.equal(listed.leftOut, undefined);
  const opened = await raw(null, 'GET', `/public/reports/${made.token}`);
  assert.equal(JSON.stringify(opened.body).includes('leftOut'), false);
});

test('the list says "unavailable" for a live link that no longer opens, and "active" for one that does', async () => {
  await ReportShareLink.deleteMany({ createdBy: accounts.Dan.id });
  const report = await save('Dan');
  const good = await share('Dan', { savedReportId: report.id, days: 1 });
  const bad = await share('Dan', { savedReportId: report.id, days: 1 });
  await SavedReport.updateOne({ _id: report.id }, { $set: { deletedAt: new Date() } });
  let list = await call('Dan', 'GET', '/reports/share-links');
  assert.equal(list.find((l) => l.id === good.id).status, 'unavailable');
  await SavedReport.updateOne({ _id: report.id }, { $set: { deletedAt: null } });
  await Tenant.updateOne({ _id: workspace._id }, { $set: { isActive: false } });
  list = await call('Admin', 'GET', '/reports/share-links').catch(() => null);
  await Tenant.updateOne({ _id: workspace._id }, { $set: { isActive: true } });
  list = await call('Dan', 'GET', '/reports/share-links');
  assert.equal(list.find((l) => l.id === bad.id).status, 'active');
  await User.updateOne({ _id: accounts.Dan.id }, { $set: { role: 'user' } });
  list = await call('Dan', 'GET', '/reports/share-links');
  assert.equal(list.find((l) => l.id === bad.id).status, 'unavailable');
  await User.updateOne({ _id: accounts.Dan.id }, { $set: { role: 'manager' } });
  await call('Dan', 'POST', `/reports/share-links/${bad.id}/revoke`);
  assert.equal((await call('Dan', 'GET', '/reports/share-links')).find((l) => l.id === bad.id).status, 'revoked');
});

test('revoking drops the stored snapshot but keeps the title and dates', async () => {
  const report = await save('Alice', CLIENTS, { name: 'Kept title' });
  const link = await share('Alice', { savedReportId: report.id });
  const revoked = await call('Alice', 'POST', `/reports/share-links/${link.id}/revoke`);
  assert.equal(revoked.title, 'Kept title');
  const stored = await ReportShareLink.findById(link.id).select('+checks').lean();
  assert.deepEqual(stored.snapshot.data, {});
  assert.equal(stored.snapshot.title, 'Kept title');
  assert.deepEqual(stored.checks, []);
  assert.ok(stored.expiresAt && stored.snapshot.takenAt);
});

test('the workspace slug "reports" keeps its public events; a real bad token still gets the closed 404', async () => {
  const slugged = await Tenant.create({ name: 'Reports Co', slug: 'reports' });
  const events = await raw(null, 'GET', '/public/reports/events');
  assert.notEqual(events.body.message, CLOSED);
  assert.equal(events.status, 422); // the events route asked for its date range, so it answered
  const ics = await raw(null, 'GET', '/public/reports/calendar.ics');
  assert.notEqual(ics.body?.message, CLOSED);
  assert.equal((await raw(null, 'GET', '/public/reports/eventsx')).body.message, CLOSED);
  await Tenant.deleteOne({ _id: slugged._id });
});

test('the access log masks the token in the path and in a referrer, whatever the case', () => {
  const token = 'Abc_def-GHI0123456789abcdefghijklmnopqrstuv';
  for (const text of [`/api/public/reports/${token}`, `/api/public/reports/${token}?x=1`, `/API/Public/reports/${token}`, `https://app.example.com/r/${token}`, `https://app.example.com/R/${token}?a=b`, `http://localhost:5173/r/${token}#top`]) {
    const out = maskToken(text);
    assert.ok(!out.includes(token), out);
    assert.ok(out.includes(':token'), out);
  }
  assert.equal(maskToken('/api/clients/123'), '/api/clients/123');
  assert.equal(maskToken(undefined), undefined);
  assert.equal(maskToken('/api/public/reports/events'), '/api/public/reports/:token'); // masked too: harmless, and a token can't be told apart
});

test('labels: a name like logo@2x.png is kept, an email is "Hidden", and so is the title', async () => {
  const { publicData } = await import('../services/reports/share.js');
  const out = publicData({ kind: 'report', chart: 'bar', result: { rows: [
    { keys: { client: { value: 'abc', label: 'logo@2x.png' } }, value: 1 },
    { keys: { client: { value: 'def', label: 'jo@acme.com' } }, value: 2 },
  ] } });
  assert.deepEqual(out.result.rows.map((r) => r.keys.client.label), ['logo@2x.png', 'Hidden']);
  const report = await save('Alice', CLIENTS, { name: 'Mail jo@acme.com' });
  const link = await share('Alice', { savedReportId: report.id });
  assert.equal((await open(tokenOf(link))).body.data.title, 'Hidden');
});

test('a dashboard share gives each widget its own period only when the dashboard sets none, and an old copy without it still opens', async () => {
  const own = await dash('Admin', [widget('a', { config: { ...CLIENTS, range: { preset: 'last30' } }, chart: 'bar', title: 'Own' })], { range: { preset: 'last90' } });
  const withRange = (await open(tokenOf(await share('Alice', { dashboardId: own.id })))).body.data;
  assert.equal(withRange.data.widgets[0].range, undefined);
  const free = await dash('Admin', [widget('a', { config: { ...CLIENTS, range: { preset: 'last30' } }, chart: 'bar', title: 'Free' })]);
  const link = await share('Alice', { dashboardId: free.id });
  assert.ok((await open(tokenOf(link))).body.data.data.widgets[0].range.label);
  // A copy made before widgets kept a period has none, and opens as it did.
  await ReportShareLink.updateOne({ _id: link.id }, { $unset: { 'snapshot.data.widgets.0.range': '' } });
  const old = await open(tokenOf(link));
  assert.equal(old.status, 200);
  assert.equal(old.body.data.data.widgets[0].range, undefined);
});
