import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_reports_library_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { Client } = await import('../models/Client.model.js');
const { Team, TeamMember } = await import('../models/Team.model.js');
const { SavedReport, ReportFavorite, ReportDashboard, ReportPref, ReportNote } = await import('../models/Report.model.js');
const { default: AuditLog } = await import('../models/AuditLog.model.js');
const { register } = await import('../services/reports/catalog.js');
const { signAccessToken } = await import('../utils/jwt.js');

const accounts = {};
let workspace;
let teamA;
let teamB;
let server;
let base;

const MONEY = { dataset: 'test-money', measure: 'total', range: { preset: 'last90' } };
const CLIENTS = { dataset: 'clients', measure: 'count', groupBy: ['status'], range: { preset: 'last90' } };

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([SavedReport, ReportFavorite, ReportDashboard, ReportPref, ReportNote, Tenant, User, TeamMember].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-library-test' });
  const external = await Tenant.create({ name: 'Other', slug: 'other-library-test' });
  for (const [name, role, tenant] of [['Alice', 'manager', workspace], ['Bob', 'user', workspace], ['Carol', 'manager', workspace], ['Dan', 'manager', workspace],
    ['Admin', 'admin', workspace], ['Outsider', 'admin', external]]) {
    const account = await User.create({ name, role, tenantId: tenant._id, email: `${name.toLowerCase()}@library.test`, passwordHash: 'unused' });
    accounts[name] = { id: String(account._id), tenantId: tenant._id, token: signAccessToken({ userId: account._id, role, tenantId: tenant._id, name }) };
  }
  const makeTeam = (name) => Team.create({ tenantId: workspace._id, name, nameKey: name.toLowerCase(), ownerId: accounts.Admin.id, visibility: 'private' });
  teamA = await makeTeam('Team A');
  teamB = await makeTeam('Team B');
  const join = (team, who, extra = {}) => TeamMember.create({ tenantId: workspace._id, teamId: team._id, userId: accounts[who].id, role: 'member', joinedAt: new Date(), ...extra });
  await join(teamA, 'Alice');
  await join(teamA, 'Bob');
  await join(teamA, 'Carol', { leftAt: new Date() }); // a former member
  await join(teamB, 'Dan');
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
  await Client.create({ tenantId: workspace._id, name: 'Seed client', status: 'active' });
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
const save = (actor, extra = {}, status = 201) => call(actor, 'POST', '/reports/saved', { name: 'Report', config: CLIENTS, ...extra }, status);
const dash = (actor, extra = {}, status = 201) => call(actor, 'POST', '/reports/dashboards', { name: 'Board', widgets: [], ...extra }, status);
const widget = (id, extra = {}) => ({ id, x: 0, y: 0, w: 4, h: 3, ...extra });
const ids = (list) => list.map((r) => r.id);

test('requires sign-in and a valid report config', async () => {
  await call(null, 'GET', '/reports/saved', undefined, 401);
  assert.equal((await raw('Alice', 'POST', '/reports/saved', { config: CLIENTS })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/saved', { name: 'x'.repeat(81), config: CLIENTS })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/saved', { name: 'x', config: { ...CLIENTS, measure: 'nope' } })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/saved', { name: 'x', config: { ...CLIENTS, groupBy: ['nope'] } })).status, 422);
});

test('a private report is invisible to others', async () => {
  const mine = await save('Alice', { name: 'Private one' });
  assert.equal(mine.visibility, 'private');
  assert.equal(mine.mine, true);
  await call('Bob', 'GET', `/reports/saved/${mine.id}`, undefined, 404);
  await call('Bob', 'POST', `/reports/saved/${mine.id}/run`, {}, 404);
  assert.ok(!ids(await call('Bob', 'GET', '/reports/saved?scope=shared')).includes(mine.id));
  assert.ok(!ids(await call('Bob', 'GET', '/reports/saved?scope=mine')).includes(mine.id));
  assert.ok(ids(await call('Alice', 'GET', '/reports/saved?scope=mine')).includes(mine.id));
  assert.ok(!ids(await call('Admin', 'GET', '/reports/saved?scope=shared')).includes(mine.id));
});

test('a team report is visible to a member and not to a former member or an outsider', async () => {
  const shared = await save('Alice', { name: 'Team one', visibility: 'team', teamId: String(teamA._id) });
  assert.equal(shared.teamId, String(teamA._id));
  await call('Bob', 'GET', `/reports/saved/${shared.id}`);
  assert.ok(ids(await call('Bob', 'GET', '/reports/saved?scope=shared')).includes(shared.id));
  await call('Carol', 'GET', `/reports/saved/${shared.id}`, undefined, 404);
  await call('Dan', 'GET', `/reports/saved/${shared.id}`, undefined, 404);
  // Leaving the team takes the report away.
  await TeamMember.updateOne({ tenantId: workspace._id, teamId: teamA._id, userId: accounts.Bob.id }, { leftAt: new Date() });
  await call('Bob', 'GET', `/reports/saved/${shared.id}`, undefined, 404);
  await TeamMember.updateOne({ tenantId: workspace._id, teamId: teamA._id, userId: accounts.Bob.id }, { leftAt: null });
  await call('Bob', 'GET', `/reports/saved/${shared.id}`);
  const wide = await save('Alice', { name: 'Everyone', visibility: 'tenant' });
  await call('Dan', 'GET', `/reports/saved/${wide.id}`);
});

test('team sharing needs a team the caller belongs to, and leaving team clears teamId', async () => {
  await save('Alice', { visibility: 'team' }, 422);
  await save('Alice', { visibility: 'team', teamId: String(teamB._id) }, 422);
  await save('Alice', { visibility: 'team', teamId: String(new mongoose.Types.ObjectId()) }, 422);
  await save('Admin', { visibility: 'team', teamId: String(teamB._id) });
  const item = await save('Alice', { visibility: 'team', teamId: String(teamA._id) });
  const back = await call('Alice', 'PATCH', `/reports/saved/${item.id}`, { visibility: 'tenant' });
  assert.equal(back.visibility, 'tenant');
  assert.equal(back.teamId, null);
  assert.equal((await SavedReport.findById(item.id).lean()).teamId, null);
  await call('Alice', 'PATCH', `/reports/saved/${item.id}`, { visibility: 'team', teamId: String(teamB._id) }, 422);
  const priv = await save('Alice', { visibility: 'private', teamId: String(teamA._id) });
  assert.equal(priv.teamId, null);
});

test('a viewer without money access gets unavailable "money", with nothing else', async () => {
  const item = await save('Alice', { name: 'Money', config: MONEY, visibility: 'tenant' });
  const ok = await call('Alice', 'POST', `/reports/saved/${item.id}/run`, {});
  assert.ok(ok.totals && !ok.unavailable);
  const run = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { zone: 'UTC' });
  assert.deepEqual(run, { unavailable: true, reason: 'money' });
  await call('Bob', 'GET', `/reports/saved/${item.id}`);
});

test('a dataset the viewer’s role may not use gives unavailable "access"', async () => {
  const item = await save('Admin', { name: 'Admin only', config: { dataset: 'test-admin-only', measure: 'count', range: { preset: 'last90' } }, visibility: 'tenant' });
  assert.deepEqual(await call('Alice', 'POST', `/reports/saved/${item.id}/run`, {}), { unavailable: true, reason: 'access' });
  assert.ok((await call('Admin', 'POST', `/reports/saved/${item.id}/run`, {})).totals);
});

test('saving a config the caller can’t access is refused with the engine’s 403', async () => {
  const money = await raw('Bob', 'POST', '/reports/saved', { name: 'x', config: MONEY });
  assert.equal(money.status, 403);
  assert.equal(money.body.message, 'You don’t have access to money figures.');
  const role = await raw('Alice', 'POST', '/reports/saved', { name: 'x', config: { dataset: 'test-admin-only', measure: 'count' } });
  assert.equal(role.status, 403);
  const mine = await save('Bob', { name: 'Bob own' });
  await call('Bob', 'PATCH', `/reports/saved/${mine.id}`, { config: MONEY }, 403);
  await save('Alice', { config: { dataset: 'no-such', measure: 'x' } }, 404);
});

test('running a saved report applies the viewer’s range and filters', async () => {
  const item = await save('Alice', { name: 'Run me', visibility: 'tenant' });
  const run = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { range: { preset: 'last7' }, filters: { status: 'lead' }, zone: 'Asia/Manila' });
  assert.equal(run.totals.value, 0);
  const all = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, {});
  assert.equal(all.totals.value, 1);
  await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { zone: 'Mars/Base' }, 422);
  await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { filters: { _asOf: 'x' } }, 422);
});

