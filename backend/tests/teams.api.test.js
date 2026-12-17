import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_teams_test`;
process.env.NODE_ENV = 'test';
const { default: app } = await import('../app.js');
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { default: Project } = await import('../models/Project.model.js');
const { default: DocItem } = await import('../models/DocItem.model.js');
const { default: Notification } = await import('../models/Notification.model.js');
const { teamModels, TeamAdmission, TeamActivity, TeamNotice, TeamTask } = await import('../models/Team.model.js');
const { deliverNotice } = await import('../services/teams/delivery.js');
const { sendTeamReminders } = await import('../services/teams/work.js');
const { sendDueReminders } = await import('../services/notification.service.js');
const { signAccessToken } = await import('../utils/jwt.js');

const accounts = {};
let workspace;
let server;
let base;

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  await Promise.all([...teamModels, Tenant, User, Project, DocItem, Notification].map((model) => model.createIndexes()));
  workspace = await Tenant.create({ name: 'Acme', slug: 'acme-teams-test' });
  const external = await Tenant.create({ name: 'Other', slug: 'other-teams-test' });
  for (const [name, role, tenant] of [['Alice', 'manager', workspace], ['Bob', 'user', workspace], ['Cara', 'user', workspace],
    ['Dee', 'user', workspace], ['Admin', 'admin', workspace], ['Outsider', 'admin', external]]) {
    const account = await User.create({ name, role, tenantId: tenant._id, email: `${name.toLowerCase()}@teams.test`, passwordHash: 'unused' });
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

async function call(actor, method, path, body, status = 200) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(actor && { Authorization: `Bearer ${accounts[actor].token}` }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const payload = await response.json();
  assert.equal(response.status, status, `${method} ${path} as ${actor}: ${JSON.stringify(payload)}`);
  return payload.data;
}
const get = (actor, path, status = 200) => call(actor, 'GET', path, undefined, status);
const create = (actor, path, body) => call(actor, 'POST', path, body, 201);
const team = async (name, extra, actor = 'Alice') => `/teams/${(await create(actor, '/teams', { name, ...extra })).id}`;
const teamId = (path) => path.split('/').at(-1);
const nowInHours = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
const revision = async (path, actor = 'Alice') => (await get(actor, path)).team.revision;
const add = (path, user, fields = {}, actor = 'Alice') => create(actor, `${path}/members`, { userIds: [accounts[user].id], ...fields });

test('malformed ids are not found and validation failures use the shared error shape', async () => {
  const notFound = await fetch(`${base}/teams/not-an-id`, { headers: { Authorization: `Bearer ${accounts.Alice.token}` } });
  assert.equal(notFound.status, 404);
  assert.deepEqual(await notFound.json(), { success: false, message: 'Team not found' });
  const invalid = await fetch(`${base}/teams`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accounts.Alice.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '' }),
  });
  assert.equal(invalid.status, 422);
  const body = await invalid.json();
  assert.equal(body.message, 'Validation failed');
  assert.ok(body.errors.length && body.errors.every((message) => !message.includes('"')), JSON.stringify(body));
});

test('directory visibility, unique normalized names, revisions and hierarchy recovery', async () => {
  await get(null, '/teams', 401);
  await call('Bob', 'POST', '/teams', { name: 'Denied' }, 403);
  await call('Alice', 'POST', '/teams', { name: 'Unsafe', imageUrl: 'javascript:alert(1)' }, 422);
  const parent = await team('Engineering', { kind: 'department', visibility: 'public' });
  const child = await team('Platform   Ops', { visibility: 'private', parentId: teamId(parent) });
  await call('Alice', 'POST', '/teams', { name: ' platform ops ' }, 409);
  await get('Bob', child, 404);
  await get('Bob', `${parent}/members`, 403);
  await get('Outsider', parent, 404);
  const directory = await get('Bob', '/teams');
  assert.equal(directory.items.find((item) => item._id === teamId(parent)).kind, 'department');
  assert.ok(directory.items.every((item) => item._id !== teamId(child)));
  assert.equal(directory.people, 0);
  await call('Bob', 'PATCH', `${parent}/preferences`, { favorite: true, pinned: true });
  assert.equal((await get('Bob', '/teams?pinned=true')).items[0]._id, teamId(parent));
  assert.equal((await get('Bob', '/teams?favorites=true')).items[0]._id, teamId(parent));
  await call('Alice', 'PATCH', parent, { revision: 0, parentId: teamId(child) }, 422);
  const attempts = await Promise.all([
    fetch(`${base}${parent}`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${accounts.Alice.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: 0, category: 'Product' }),
    }),
    fetch(`${base}${parent}`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${accounts.Alice.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: 0, category: 'Research' }),
    }),
  ]);
  assert.deepEqual(attempts.map((response) => response.status).sort(), [200, 409]);
  await call('Alice', 'POST', `${parent}/lifecycle`, { revision: 1, action: 'archive' }, 409);
  const copy = await create('Alice', `${child}/duplicate`, { name: 'Platform Copy' });
  assert.equal((await get('Alice', `/teams/${copy.id}/members`)).total, 1);
  await call('Alice', 'POST', `${child}/lifecycle`, { revision: 0, action: 'archive' });
  await call('Alice', 'POST', `${child}/lifecycle`, { revision: 1, action: 'trash' });
  assert.equal((await get('Alice', '/teams?trash=true')).total, 1);
  await call('Alice', 'POST', `${child}/lifecycle`, { revision: 2, action: 'recover' });
  await call('Alice', 'POST', `${child}/lifecycle`, { revision: 3, action: 'restore' });
  assert.equal((await get('Alice', child)).team.status, 'active');
});

test('restricted requests, invitations, deny precedence, expired memberships and administrator recovery', async () => {
  const path = await team('Admissions');
  await create('Bob', `${path}/enroll`, { note: 'I would like to join.' });
  const request = (await get('Bob', '/teams/invitations')).items.find((row) => row.teamId === teamId(path));
  await call('Cara', 'POST', `${path}/admissions/${request._id}`, { action: 'accept' }, 403);
  await call('Alice', 'POST', `${path}/admissions/${request._id}`, { action: 'accept' });
  assert.equal((await get('Bob', `${path}/members`)).total, 2);
  const [invitation] = (await add(path, 'Cara', { invite: true })).ids;
  await call('Dee', 'POST', `${path}/admissions/${invitation}`, { action: 'accept' }, 404);
  await TeamAdmission.updateOne({ _id: invitation }, { expiresAt: new Date(0) });
  await call('Cara', 'POST', `${path}/admissions/${invitation}`, { action: 'accept' }, 409);
  const [newInvite] = (await add(path, 'Cara', { invite: true, role: 'guest', kind: 'guest' })).ids;
  await call('Cara', 'POST', `${path}/admissions/${newInvite}`, { action: 'accept' });
  await call('Alice', 'PUT', `${path}/policy`, {
    revision: 0, allow: [], deny: ['collaborate'], customRoles: [{
      key: 'editor', name: 'Editor', permissions: ['viewCollaboration', 'viewWork', 'collaborate', 'work'],
    }],
  });
  await call('Alice', 'PATCH', `${path}/members/${accounts.Bob.id}`, { revision: 0, role: 'editor', allow: ['collaborate'] });
  await call('Bob', 'POST', `${path}/posts`, { kind: 'discussion', title: 'Denied reply', body: 'Try.' }, 403);
  await call('Cara', 'POST', `${path}/tasks`, { title: 'Denied work' }, 403);
  await get('Cara', `${path}/members`, 403);
  await call('Bob', 'POST', `${path}/tasks`, { title: 'Forbidden assignment', assigneeId: accounts.Cara.id }, 403);
  await create('Bob', `${path}/tasks`, { title: 'Allowed task' });
  await call('Alice', 'POST', `${path}/members`, { userIds: [accounts.Dee.id], kind: 'temporary' }, 422);
  await add(path, 'Dee', { kind: 'temporary', expiresAt: nowInHours(2) });
  await call('Alice', 'POST', `${path}/ownership`, { revision: 1, userId: accounts.Dee.id }, 422);
  await call('Alice', 'POST', `${path}/departures`, { userIds: [accounts.Alice.id] }, 409);
  await User.updateOne({ _id: accounts.Alice.id }, { isActive: false });
  try {
    await get('Alice', path, 401);
    await call('Admin', 'POST', `${path}/ownership`, { revision: 1, userId: accounts.Bob.id });
    assert.equal((await get('Bob', path)).access.owner, true);
    assert.equal((await get('Bob', path)).access.collaborate, true);
    assert.ok((await get('Admin', `${path}/activity?audit=true`)).items.some((row) => row.action === 'team.ownership_transferred'));
  } finally {
    await User.updateOne({ _id: accounts.Alice.id }, { isActive: true });
  }
});

test('bulk rollback, work handoff, native project permission and reporting', async () => {
  const path = await team('Production');
  const target = await team('Operations');
  await call('Alice', 'POST', `${path}/members`, { userIds: [accounts.Bob.id, accounts.Outsider.id] }, 422);
  assert.equal((await get('Alice', `${path}/members`)).total, 1);
  await add(path, 'Bob');
  await add(path, 'Cara');
  await call('Alice', 'PUT', `${path}/member-roles`, { role: 'assistant', members: [
    { userId: accounts.Bob.id, revision: 0 }, { userId: accounts.Cara.id, revision: 1 },
  ] }, 409);
  assert.equal((await get('Bob', path)).member.role, 'member');
  const project = await Project.create({ tenantId: workspace._id, createdBy: accounts.Alice.id, title: 'Native project', completedAt: new Date() });
  const projectLink = await create('Alice', `${path}/links`, { kind: 'project', targetId: String(project._id) });
  await call('Alice', 'PATCH', `${path}/links/${projectLink.id}`, { revision: 0, leadId: accounts.Bob.id });
  const task = await create('Alice', `${path}/tasks`, { title: 'Release', assigneeId: accounts.Bob.id, projectId: String(project._id), dueAt: nowInHours(2) });
  const own = (await get('Bob', `${path}/tasks?mine=true`)).items[0];
  assert.equal(own.canProgress, true);
  assert.equal(own.projectId, null);
  assert.equal((await get('Bob', `${path}/links?kind=project`)).items.length, 0);
  assert.equal((await get('Bob', `${path}/project-options?q=Native`)).length, 0);
  assert.equal((await get('Alice', `${path}/project-options?q=Native`))[0].title, 'Native project');
  await call('Bob', 'PATCH', `${path}/tasks/${task.id}`, { revision: 0, title: 'Forbidden' }, 403);
  await sendTeamReminders();
  await sendTeamReminders();
  assert.equal(await Notification.countDocuments({ tenantId: workspace._id, type: 'team_reminder' }), 1);
  await call('Alice', 'POST', `${path}/departures`, { userIds: [accounts.Bob.id], destinationId: teamId(target) }, 409);
  await call('Alice', 'POST', `${path}/departures`, { userIds: [accounts.Bob.id], destinationId: teamId(target),
    workload: 'reassign', replacementId: accounts.Cara.id });
  assert.equal((await get('Bob', target)).access.joined, true);
  assert.equal((await get('Bob', path)).access.joined, false);
  assert.equal((await get('Alice', `${path}/links?kind=project`)).items[0].leadId, accounts.Cara.id);
  await call('Cara', 'PATCH', `${path}/tasks/${task.id}`, { revision: 0, status: 'completed' }, 409);
  await call('Cara', 'PATCH', `${path}/tasks/${task.id}`, { revision: 1, status: 'completed' });
  const report = await get('Alice', `${path}/overview`);
  assert.equal(report.tasks.completed, 1);
  assert.equal(report.projects.find((group) => group._id.completed).count, 1);
  assert.equal(report.report.workload.find((row) => row.name === 'Cara').completed, 1);
  assert.equal(report.report.daily.reduce((sum, day) => sum + day.completed, 0), 1);
  assert.equal(report.report.cohort.completed, 1);
  await call('Cara', 'PATCH', `${path}/tasks/${task.id}`, { revision: 2, status: 'in_progress' });
  await call('Alice', 'DELETE', `${path}/tasks/${task.id}`, { revision: 3 });
  const historical = await get('Alice', `${path}/overview`);
  assert.equal(historical.report.daily.reduce((sum, day) => sum + day.completed, 0), 1);
  assert.equal(historical.report.cohort.completed, 0);
  await get('Cara', `${path}/overview?from=2026-01-01&to=2026-01-31`, 403);
  await get('Alice', `${path}/overview?from=2026-02-30&to=2026-01-31`, 422);
  await create('Alice', `${path}/goals`, { title: 'First release', kind: 'milestone', target: 1, current: 1 });
  assert.equal((await get('Alice', `${path}/overview`)).goals[0].reached, 1);
  const open = await create('Alice', `${path}/tasks`, { title: 'Another release' });
  await call('Alice', 'POST', `${path}/lifecycle`, { action: 'archive', revision: 0 }, 409);
  await call('Alice', 'POST', `${path}/lifecycle`, { action: 'archive', revision: 0, confirm: true });
  await call('Alice', 'PATCH', `${path}/tasks/${open.id}`, { revision: 0, status: 'completed' }, 403);
  assert.equal(await TeamTask.countDocuments({ teamId: teamId(path) }), 2);
});

test('team collaboration, notification preferences, and native document and calendar boundaries', async () => {
  const path = await team('Studio', { visibility: 'private' });
  await add(path, 'Bob');
  await add(path, 'Cara');
  await call('Bob', 'PATCH', `${path}/preferences`, { announcements: false, mentions: true });
  const note = await create('Alice', `${path}/posts`, { kind: 'announcement', title: 'Launch', body: 'Ready', pinned: true });
  const discussion = await create('Bob', `${path}/posts`, { kind: 'discussion', title: 'Feedback', body: 'Ideas?' });
  await create('Cara', `${path}/posts`, { kind: 'comment', parentId: discussion.id, body: 'Sounds good', mentions: [accounts.Bob.id] });
  assert.equal((await get('Bob', `${path}/posts?parentId=${discussion.id}`)).total, 1);
  assert.equal((await get('Bob', `${path}/posts`)).items[0]._id, note.id);
  await get('Dee', `${path}/posts/${discussion.id}`, 404);
  const delivered = await Notification.find({ tenantId: workspace._id, userId: accounts.Bob.id }).distinct('type');
  assert.equal(delivered.includes('team_announcement'), false);
  assert.equal(delivered.includes('team_mention'), true);
  const mention = await TeamNotice.findOne({ tenantId: workspace._id, teamId: teamId(path), type: 'team_mention' });
  assert.ok(mention.deliveredAt);
  await TeamNotice.updateOne({ _id: mention._id }, { deliveredAt: null, nextAttemptAt: new Date(0) });
  await deliverNotice(mention._id);
  assert.equal(await Notification.countDocuments({ tenantId: workspace._id, userId: accounts.Bob.id, type: 'team_mention' }), 1);
  const doc = await DocItem.create({ tenantId: workspace._id, ownerId: accounts.Alice.id, kind: 'folder', name: 'Internal notes', visibility: 'private' });
  await create('Alice', `${path}/links`, { kind: 'document', targetId: String(doc._id) });
  assert.equal((await get('Bob', `${path}/links?kind=document`)).items.length, 0);
  const shared = await DocItem.create({ tenantId: workspace._id, ownerId: accounts.Alice.id, kind: 'file', name: 'Private plan', visibility: 'private' });
  const documentLink = await create('Alice', `${path}/links`, { kind: 'document', targetId: String(shared._id), grantsDocumentView: true });
  assert.equal((await get('Bob', `${path}/links?kind=document`)).items[0].title, 'Private plan');
  assert.ok(await get('Bob', `/documents/${shared._id}`));
  await call('Bob', 'PUT', `/documents/${shared._id}`, { name: 'Forbidden rename' }, 403);
  await get('Admin', `/documents/${shared._id}`, 404);
  await get('Dee', `/documents/${shared._id}`, 404);
  await create('Alice', `${path}/links`, { kind: 'resource', title: 'Shared notes', url: 'https://example.com/guide' });
  await call('Alice', 'POST', `${path}/links`, { kind: 'resource', title: 'Unsafe', url: 'javascript:alert(1)' }, 422);
  const meeting = await create('Alice', `${path}/meetings`, { title: 'Launch meeting', start: nowInHours(4), end: nowInHours(5) });
  assert.equal((await get('Bob', `/calendar/events/${meeting.eventId}`)).event.visibility, 'private');
  await get('Dee', `/calendar/events/${meeting.eventId}`, 404);
  await get('Outsider', `/calendar/events/${meeting.eventId}`, 404);
  await call('Bob', 'PUT', `/calendar/events/${meeting.eventId}`, { data: { title: 'Forbidden meeting edit' } }, 403);
  await call('Alice', 'PUT', `${path}/member-roles`, { role: 'leader', members: [{ userId: accounts.Cara.id, revision: 0 }] });
  await call('Cara', 'PUT', `/calendar/events/${meeting.eventId}`, { data: { title: 'Updated meeting', visibility: 'public' } });
  assert.equal((await get('Cara', `/calendar/events/${meeting.eventId}`)).event.visibility, 'private');
  await call('Bob', 'PUT', `/calendar/events/${meeting.eventId}/rsvp`, { status: 'going' });
  await call('Cara', 'PUT', `/calendar/events/${meeting.eventId}/rsvp`, { status: 'going' });
  await call('Alice', 'POST', `${path}/departures`, { userIds: [accounts.Bob.id], workload: 'unassign' });
  await get('Bob', `/calendar/events/${meeting.eventId}`, 404);
  await get('Bob', `/documents/${shared._id}`, 404);
  await sendDueReminders();
  const reminder = { tenantId: workspace._id, eventId: meeting.eventId, type: 'event_reminder' };
  assert.equal(await Notification.countDocuments({ ...reminder, userId: accounts.Bob.id }), 0);
  assert.equal(await Notification.countDocuments({ ...reminder, userId: accounts.Cara.id }), 1);
  await call('Alice', 'PATCH', `${path}/links/${documentLink.id}`, { revision: 0, grantsDocumentView: false });
  await get('Cara', `/documents/${shared._id}`, 404);
  assert.ok(await TeamActivity.exists({ teamId: teamId(path), actorId: accounts.Alice.id, action: 'membership.removed' }));
});
