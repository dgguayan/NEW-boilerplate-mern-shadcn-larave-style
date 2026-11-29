// Integration tests for /api/documents (<db>_documents_test).
import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${uri.pathname.slice(1) || 'app'}_documents_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';
process.env.DOCUMENTS_QUOTA_MB = '1';

let server;
let base;
const tokens = {};

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

async function api(who, method, path, body) {
  const res = await fetch(`${base}/api/documents${path}`, {
    method,
    headers: { Authorization: `Bearer ${tokens[who]}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}

async function upload(who, fileName, bytes, query = {}, path = '/files') {
  const qs = new URLSearchParams({ fileName, ...query });
  const res = await fetch(`${base}/api/documents${path}?${qs}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  return { status: res.status, body: await res.json() };
}

const gridFiles = () => mongoose.connection.db.collection('documents.files').countDocuments();
const ids = (list) => list.map((i) => i.name);

before(async () => {
  const { default: app } = await import('../app.js');
  const { default: Tenant } = await import('../models/Tenant.model.js');
  const { default: User } = await import('../models/User.model.js');
  const { signAccessToken } = await import('../utils/jwt.js');
  await mongoose.connect(process.env.MONGO_URI);
  await mongoose.connection.db.dropDatabase();
  const [acme, other] = await Tenant.create([{ name: 'Acme', slug: 'acme-docs' }, { name: 'Other', slug: 'other-docs' }]);
  for (const [key, role, tenant] of [['admin', 'admin', acme], ['u1', 'user', acme], ['u2', 'user', acme], ['outsider', 'admin', other]]) {
    const user = await User.create({ name: key, email: `${key}@docs.test`, passwordHash: 'x'.repeat(60), role, tenantId: tenant._id });
    tokens[key] = signAccessToken({ userId: user._id, tenantId: tenant._id, role, name: key });
  }
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.close();
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('uploads are checked: type list, real file contents, empty files, size and storage limits', async () => {
  const ok = await upload('u1', 'Handbook.pdf', PDF);
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.item.name, 'Handbook');
  assert.equal(ok.body.data.item.file.ext, 'pdf');
  assert.equal(ok.body.data.item.file.preview, 'pdf');
  assert.equal(ok.body.data.item.visibility, 'private');

  assert.equal((await upload('u1', 'tool.exe', PDF)).status, 415);
  assert.equal((await upload('u1', 'page.svg', Buffer.from('<svg/>'))).status, 415);
  const fake = await upload('u1', 'fake.pdf', Buffer.from('<html><script>alert(1)</script></html>'));
  assert.equal(fake.status, 415);
  assert.match(fake.body.message, /isn’t a valid PDF/);
  assert.equal((await upload('u1', 'binary.txt', Buffer.from([65, 0, 66]))).status, 415);
  assert.equal((await upload('u1', 'empty.txt', Buffer.alloc(0))).status, 422);
  // The workspace quota is 1 MB in this test.
  assert.equal((await upload('u1', 'big.txt', Buffer.alloc(Math.round(1.2 * 1048576), 65))).status, 413);
  const files = await gridFiles();
  assert.equal(files, 1, 'refused uploads leave nothing behind');

  const usage = (await api('u1', 'GET', '/')).body.data.usage;
  assert.equal(usage.used, PDF.length);
  assert.equal(usage.quota, 1048576);
});

test('files are served with our own type, never as something the browser runs', async () => {
  const up = await upload('u1', 'notes.txt', Buffer.from('<script>alert(1)</script> hello'));
  const id = up.body.data.item._id;
  const res = await api('u1', 'GET', `/${id}/content`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy'), /sandbox/);
  assert.match(res.headers.get('content-disposition'), /^inline; filename="notes.txt"/);
  assert.equal(res.body.toString(), '<script>alert(1)</script> hello');
  const dl = await api('u1', 'GET', `/${id}/content?download=1`);
  assert.match(dl.headers.get('content-disposition'), /^attachment/);
  const activity = (await api('u1', 'GET', `/${id}/activity`)).body.data.activity.map((a) => a.action);
  assert.deepEqual(activity.sort(), ['created', 'downloaded', 'viewed']);
});

test('visibility: private stays private (administrators included); folders share what is inside', async () => {
  const folder = (await api('u1', 'POST', '/folders', { name: 'Team handbooks' })).body.data.item;
  const inside = (await upload('u1', 'Onboarding.pdf', PDF, { parentId: folder._id })).body.data.item;
  assert.deepEqual(inside.path.map((p) => p.name), ['Team handbooks']);

  for (const who of ['u2', 'admin']) {
    assert.ok(!ids((await api(who, 'GET', '/')).body.data.items).includes('Onboarding'), `${who} can't see a private file`);
    assert.equal((await api(who, 'GET', `/${inside._id}`)).status, 404);
    assert.equal((await api(who, 'GET', `/${inside._id}/content`)).status, 404);
  }
  assert.equal((await api('outsider', 'GET', `/${inside._id}`)).status, 404);

  // Sharing the folder for viewing shares the file inside, read-only.
  await api('u1', 'PUT', `/${folder._id}`, { visibility: 'view' });
  const seen = (await api('u2', 'GET', '/')).body.data.items.find((i) => i.name === 'Onboarding');
  assert.equal(seen.access, 'view');
  assert.equal(seen.accessFrom.name, 'Team handbooks');
  assert.equal(seen.canEdit, false);
  assert.equal((await api('u2', 'PUT', `/${inside._id}`, { name: 'Hacked' })).status, 403);
  assert.equal((await upload('u2', 'mine.pdf', PDF, { parentId: folder._id })).status, 403);
  // Administrators can change what they can see, but only the owner changes who sees it… or an admin.
  assert.equal((await api('admin', 'PUT', `/${inside._id}`, { name: 'Onboarding guide' })).status, 200);
  assert.equal((await api('u2', 'PUT', `/${folder._id}`, { visibility: 'private' })).status, 403);

  // "Everyone can edit" lets others add files and upload versions, not change who sees it.
  await api('u1', 'PUT', `/${folder._id}`, { visibility: 'edit' });
  const added = await upload('u2', 'From u2.pdf', PDF, { parentId: folder._id });
  assert.equal(added.status, 201);
  assert.equal((await api('u2', 'PUT', `/${inside._id}`, { tags: ['HR', ' Onboarding ', 'hr'] })).body.data.item.tags.join(), 'hr,onboarding');
  assert.equal((await api('u2', 'PUT', `/${inside._id}`, { visibility: 'view' })).status, 403);
  // The folder owner can change files others added to it.
  assert.equal((await api('u1', 'PUT', `/${added.body.data.item._id}`, { description: 'Checked' })).status, 200);
});

test('versions: upload, restore, delete; the current one stays', async () => {
  const doc = (await upload('u1', 'Policy.pdf', PDF)).body.data.item;
  const v2 = await upload('u1', 'Policy v2.pdf', Buffer.concat([PDF, Buffer.from('% v2')]), { note: 'Updated leave policy' }, `/${doc._id}/versions`);
  assert.equal(v2.status, 201);
  assert.equal(v2.body.data.item.file.no, 2);
  assert.equal(v2.body.data.item.versions[0].note, 'Updated leave policy');

  const restored = (await api('u1', 'POST', `/${doc._id}/versions/1/restore`)).body.data.item;
  assert.equal(restored.file.no, 3);
  assert.equal(restored.file.restoredFrom, 1);
  assert.equal((await api('u1', 'GET', `/${doc._id}/content`)).body.length, PDF.length);
  assert.equal((await api('u1', 'GET', `/${doc._id}/content?version=2`)).body.length, PDF.length + 4);

  assert.equal((await api('u1', 'DELETE', `/${doc._id}/versions/3`)).status, 409);
  const before = await gridFiles();
  await api('u1', 'DELETE', `/${doc._id}/versions/1`);
  assert.equal(await gridFiles(), before, 'version 3 still uses version 1’s file');
  await api('u1', 'DELETE', `/${doc._id}/versions/2`);
  assert.equal(await gridFiles(), before - 1);
  const actions = (await api('u1', 'GET', `/${doc._id}/activity`)).body.data.activity.map((a) => a.action).filter((a) => a !== 'viewed');
  assert.deepEqual(actions.slice(0, 4), ['version_deleted', 'version_deleted', 'version_restored', 'version_added']);
});

test('folders move with everything inside; never into themselves', async () => {
  const a = (await api('u1', 'POST', '/folders', { name: 'A' })).body.data.item;
  const b = (await api('u1', 'POST', '/folders', { name: 'B', parentId: a._id })).body.data.item;
  const file = (await upload('u1', 'Deep.pdf', PDF, { parentId: b._id })).body.data.item;
  assert.equal((await api('u1', 'PUT', `/${a._id}`, { parentId: b._id })).status, 422);
  assert.equal((await api('u1', 'PUT', `/${a._id}`, { parentId: a._id })).status, 422);

  const c = (await api('u1', 'POST', '/folders', { name: 'C' })).body.data.item;
  assert.equal((await api('u1', 'PUT', `/${b._id}`, { parentId: c._id })).status, 200);
  const moved = (await api('u1', 'GET', `/${file._id}`)).body.data.item;
  assert.deepEqual(moved.path.map((p) => p.name), ['C', 'B']);
});

test('trash: a folder goes with its contents, restores with them, and is deleted for good with its files', async () => {
  const folder = (await api('u1', 'POST', '/folders', { name: 'Old reports' })).body.data.item;
  const file = (await upload('u1', 'Q1.pdf', Buffer.concat([PDF, Buffer.from('% q1')]), { parentId: folder._id })).body.data.item;
  const trashed = await api('u1', 'DELETE', `/${folder._id}`);
  assert.equal(trashed.body.data.contained, 1);
  assert.ok(!ids((await api('u1', 'GET', '/')).body.data.items).includes('Q1'));
  assert.equal((await api('u1', 'GET', `/${file._id}/content`)).status, 404);

  const trash = (await api('u1', 'GET', '/trash')).body.data.items;
  assert.deepEqual(ids(trash), ['Old reports']);
  assert.equal(trash[0].contained, 1);

  await api('u1', 'POST', `/${folder._id}/restore`);
  assert.ok(ids((await api('u1', 'GET', '/')).body.data.items).includes('Q1'));

  // Others can't restore or purge what isn't theirs; the owner purges for good.
  await api('u1', 'DELETE', `/${folder._id}`);
  assert.equal((await api('u2', 'DELETE', `/${folder._id}/purge`)).status, 404);
  const before = await gridFiles();
  assert.equal((await api('u1', 'DELETE', `/${folder._id}/purge`)).status, 200);
  assert.equal(await gridFiles(), before - 1);
  assert.equal((await api('u1', 'GET', `/${file._id}`)).status, 404);
});

test('copies share the stored file until the last one is deleted', async () => {
  const doc = (await upload('u1', 'Brand guide.png', PNG)).body.data.item;
  const files = await gridFiles();
  const copy = (await api('u1', 'POST', `/${doc._id}/copy`, {})).body.data.item;
  assert.equal(copy.name, 'Copy of Brand guide');
  assert.equal(await gridFiles(), files);
  await api('u1', 'DELETE', `/${doc._id}`);
  await api('u1', 'DELETE', `/${doc._id}/purge`);
  assert.equal(await gridFiles(), files, 'the copy keeps the file');
  assert.equal((await api('u1', 'GET', `/${copy._id}/content`)).body.length, PNG.length);
});

test('search inside documents, thumbnails, stars and recent', async () => {
  const doc = (await upload('u1', 'Security overview.pdf', PDF, { visibility: 'view' })).body.data.item;
  assert.equal((await api('u2', 'PUT', `/${doc._id}/derived`, { pages: 4 })).status, 403);
  const thumb = `data:image/png;base64,${PNG.toString('base64')}`;
  const set = await api('u1', 'PUT', `/${doc._id}/derived`, { version: 1, pages: 4, text: 'Tenant isolation keeps every workspace separate. Encryption at rest protects backups.', thumbnail: thumb });
  assert.equal(set.status, 200);
  assert.equal(set.body.data.hasThumbnail, true);
  assert.equal((await api('u1', 'PUT', `/${doc._id}/derived`, { version: 9, pages: 1 })).status, 409);
  assert.equal((await api('u1', 'PUT', `/${doc._id}/derived`, { thumbnail: 'data:image/svg+xml;base64,AAAA' })).status, 422);

  const thumbRes = await api('u2', 'GET', `/${doc._id}/thumbnail`);
  assert.equal(thumbRes.headers.get('content-type'), 'image/png');

  const results = (await api('u2', 'GET', `/search?q=${encodeURIComponent('encryption')}`)).body.data.results;
  assert.equal(results[0].id, doc._id);
  assert.match(results[0].snippet, /Encryption at rest/);
  // Private documents never turn up in someone else's search.
  const priv = (await upload('u1', 'Salary bands.txt', Buffer.from('confidential encryption keys'))).body.data.item;
  assert.ok(!(await api('u2', 'GET', '/search?q=encryption')).body.data.results.some((r) => r.id === priv._id));

  await api('u2', 'PUT', `/${doc._id}/star`);
  const listed = (await api('u2', 'GET', '/')).body.data.items.find((i) => i._id === doc._id);
  assert.equal(listed.starred, true);
  assert.equal(listed.pages, 4);
  assert.equal((await api('u1', 'GET', '/')).body.data.items.find((i) => i._id === doc._id).starred, false, 'stars are per person');

  await api('u2', 'GET', `/${doc._id}/content`);
  assert.equal((await api('u2', 'GET', '/recent')).body.data.recent[0].id, doc._id);
});

/* ── Phase 2: sharing and links ─────────────────────────── */

async function share(token, method, path, body) {
  const res = await fetch(`${base}/api/share${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const userId = async (key) => (await mongoose.connection.db.collection('users').findOne({ email: `${key}@docs.test` }))._id.toString();

test('sharing with people: viewers and editors, inherited from folders, notified, owner-only changes', async () => {
  const folder = (await api('u1', 'POST', '/folders', { name: 'Shared plans' })).body.data.item;
  const file = (await upload('u1', 'Plan.pdf', PDF, { parentId: folder._id })).body.data.item;
  const u2 = await userId('u2');

  const shared = await api('u1', 'PUT', `/${folder._id}/access`, { entries: [{ userId: u2, role: 'viewer' }] });
  assert.equal(shared.status, 200);
  assert.deepEqual(shared.body.data.item.sharedWith.map((p) => [p.name, p.role]), [['u2', 'viewer']]);

  const seen = (await api('u2', 'GET', '/')).body.data.items.find((i) => i._id === file._id);
  assert.ok(seen, 'the file inside a shared folder is visible');
  assert.equal(seen.sharedWithMe, true);
  assert.equal(seen.canEdit, false);
  assert.ok(!(await api('admin', 'GET', '/')).body.data.items.some((i) => i._id === file._id), 'still private to everyone else');
  assert.equal((await api('u2', 'GET', `/${file._id}/content`)).status, 200);
  assert.equal((await api('u2', 'PUT', `/${file._id}`, { name: 'x' })).status, 403);
  assert.equal((await api('u2', 'PUT', `/${folder._id}/access`, { entries: [] })).status, 403, 'only the owner or an admin changes sharing');

  const notes = await mongoose.connection.db.collection('notifications').find({ type: 'document_shared' }).toArray();
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /shared the folder “Shared plans” with you/);
  assert.equal(notes[0].link, `/documents?doc=${folder._id}`);

  await api('u1', 'PUT', `/${folder._id}/access`, { entries: [{ userId: u2, role: 'editor' }] });
  assert.equal((await api('u2', 'PUT', `/${file._id}`, { name: 'Plan (edited)' })).status, 200);
  assert.equal(await mongoose.connection.db.collection('notifications').countDocuments({ type: 'document_shared' }), 1, 'a role change is not a new share');

  // The owner can't be added; outsiders and unknown people are refused.
  const outsider = await userId('outsider');
  assert.equal((await api('u1', 'PUT', `/${folder._id}/access`, { entries: [{ userId: outsider, role: 'viewer' }] })).status, 422);

  await api('u1', 'PUT', `/${folder._id}/access`, { entries: [] });
  assert.equal((await api('u2', 'GET', `/${file._id}`)).status, 404);
  const activity = (await api('u1', 'GET', `/${folder._id}/activity`)).body.data.activity.filter((a) => a.action === 'shared').map((a) => a.detail);
  assert.deepEqual(activity, ['Stopped sharing with u2', 'U2 can now edit', 'Shared with u2 (can view)']);
});

test('links for anyone: password, expiry, turned off, gone with the trash; owner or admin only', async () => {
  const file = (await upload('u1', 'Brochure.pdf', PDF, { visibility: 'edit' })).body.data.item;
  assert.equal((await api('u2', 'POST', `/${file._id}/links`, { days: 7 })).status, 403, 'editors can’t publish it');
  assert.equal((await api('u1', 'POST', `/${file._id}/links`, { days: 5 })).status, 422);

  const open = (await api('u1', 'POST', `/${file._id}/links`, { days: 7 })).body.data.link;
  const token = open.url.split('/').pop();
  const meta = await share(null, 'GET', `/${token}`);
  assert.equal(meta.status, 200);
  assert.equal(meta.body.data.file.name, 'Brochure');
  assert.equal(meta.body.data.file.needsPassword, false);
  assert.equal(meta.body.data.file.workspace, 'Acme');
  const bytes = await share(null, 'POST', `/${token}/content`, {});
  assert.equal(bytes.status, 200);
  assert.equal(bytes.body.length, PDF.length);
  assert.equal(bytes.headers.get('x-content-type-options'), 'nosniff');

  const locked = (await api('u1', 'POST', `/${file._id}/links`, { days: 1, password: 'correct horse' })).body.data.link;
  const lockedToken = locked.url.split('/').pop();
  assert.equal((await share(null, 'GET', `/${lockedToken}`)).body.data.file.needsPassword, true);
  assert.equal((await share(null, 'POST', `/${lockedToken}/content`, {})).status, 401);
  assert.equal((await share(null, 'POST', `/${lockedToken}/content`, { password: 'wrong one' })).status, 401);
  assert.equal((await share(null, 'POST', `/${lockedToken}/content`, { password: 'correct horse' })).status, 200);

  const links = (await api('u1', 'GET', `/${file._id}/links`)).body.data.links;
  assert.equal(links.length, 2);
  assert.equal(links.find((l) => l.id === open.id).views, 1);

  await api('u1', 'DELETE', `/${file._id}/links/${open.id}`);
  assert.equal((await share(null, 'GET', `/${token}`)).status, 404);
  assert.equal((await share(null, 'GET', '/not-a-real-token-but-long-enough-to-check-xx')).status, 404);

  // Expired links stop working.
  await mongoose.connection.db.collection('docsharelinks').updateOne({ _id: new mongoose.Types.ObjectId(locked.id) }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await share(null, 'GET', `/${lockedToken}`)).status, 404);

  const third = (await api('u1', 'POST', `/${file._id}/links`, { days: 30 })).body.data.link;
  await api('u1', 'DELETE', `/${file._id}`);
  assert.equal((await share(null, 'GET', `/${third.url.split('/').pop()}`)).status, 404, 'a trashed file’s links stop working');
  await api('u1', 'DELETE', `/${file._id}/purge`);
  assert.equal(await mongoose.connection.db.collection('docsharelinks').countDocuments({ docId: new mongoose.Types.ObjectId(file._id) }), 0);
});

test('attached to projects and calendar events, shown where each person can see them', async () => {
  const { default: Project } = await import('../models/Project.model.js');
  const { default: CalendarEvent } = await import('../models/CalendarEvent.model.js');
  const u1 = await userId('u1');
  const tenantId = (await mongoose.connection.db.collection('users').findOne({ email: 'u1@docs.test' })).tenantId;
  const mine = await Project.create({ title: 'Website relaunch', tenantId, createdBy: u1 });
  const theirs = await Project.create({ title: 'Admin budget', tenantId, createdBy: await userId('admin') });
  const doc = (await upload('u1', 'Wireframes.png', PNG, { visibility: 'view' })).body.data.item;

  assert.equal((await api('u1', 'PUT', `/${doc._id}/projects/${mine._id}`)).status, 200);
  assert.equal((await api('u1', 'PUT', `/${doc._id}/projects/${theirs._id}`)).status, 404, 'users only see their own projects');
  assert.equal((await api('admin', 'PUT', `/${doc._id}/projects/${theirs._id}`)).status, 200, 'anyone who can see the document and change the project can attach it');
  assert.equal((await api('u2', 'PUT', `/${doc._id}/projects/${mine._id}`)).status, 404);

  const forProject = (await api('u1', 'GET', `/for-project/${mine._id}`)).body.data;
  assert.deepEqual(forProject.items.map((i) => i.name), ['Wireframes']);

  await CalendarEvent.create({ tenantId, title: 'Design review', start: new Date('2026-12-02T15:00:00Z'), end: new Date('2026-12-02T16:00:00Z'), timeZone: 'UTC', createdBy: await userId('admin'), visibility: 'public', slug: 'design-review', attachments: [{ name: 'Wireframes', url: `/documents?doc=${doc._id}`, documentId: doc._id }] });
  const usedByU1 = (await api('u1', 'GET', `/${doc._id}/used-in`)).body.data;
  assert.deepEqual(usedByU1.projects.map((p) => p.title), ['Website relaunch']);
  assert.equal(usedByU1.hidden, 1, 'a project they can’t see is counted, not named');
  assert.deepEqual(usedByU1.events.map((e) => e.title), ['Design review']);
  const usedByAdmin = (await api('admin', 'GET', `/${doc._id}/used-in`)).body.data;
  assert.deepEqual(usedByAdmin.projects.map((p) => p.title).sort(), ['Admin budget', 'Website relaunch']);

  // Events may only attach documents the person attaching them can see; the link always points at the library.
  const { checkEventAttachments } = await import('../services/documents-sharing.service.js');
  const privateDoc = (await upload('u1', 'Secret.txt', Buffer.from('private'))).body.data.item;
  const admin = { userId: await userId('admin'), tenantId, role: 'admin' };
  await assert.rejects(checkEventAttachments(admin, [{ name: 'x', url: '/x', documentId: privateDoc._id }]), /aren’t shared with you/);
  const fixed = await checkEventAttachments(admin, [{ name: 'Wireframes', url: 'https://evil.example', documentId: doc._id }]);
  assert.equal(fixed[0].url, `/documents?doc=${doc._id}`);
  // An event keeps documents it already had, even ones later trashed, so it can still be saved.
  const event = await CalendarEvent.findOne({ slug: 'design-review' });
  await api('u1', 'DELETE', `/${doc._id}`);
  assert.equal((await checkEventAttachments(admin, event.attachments.map((a) => a.toObject()), String(event._id))).length, 1);
  await assert.rejects(checkEventAttachments(admin, event.attachments.map((a) => a.toObject())), /aren’t in the library any more/);
  await api('u1', 'POST', `/${doc._id}/restore`);
  const members = (await api('u1', 'GET', '/members')).body.data.members;
  assert.ok(members.length >= 3 && members.every((m) => !('email' in m)), 'the share picker shows names, never email addresses');

  await api('u1', 'DELETE', `/${doc._id}/projects/${mine._id}`);
  assert.deepEqual((await api('u1', 'GET', `/for-project/${mine._id}`)).body.data.items, []);
});