test('a saved comparison runs unless the reader sends another, or null for none', async () => {
  const item = await save('Alice', { name: 'Compared', visibility: 'tenant', config: { ...CLIENTS, compare: 'previous' } });
  const own = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, {});
  assert.ok(own.previousTotals, 'the saved comparison applies when none is sent');
  const year = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { compare: 'year' });
  assert.ok(year.previousTotals);
  const none = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { compare: null });
  assert.equal(none.previousTotals, undefined);
  await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { compare: 'sideways' }, 422);
  const plain = await save('Alice', { name: 'Uncompared', visibility: 'tenant' });
  assert.ok((await call('Bob', 'POST', `/reports/saved/${plain.id}/run`, { compare: 'previous' })).previousTotals);
});

test('a reader can switch off a saved filter for one run, and the saved report is unchanged', async () => {
  const item = await save('Alice', { name: 'Leads only', visibility: 'tenant', config: { ...CLIENTS, filters: { status: 'lead', tier: 'standard' } } });
  const narrowed = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, {});
  const none = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { omit: ['status', 'tier'] });
  assert.ok(none.totals.value > narrowed.totals.value, 'dropping the saved filters widens the run');
  const replaced = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { omit: ['status'], filters: { status: 'lead' } });
  assert.ok(replaced.totals.value <= none.totals.value);
  await call('Bob', 'POST', `/reports/saved/${item.id}/run`, { omit: ['_asOf'] }, 422);
  assert.deepEqual((await call('Bob', 'GET', `/reports/saved/${item.id}`)).config.filters, { status: 'lead', tier: 'standard' });
});

test('a special report runs with a compare override, or none', async () => {
  const item = await save('Alice', { name: 'Lifecycle', visibility: 'tenant', config: { dataset: 'clientLifecycle', measure: 'count', range: { preset: 'last90' } } });
  for (const body of [{}, { compare: 'previous' }, { compare: null }]) {
    const run = await call('Bob', 'POST', `/reports/saved/${item.id}/run`, body);
    assert.ok(!run.unavailable, JSON.stringify(body));
  }
});

test('only the owner or an administrator can change or delete a report', async () => {
  const item = await save('Alice', { name: 'Alice’s', visibility: 'tenant' });
  await call('Bob', 'PATCH', `/reports/saved/${item.id}`, { name: 'Hacked' }, 403);
  await call('Bob', 'DELETE', `/reports/saved/${item.id}`, undefined, 403);
  const seen = await call('Bob', 'GET', `/reports/saved/${item.id}`);
  assert.equal(seen.canEdit, false);
  assert.equal(seen.name, 'Alice’s');
  const edited = await call('Admin', 'PATCH', `/reports/saved/${item.id}`, { name: 'Renamed' });
  assert.equal(edited.name, 'Renamed');
  await call('Admin', 'DELETE', `/reports/saved/${item.id}`);
  await call('Alice', 'GET', `/reports/saved/${item.id}`, undefined, 404);
  const again = await save('Alice', { name: 'Alice’s again', visibility: 'tenant' });
  await call('Alice', 'DELETE', `/reports/saved/${again.id}`);
  await call('Alice', 'GET', `/reports/saved/${again.id}`, undefined, 404);
});

test('favorites list, and deleted reports vanish from every list', async () => {
  const a = await save('Alice', { name: 'Fav A', visibility: 'tenant' });
  const b = await save('Alice', { name: 'Fav B', visibility: 'tenant' });
  assert.deepEqual(await call('Bob', 'PUT', `/reports/saved/${a.id}/favorite`, { favorite: true }), { favorite: true });
  await call('Bob', 'PUT', `/reports/saved/${a.id}/favorite`, { favorite: true }); // idempotent
  await call('Bob', 'PUT', `/reports/saved/${b.id}/favorite`, { favorite: 'maybe' }, 422);
  const favorites = await call('Bob', 'GET', '/reports/saved?scope=favorites');
  assert.deepEqual(ids(favorites), [a.id]);
  assert.equal(favorites[0].favorite, true);
  assert.deepEqual(ids(await call('Alice', 'GET', '/reports/saved?scope=favorites')), []);
  await call('Bob', 'PUT', `/reports/saved/${a.id}/favorite`, { favorite: false });
  assert.deepEqual(ids(await call('Bob', 'GET', '/reports/saved?scope=favorites')), []);
  await call('Bob', 'PUT', `/reports/saved/${a.id}/favorite`, { favorite: true });
  await call('Alice', 'DELETE', `/reports/saved/${a.id}`);
  assert.deepEqual(ids(await call('Bob', 'GET', '/reports/saved?scope=favorites')), []);
  assert.ok(!ids(await call('Bob', 'GET', '/reports/saved?scope=shared')).includes(a.id));
  assert.ok((await SavedReport.findById(a.id).lean()).deletedAt, 'a soft delete keeps the document');
  await call('Bob', 'PUT', `/reports/saved/${a.id}/favorite`, { favorite: true }, 404);
});

test('duplicate makes a private copy owned by the caller', async () => {
  const item = await save('Alice', { name: 'Original', visibility: 'tenant', description: 'about' });
  const copy = await call('Bob', 'POST', `/reports/saved/${item.id}/duplicate`, undefined, 201);
  assert.notEqual(copy.id, item.id);
  assert.equal(copy.ownerId, accounts.Bob.id);
  assert.equal(copy.visibility, 'private');
  assert.equal(copy.teamId, null);
  assert.equal(copy.name, 'Copy of Original');
  assert.equal(copy.config.measure, 'count');
  await call('Alice', 'GET', `/reports/saved/${copy.id}`, undefined, 404);
  const money = await save('Alice', { config: MONEY, visibility: 'tenant' });
  await call('Bob', 'POST', `/reports/saved/${money.id}/duplicate`, undefined, 403);
});

test('q search treats regex characters literally', async () => {
  await save('Alice', { name: 'Plain name' });
  await save('Alice', { name: 'Cost (USD) v1.0' });
  const paren = await call('Alice', 'GET', `/reports/saved?scope=mine&q=${encodeURIComponent('(USD')}`);
  assert.deepEqual(paren.map((r) => r.name), ['Cost (USD) v1.0']);
  const dot = await call('Alice', 'GET', `/reports/saved?scope=mine&q=${encodeURIComponent('.')}`);
  assert.deepEqual(dot.map((r) => r.name), ['Cost (USD) v1.0']);
  assert.deepEqual(await call('Alice', 'GET', `/reports/saved?scope=mine&q=${encodeURIComponent('.*')}`), []);
  assert.equal((await call('Alice', 'GET', `/reports/saved?scope=mine&q=${encodeURIComponent('plain')}`)).length, 1);
});

test('notes: 200 character limit, visibility and who can delete', async () => {
  const item = await save('Alice', { name: 'Noted', visibility: 'tenant' });
  const hidden = await save('Alice', { name: 'Noted private' });
  assert.equal((await raw('Bob', 'POST', `/reports/saved/${item.id}/notes`, { date: '2026-03-01', text: 'x'.repeat(201) })).status, 422);
  await call('Bob', 'POST', `/reports/saved/${item.id}/notes`, { date: '2026-03-01', text: '' }, 422);
  await call('Bob', 'POST', `/reports/saved/${hidden.id}/notes`, { date: '2026-03-01', text: 'hi' }, 404);
  const mine = await call('Bob', 'POST', `/reports/saved/${item.id}/notes`, { date: '2026-03-01', text: 'x'.repeat(200) }, 201);
  const other = await call('Alice', 'POST', `/reports/saved/${item.id}/notes`, { date: '2026-02-01', text: 'launch' }, 201);
  const list = await call('Dan', 'GET', `/reports/saved/${item.id}/notes`);
  assert.deepEqual(ids(list), [other.id, mine.id]);
  assert.equal(list[0].canDelete, false);
  await call('Dan', 'GET', `/reports/saved/${hidden.id}/notes`, undefined, 404);
  await call('Dan', 'DELETE', `/reports/notes/${mine.id}`, undefined, 403);
  await call('Bob', 'DELETE', `/reports/notes/${other.id}`, undefined, 403);
  await call('Bob', 'DELETE', `/reports/notes/${mine.id}`); // the author
  await call('Alice', 'DELETE', `/reports/notes/${other.id}`); // the report's owner
  const third = await call('Bob', 'POST', `/reports/saved/${item.id}/notes`, { date: '2026-03-02', text: 'again' }, 201);
  await call('Admin', 'DELETE', `/reports/notes/${third.id}`); // an administrator
  await call('Bob', 'DELETE', `/reports/notes/${third.id}`, undefined, 404);
});

test('notes on a report the reader can’t run are not read or written, but their own can go', async () => {
  const item = await save('Alice', { name: 'Money notes', config: MONEY, visibility: 'tenant' });
  await call('Alice', 'POST', `/reports/saved/${item.id}/notes`, { date: '2026-03-01', text: 'USD 12,000 from Globex' }, 201);
  assert.deepEqual(await call('Bob', 'GET', `/reports/saved/${item.id}/notes`), []);
  await call('Bob', 'POST', `/reports/saved/${item.id}/notes`, { date: '2026-03-01', text: 'hi' }, 403);
  // Written while Bob could still run it (he was a manager then).
  const own = await ReportNote.create({ tenantId: workspace._id, savedReportId: item.id, date: new Date(), text: 'mine', createdBy: accounts.Bob.id });
  await call('Bob', 'DELETE', `/reports/notes/${own._id}`);
  assert.equal((await call('Alice', 'GET', `/reports/saved/${item.id}/notes`)).length, 1);
});

test('a saved report the reader can’t run keeps its name, and nothing of what it asks', async () => {
  const item = await save('Alice', { name: 'Quarterly money', description: 'Globex owes the most', config: MONEY, visibility: 'tenant' });
  const open = await save('Alice', { name: 'Quarterly clients', description: 'By status', config: CLIENTS, visibility: 'tenant' });
  const hidden = { unavailable: true, reason: 'money', config: undefined, description: undefined, name: 'Quarterly money' };
  const seen = (r) => ({ unavailable: r.unavailable, reason: r.reason, config: r.config, description: r.description, name: r.name });
  const list = await call('Bob', 'GET', '/reports/saved?scope=shared');
  assert.deepEqual(seen(list.find((r) => r.id === item.id)), hidden);
  assert.deepEqual(seen(await call('Bob', 'GET', `/reports/saved/${item.id}`)), hidden);
  const full = await call('Bob', 'GET', `/reports/saved/${open.id}`);
  assert.deepEqual([full.unavailable, full.description, full.config.dataset], [undefined, 'By status', 'clients']);
  assert.equal((await call('Carol', 'GET', `/reports/saved/${item.id}`)).config.dataset, 'test-money');
  // A search finds it by name, never by words only its description has.
  const find = async (who, q) => (await call(who, 'GET', `/reports/saved?scope=shared&q=${q}`)).map((r) => r.id);
  assert.ok((await find('Bob', 'quarterly')).includes(item.id));
  assert.ok(!(await find('Bob', 'globex')).includes(item.id));
  assert.ok((await find('Carol', 'globex')).includes(item.id));
});

test('dashboards: 24 widgets at most, validated layout, saved reports must be visible', async () => {
  const many = Array.from({ length: 25 }, (_, i) => widget(`w${i}`, { config: CLIENTS }));
  assert.equal((await raw('Alice', 'POST', '/reports/dashboards', { name: 'Big', widgets: many })).status, 422);
  const ok = await dash('Alice', { widgets: many.slice(0, 24) });
  assert.equal(ok.widgets.length, 24);
  for (const bad of [{ w: 13 }, { w: 0 }, { h: 9 }, { x: -1 }]) {
    assert.equal((await raw('Alice', 'POST', '/reports/dashboards', { name: 'Bad', widgets: [widget('a', { config: CLIENTS, ...bad })] })).status, 422);
  }
  assert.equal((await raw('Alice', 'POST', '/reports/dashboards', { name: 'Bad', widgets: [widget('a')] })).status, 422, 'a widget needs a report or a config');
  assert.equal((await raw('Alice', 'POST', '/reports/dashboards', { name: 'Bad', widgets: [widget('a', { config: CLIENTS }), widget('a', { config: CLIENTS })] })).status, 422, 'duplicate widget ids');
  const priv = await save('Alice', { name: 'Alice private' });
  assert.equal((await raw('Bob', 'POST', '/reports/dashboards', { name: 'Peek', widgets: [widget('a', { savedReportId: priv.id })] })).status, 422);
  await dash('Alice', { widgets: [widget('a', { savedReportId: priv.id })] });
  assert.equal((await raw('Bob', 'POST', '/reports/dashboards', { name: 'Money', widgets: [widget('a', { config: MONEY })] })).status, 403);
  assert.equal((await raw('Bob', 'POST', '/reports/dashboards', { name: 'Hidden', widgets: [widget('a', { config: { ...CLIENTS, dateField: '_asOf' } })] })).status, 422);
});

test('a dashboard hides a widget the viewer can’t use and leaks nothing about it', async () => {
  const secret = await save('Alice', { name: 'Secret revenue plan', description: 'confidential', config: MONEY });
  const shared = await save('Alice', { name: 'Shared clients', visibility: 'tenant' });
  const money = await save('Alice', { name: 'Shared money', config: MONEY, visibility: 'tenant' });
  const board = await dash('Alice', {
    visibility: 'tenant',
    widgets: [widget('s', { savedReportId: secret.id, title: 'Secret title' }), widget('v', { savedReportId: shared.id }),
      widget('m', { config: MONEY, title: 'Money title' }), widget('r', { savedReportId: money.id })],
  });
  const seen = await call('Bob', 'GET', `/reports/dashboards/${board.id}`);
  const [hidden, visible, inlineMoney, savedMoney] = seen.widgets;
  assert.deepEqual(hidden, { id: 's', x: 0, y: 0, w: 4, h: 3, unavailable: true, reason: 'access' });
  assert.equal(visible.report.name, 'Shared clients');
  assert.deepEqual(inlineMoney, { id: 'm', x: 0, y: 0, w: 4, h: 3, unavailable: true, reason: 'money' });
  // A report the viewer may see but not run is just as anonymous: no name, config or id.
  assert.deepEqual(savedMoney, { id: 'r', x: 0, y: 0, w: 4, h: 3, unavailable: true, reason: 'money' });
  const text = JSON.stringify(hidden) + JSON.stringify(inlineMoney) + JSON.stringify(savedMoney);
  for (const leak of ['Secret', 'confidential', 'test-money', 'Shared money', secret.id, money.id, 'Money title']) assert.ok(!text.includes(leak), leak);
  const owner = await call('Alice', 'GET', `/reports/dashboards/${board.id}`);
  assert.equal(owner.widgets[0].report.name, 'Secret revenue plan');
  // A deleted report looks the same as one the viewer can't see.
  await call('Alice', 'DELETE', `/reports/saved/${shared.id}`);
  const after = await call('Bob', 'GET', `/reports/dashboards/${board.id}`);
  assert.deepEqual(after.widgets[1], { id: 'v', x: 0, y: 0, w: 4, h: 3, unavailable: true, reason: 'access' });
});

test('a viewer who edits a dashboard holding a money report echoes it back and it survives the save', async () => {
  const money = await save('Alice', { name: 'Shared money', config: MONEY, visibility: 'tenant' });
  const board = await dash('Alice', { visibility: 'tenant', widgets: [widget('r', { savedReportId: money.id, title: 'Kept title' }), widget('c', { config: CLIENTS })] });
  await ReportDashboard.updateOne({ _id: board.id }, { $set: { ownerId: accounts.Bob.id } }); // Bob (role user) now owns it
  const seen = await call('Bob', 'GET', `/reports/dashboards/${board.id}`);
  assert.equal(seen.canEdit, true);
  assert.deepEqual(seen.widgets[0], { id: 'r', x: 0, y: 0, w: 4, h: 3, unavailable: true, reason: 'money' });
  const moved = seen.widgets.map((w) => (w.id === 'r' ? { ...w, x: 4, y: 3 } : w));
  const saved = await call('Bob', 'PATCH', `/reports/dashboards/${board.id}`, { widgets: moved });
  assert.deepEqual(saved.widgets.find((w) => w.id === 'r'), { id: 'r', x: 4, y: 3, w: 4, h: 3, unavailable: true, reason: 'money' });
  const stored = await ReportDashboard.findById(board.id).lean();
  const kept = stored.widgets.find((w) => w.id === 'r');
  assert.equal(String(kept.savedReportId), money.id);
  assert.equal(kept.title, 'Kept title');
  assert.equal(kept.x, 4);
  const admin = await call('Admin', 'GET', `/reports/dashboards/${board.id}`);
  assert.equal(admin.widgets.find((w) => w.id === 'r').report.name, 'Shared money');
});

test('concurrent saves that name no version all land and never share a version', async () => {
  const board = await dash('Alice', { name: 'Race' });
  const results = await Promise.all(['a', 'b', 'c', 'd'].map((n) => call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name: `Race ${n}` })));
  const versions = results.map((r) => r.updatedAt);
  assert.equal(new Set(versions).size, versions.length, versions.join(' '));
});

test('dashboards: visibility, edits, default and soft delete', async () => {
  const mine = await dash('Alice', { name: 'Alice board' });
  const team = await dash('Alice', { name: 'Team board', visibility: 'team', teamId: String(teamA._id) });
  await call('Dan', 'GET', `/reports/dashboards/${mine.id}`, undefined, 404);
  await call('Dan', 'GET', `/reports/dashboards/${team.id}`, undefined, 404);
  await call('Bob', 'GET', `/reports/dashboards/${team.id}`);
  assert.ok(ids(await call('Bob', 'GET', '/reports/dashboards')).includes(team.id));
  assert.ok(!ids(await call('Bob', 'GET', '/reports/dashboards')).includes(mine.id));
  await dash('Alice', { visibility: 'team' }, 422);
  await call('Bob', 'PATCH', `/reports/dashboards/${team.id}`, { name: 'No' }, 403);
  await call('Bob', 'DELETE', `/reports/dashboards/${team.id}`, undefined, 403);
  await call('Admin', 'PATCH', `/reports/dashboards/${team.id}`, { name: 'No' }, 404);
  const moved = await call('Alice', 'PATCH', `/reports/dashboards/${team.id}`, { visibility: 'tenant' });
  assert.equal(moved.teamId, null);
  assert.equal((await call('Admin', 'PATCH', `/reports/dashboards/${team.id}`, { name: 'Admin edit', widgets: [widget('a', { config: CLIENTS })] })).widgets.length, 1);
  const kept = await call('Alice', 'PATCH', `/reports/dashboards/${team.id}`, { range: { preset: 'last30' } });
  assert.equal(kept.widgets.length, 1, 'a patch without widgets keeps them');
  assert.deepEqual(await call('Alice', 'PUT', `/reports/dashboards/${mine.id}/default`, {}), { defaultDashboardId: mine.id });
  assert.equal((await call('Alice', 'GET', '/reports/dashboards')).find((d) => d.id === mine.id).isDefault, true);
  assert.equal((await call('Alice', 'GET', `/reports/dashboards/${mine.id}`)).isDefault, true);
  await call('Bob', 'PUT', `/reports/dashboards/${mine.id}/default`, {}, 404);
  await call('Alice', 'DELETE', `/reports/dashboards/${mine.id}`);
  const left = await call('Alice', 'GET', '/reports/dashboards');
  assert.ok(!ids(left).includes(mine.id) && left.every((d) => !d.isDefault));
  await call('Alice', 'GET', `/reports/dashboards/${mine.id}`, undefined, 404);
  assert.ok((await ReportDashboard.findById(mine.id).lean()).deletedAt);
  assert.deepEqual(await call('Alice', 'PUT', `/reports/dashboards/${team.id}/default`, { default: true }), { defaultDashboardId: team.id });
  assert.deepEqual(await call('Alice', 'PUT', `/reports/dashboards/${team.id}/default`, { default: false }), { defaultDashboardId: null });
});

test('another workspace’s ids are 404 on every :id route', async () => {
  const item = await save('Alice', { name: 'Ours', visibility: 'tenant' });
  const board = await dash('Alice', { visibility: 'tenant' });
  const note = await call('Alice', 'POST', `/reports/saved/${item.id}/notes`, { date: '2026-03-01', text: 'n' }, 201);
  const gone = [
    ['GET', `/reports/saved/${item.id}`], ['PATCH', `/reports/saved/${item.id}`, { name: 'x' }], ['DELETE', `/reports/saved/${item.id}`],
    ['POST', `/reports/saved/${item.id}/duplicate`], ['PUT', `/reports/saved/${item.id}/favorite`, { favorite: true }], ['POST', `/reports/saved/${item.id}/run`, {}],
    ['GET', `/reports/saved/${item.id}/notes`], ['POST', `/reports/saved/${item.id}/notes`, { date: '2026-03-01', text: 'x' }], ['DELETE', `/reports/notes/${note.id}`],
    ['GET', `/reports/dashboards/${board.id}`], ['PATCH', `/reports/dashboards/${board.id}`, { name: 'x' }], ['DELETE', `/reports/dashboards/${board.id}`],
    ['PUT', `/reports/dashboards/${board.id}/default`, {}],
  ];
  for (const [method, path, body] of gone) {
    const { status } = await raw('Outsider', method, path, body);
    assert.equal(status, 404, `${method} ${path}`);
  }
  assert.deepEqual(await call('Outsider', 'GET', '/reports/saved?scope=shared'), []);
  assert.deepEqual(await call('Outsider', 'GET', '/reports/dashboards'), []);
  assert.equal((await raw('Outsider', 'POST', '/reports/dashboards', { name: 'x', widgets: [widget('a', { savedReportId: item.id })] })).status, 422);
  for (const path of ['/reports/saved/not-an-id', '/reports/dashboards/12']) assert.equal((await raw('Alice', 'GET', path)).status, 404);
  assert.equal((await raw('Alice', 'DELETE', '/reports/notes/zzz')).status, 404);
  assert.equal((await SavedReport.findById(item.id).lean()).deletedAt, null, 'nothing was deleted');
});

test('fields starting with an underscore are refused from outside, except the "right now" snapshot', async () => {
  const q = (extra) => raw('Alice', 'POST', '/reports/query', { dataset: 'projects', measure: 'count', ...extra });
  assert.equal((await q({ dateField: '_asOf', range: { preset: 'today' } })).status, 200);
  assert.equal((await q({ dateField: '_asOf', range: { preset: 'last30' } })).status, 422);
  assert.equal((await q({ dateField: '_asOf' })).status, 422);
  assert.equal((await q({ dateField: '_other', range: { preset: 'today' } })).status, 422);
  assert.equal((await q({ dateField: '_asOf', range: { preset: 'today' }, groupBy: ['_x'] })).status, 422);
  assert.equal((await q({ dateField: '_asOf', range: { preset: 'today' }, filters: { _x: 'y' } })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/query', { dataset: 'clients', measure: 'count', dateField: '_asOf', range: { preset: 'today' } })).status, 422);
  assert.equal((await raw('Alice', 'POST', '/reports/query', { dataset: 'projects', measure: '_m' })).status, 422);
  // Saved configs never take one, snapshot or not.
  const config = { dataset: 'projects', measure: 'count', dateField: '_asOf', range: { preset: 'today' } };
  assert.equal((await raw('Alice', 'POST', '/reports/saved', { name: 'x', config })).status, 422);
  const item = await save('Alice', { name: 'Sneaky' });
  assert.equal((await raw('Alice', 'PATCH', `/reports/saved/${item.id}`, { config })).status, 422);
  // The overview still builds its snapshots internally.
  assert.equal((await raw('Alice', 'GET', '/reports/overview')).status, 200);
});

test('saves, updates and deletes are audited under "reports"', async () => {
  const item = await save('Alice', { name: 'Audited' });
  await call('Alice', 'PATCH', `/reports/saved/${item.id}`, { name: 'Audited 2' });
  const copy = await call('Alice', 'POST', `/reports/saved/${item.id}/duplicate`, undefined, 201);
  await call('Alice', 'DELETE', `/reports/saved/${item.id}`);
  const board = await dash('Alice', { name: 'Audited board' });
  await call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'Audited board 2' });
  await call('Alice', 'DELETE', `/reports/dashboards/${board.id}`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const rows = await AuditLog.find({ tenantId: workspace._id, category: 'reports' }).lean();
  const actions = new Set(rows.map((r) => r.action));
  for (const action of ['report.saved', 'report.updated', 'report.deleted', 'dashboard.saved', 'dashboard.updated', 'dashboard.deleted']) assert.ok(actions.has(action), action);
  assert.ok(rows.some((r) => r.action === 'report.saved' && r.target.id === copy.id));
});

test('admins see only what anyone else would: another user’s private items are 404 for every verb', async () => {
  const report = await save('Alice', { name: 'Alice private report', config: MONEY });
  const board = await dash('Alice', { name: 'Alice private board', widgets: [widget('a', { config: CLIENTS })] });
  const teamReport = await save('Alice', { name: 'Team A only', visibility: 'team', teamId: String(teamA._id) });
  const note = await call('Alice', 'POST', `/reports/saved/${report.id}/notes`, { date: '2026-03-01', text: 'n' }, 201);
  const before = [await SavedReport.findById(report.id).lean(), await ReportDashboard.findById(board.id).lean()];
  const calls = [
    ['GET', `/reports/saved/${report.id}`], ['PATCH', `/reports/saved/${report.id}`, { visibility: 'tenant', name: 'Published' }], ['DELETE', `/reports/saved/${report.id}`],
    ['POST', `/reports/saved/${report.id}/duplicate`], ['PUT', `/reports/saved/${report.id}/favorite`, { favorite: true }], ['POST', `/reports/saved/${report.id}/run`, {}],
    ['GET', `/reports/saved/${report.id}/notes`], ['POST', `/reports/saved/${report.id}/notes`, { date: '2026-03-01', text: 'x' }], ['DELETE', `/reports/notes/${note.id}`],
    ['GET', `/reports/saved/${teamReport.id}`], ['DELETE', `/reports/saved/${teamReport.id}`],
    ['GET', `/reports/dashboards/${board.id}`], ['PATCH', `/reports/dashboards/${board.id}`, { visibility: 'tenant' }], ['DELETE', `/reports/dashboards/${board.id}`],
    ['PUT', `/reports/dashboards/${board.id}/default`, {}],
  ];
  for (const [method, path, body] of calls) assert.equal((await raw('Admin', method, path, body)).status, 404, `${method} ${path}`);
  assert.deepEqual(await SavedReport.findById(report.id).lean(), before[0]);
  assert.deepEqual(await ReportDashboard.findById(board.id).lean(), before[1]);
  assert.equal(await ReportNote.countDocuments({ savedReportId: report.id }), 1);
  assert.equal(await ReportFavorite.countDocuments({ savedReportId: report.id }), 0);
  assert.equal(await ReportPref.countDocuments({ userId: accounts.Admin.id }), 0);
});

test('an admin edits and deletes any item they can see', async () => {
  const report = await save('Alice', { name: 'Tenant report', visibility: 'tenant' });
  const board = await dash('Alice', { name: 'Tenant board', visibility: 'tenant' });
  assert.equal((await call('Admin', 'PATCH', `/reports/saved/${report.id}`, { name: 'Edited' })).name, 'Edited');
  assert.equal((await call('Admin', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'Edited board' })).name, 'Edited board');
  await call('Admin', 'DELETE', `/reports/saved/${report.id}`);
  await call('Admin', 'DELETE', `/reports/dashboards/${board.id}`);
  await call('Alice', 'GET', `/reports/saved/${report.id}`, undefined, 404);
  await call('Alice', 'GET', `/reports/dashboards/${board.id}`, undefined, 404);
});

test('resaving a dashboard keeps an unavailable widget’s reference and leaks nothing', async () => {
  const secret = await save('Dan', { name: 'Dan secret report' });
  // Alice owns the board; Dan's private report is put in by a widget Alice could once see.
  const shared = await save('Alice', { name: 'Was shared', visibility: 'tenant' });
  const board = await dash('Alice', { visibility: 'tenant', widgets: [widget('u', { savedReportId: shared.id, title: 'Keep me' }), widget('k', { config: CLIENTS })] });
  await SavedReport.updateOne({ _id: shared.id }, { visibility: 'private', ownerId: accounts.Dan.id });
  const read = await call('Admin', 'GET', `/reports/dashboards/${board.id}`);
  assert.equal(read.widgets[0].unavailable, true);
  // Echo the widgets back as read, moving the unavailable one.
  const echoed = read.widgets.map((w) => (w.id === 'u' ? { ...w, x: 6, y: 2 } : w));
  const saved = await call('Admin', 'PATCH', `/reports/dashboards/${board.id}`, { widgets: echoed });
  assert.deepEqual(saved.widgets[0], { id: 'u', x: 6, y: 2, w: 4, h: 3, unavailable: true, reason: 'access' });
  for (const leak of ['Was shared', 'Keep me', shared.id, 'Dan']) assert.ok(!JSON.stringify(saved).includes(leak), leak);
  const stored = (await ReportDashboard.findById(board.id).lean()).widgets[0];
  assert.equal(String(stored.savedReportId), shared.id);
  assert.equal(stored.title, 'Keep me');
  assert.equal(stored.x, 6);
  // The same works for the owner; a client-sent reference they can't see is still refused.
  await call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { widgets: echoed });
  await call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { widgets: [widget('u', { savedReportId: shared.id })] }, 422);
  await call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { widgets: [widget('nope', { unavailable: true })] }, 422);
  await dash('Alice', { widgets: [widget('nope', { unavailable: true })] }, 422);
  void secret;
});

test('a patch can’t change the owner, workspace or deleted state', async () => {
  const report = await save('Alice', { name: 'Fixed owner', visibility: 'tenant' });
  const board = await dash('Alice', { name: 'Fixed board', visibility: 'tenant' });
  const hostile = { ownerId: accounts.Bob.id, tenantId: String(accounts.Outsider.tenantId), deletedAt: new Date().toISOString() };
  await call('Alice', 'PATCH', `/reports/saved/${report.id}`, { name: 'Still mine', ...hostile });
  await call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'Still mine', ...hostile });
  for (const doc of [await SavedReport.findById(report.id).lean(), await ReportDashboard.findById(board.id).lean()]) {
    assert.equal(String(doc.ownerId), accounts.Alice.id);
    assert.equal(String(doc.tenantId), String(workspace._id));
    assert.equal(doc.deletedAt, null);
    assert.equal(doc.name, 'Still mine');
  }
});

test('role user opens a tenant dashboard with a money report and gets no figures', async () => {
  const money = await save('Alice', { name: 'Revenue', config: MONEY, visibility: 'tenant' });
  const board = await dash('Alice', { visibility: 'tenant', widgets: [widget('r', { savedReportId: money.id })] });
  const seen = await call('Bob', 'GET', `/reports/dashboards/${board.id}`);
  const text = JSON.stringify(seen);
  for (const key of ['"rows"', '"totals"', '"currencies"']) assert.ok(!text.includes(key), key);
  assert.deepEqual(await call('Bob', 'POST', `/reports/saved/${money.id}/run`, {}), { unavailable: true, reason: 'money' });
});

test('dashboard filters refuse underscore keys, and widgets can’t overflow the 12-column grid', async () => {
  assert.equal((await raw('Alice', 'POST', '/reports/dashboards', { name: 'x', filters: { _x: 'y' } })).status, 422);
  const board = await dash('Alice', { filters: { status: 'active' } });
  assert.equal((await raw('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { filters: { _x: 'y' } })).status, 422);
  const overflow = (x, w) => raw('Alice', 'POST', '/reports/dashboards', { name: 'x', widgets: [widget('a', { config: CLIENTS, x, w })] });
  assert.equal((await overflow(9, 4)).status, 422);
  assert.equal((await overflow(11, 2)).status, 422);
  assert.equal((await overflow(8, 4)).status, 201);
  assert.equal((await overflow(11, 1)).status, 201);
  assert.equal((await overflow(0, 12)).status, 201);
});

test('a dashboard save can name the version it was read from, and a newer one wins with 409', async () => {
  const board = await dash('Alice', { name: 'Versioned', visibility: 'tenant', widgets: [widget('a', { config: CLIENTS })] });
  assert.ok(board.updatedAt);
  // Saved with the version it was read from: fine, and the answer carries the new version.
  const first = await call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { widgets: [widget('a', { config: CLIENTS, x: 2 })], expectedUpdatedAt: board.updatedAt });
  assert.equal(first.widgets[0].x, 2);
  assert.ok(new Date(first.updatedAt) > new Date(board.updatedAt));
  // Another window pinned something meanwhile: this one still holds the old version.
  const stale = await raw('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { widgets: [widget('b', { config: CLIENTS })], expectedUpdatedAt: board.updatedAt });
  assert.equal(stale.status, 409);
  assert.match(stale.body.message, /changed/i);
  const stored = await ReportDashboard.findById(board.id).lean();
  assert.deepEqual(stored.widgets.map((w) => w.id), ['a'], 'a refused save writes nothing');
  assert.equal(stored.widgets[0].x, 2);
  // With the latest version it goes through; without a version nothing changes from before.
  await call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'Versioned again', expectedUpdatedAt: first.updatedAt });
  await call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'No version needed' });
  // A bad version is a validation error, and a refused save for someone who can't edit is still 403 before any version talk.
  assert.equal((await raw('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'x', expectedUpdatedAt: 'yesterday' })).status, 422);
  assert.equal((await raw('Bob', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'x', expectedUpdatedAt: first.updatedAt })).status, 403);
});

test('two saves with the same version: exactly one wins', async () => {
  const board = await dash('Alice', { name: 'Race', widgets: [widget('a', { config: CLIENTS })] });
  const send = (name) => raw('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name, expectedUpdatedAt: board.updatedAt });
  const answers = await Promise.all([send('One'), send('Two'), send('Three')]);
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409, 409]);
  const winner = answers.find((a) => a.status === 200).body.data.name;
  assert.equal((await ReportDashboard.findById(board.id).lean()).name, winner);
});

test('every dashboard write moves the version on, even within one millisecond, and a default does not', async () => {
  const board = await dash('Alice', { name: 'Ticks' });
  const realNow = Date.now;
  Date.now = () => new Date(board.updatedAt).getTime(); // the clock stands still
  try {
    const one = await call('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'One', expectedUpdatedAt: board.updatedAt });
    assert.ok(new Date(one.updatedAt) > new Date(board.updatedAt));
    const stale = await raw('Alice', 'PATCH', `/reports/dashboards/${board.id}`, { name: 'Two', expectedUpdatedAt: board.updatedAt });
    assert.equal(stale.status, 409);
  } finally { Date.now = realNow; }
  const before = (await call('Alice', 'GET', `/reports/dashboards/${board.id}`)).updatedAt;
  await call('Alice', 'PUT', `/reports/dashboards/${board.id}/default`, {});
  assert.equal((await call('Alice', 'GET', `/reports/dashboards/${board.id}`)).updatedAt, before, 'setting a default leaves the layout version alone');
});
