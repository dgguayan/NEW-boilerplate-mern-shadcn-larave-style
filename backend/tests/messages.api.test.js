// Integration tests for /api/messaging and the Socket.IO server (<db>_messaging_test).
import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { io as connect } from 'socket.io-client';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${uri.pathname.slice(1) || 'app'}_messaging_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';

let server;
let io;
let base;
let Message;
let Notification;
const tokens = {};
const ids = {};
const sockets = [];

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
let n = 0;
const cid = () => `test-${Date.now()}-${++n}`;

async function api(who, method, path, body) {
  const res = await fetch(`${base}/api/messaging${path}`, {
    method,
    headers: { ...(tokens[who] && { Authorization: `Bearer ${tokens[who]}` }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}

const data = (r) => {
  assert.ok(r.status < 300, `expected success, got ${r.status}: ${JSON.stringify(r.body?.message ?? r.body)}`);
  return r.body.data;
};

async function upload(who, conversationId, fileName, bytes, query = {}) {
  const qs = new URLSearchParams({ fileName, ...query });
  const res = await fetch(`${base}/api/messaging/conversations/${conversationId}/uploads?${qs}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  return { status: res.status, body: await res.json() };
}

const send = (who, conversationId, text, extra = {}) => api(who, 'POST', `/conversations/${conversationId}/messages`, { clientId: cid(), text, ...extra });

function socketFor(who, token = tokens[who]) {
  const s = connect(base, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(s);
  return s;
}
const once = (s, event, ms = 3000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no ${event} within ${ms} ms`)), ms);
    s.once(event, (payload) => {
      clearTimeout(t);
      resolve(payload);
    });
  });

before(async () => {
  const { default: app } = await import('../app.js');
  const { attachMessaging } = await import('../services/messaging-realtime.js');
  const { default: Tenant } = await import('../models/Tenant.model.js');
  const { default: User } = await import('../models/User.model.js');
  ({ default: Message } = await import('../models/Message.model.js'));
  ({ default: Notification } = await import('../models/Notification.model.js'));
  const { signAccessToken } = await import('../utils/jwt.js');
  await mongoose.connect(process.env.MONGO_URI);
  await mongoose.connection.db.dropDatabase();
  const [acme, other] = await Tenant.create([{ name: 'Acme', slug: 'acme-msg' }, { name: 'Other', slug: 'other-msg' }]);
  for (const [key, role, tenant] of [['admin', 'admin', acme], ['ana', 'user', acme], ['ben', 'user', acme], ['cy', 'manager', acme], ['dee', 'user', acme], ['outsider', 'admin', other]]) {
    const user = await User.create({ name: key, email: `${key}@msg.test`, passwordHash: 'x'.repeat(60), role, tenantId: tenant._id });
    ids[key] = String(user._id);
    tokens[key] = signAccessToken({ userId: user._id, tenantId: tenant._id, role, name: key });
  }
  await Message.init();
  server = app.listen(0);
  io = attachMessaging(server);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  for (const s of sockets) s.close();
  await new Promise((resolve) => io.close(() => resolve()));
  await new Promise((resolve) => setTimeout(resolve, 100)); // presence writes from the last disconnects
  server?.closeAllConnections?.();
  server?.close();
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('direct chats: one per pair, only for workspace members, invisible to others', async () => {
  const a = data(await api('ana', 'POST', '/conversations', { type: 'direct', userId: ids.ben }));
  const b = data(await api('ben', 'POST', '/conversations', { type: 'direct', userId: ids.ana }));
  assert.equal(a.id, b.id);
  assert.equal(a.name, 'ben');
  assert.equal(a.canSend, true);

  // Listed for nobody until someone writes in it.
  assert.equal(data(await api('ben', 'GET', '/conversations')).conversations.length, 0);
  assert.equal(data(await api('ana', 'GET', '/conversations')).conversations.length, 0);
  assert.equal(data(await api('cy', 'GET', '/conversations')).conversations.length, 0);

  assert.equal((await api('ana', 'POST', '/conversations', { type: 'direct', userId: ids.outsider })).status, 422);
  assert.equal((await api('ana', 'POST', '/conversations', { type: 'direct', userId: ids.ana })).status, 422);
  assert.equal((await api('cy', 'GET', `/conversations/${a.id}`)).status, 404);
  assert.equal((await api('cy', 'GET', `/conversations/${a.id}/messages`)).status, 404);
  assert.equal((await send('cy', a.id, 'hi')).status, 404);
  assert.equal((await api('outsider', 'GET', `/conversations/${a.id}`)).status, 404);
  assert.equal((await api(null, 'GET', '/conversations')).status, 401);
  // Administrators get no way into other people's chats.
  assert.equal((await api('admin', 'GET', `/conversations/${a.id}/messages`)).status, 404);
});

test('sending: clean text, retries stored once, unread counts and read receipts', async () => {
  const chat = data(await api('ana', 'POST', '/conversations', { type: 'direct', userId: ids.cy }));
  const clientId = cid();
  const first = await api('ana', 'POST', `/conversations/${chat.id}/messages`, { clientId, text: '  Hello‮ there\u0007 \r\n' });
  assert.equal(first.status, 201);
  assert.equal(first.body.data.message.text, 'Hello there');
  const again = await api('ana', 'POST', `/conversations/${chat.id}/messages`, { clientId, text: 'Hello there' });
  assert.equal(again.status, 200);
  assert.equal(again.body.data.duplicate, true);
  assert.equal(again.body.data.message.id, first.body.data.message.id);
  assert.equal(await Message.countDocuments({ conversationId: chat.id }), 1);

  assert.equal((await send('ana', chat.id, '   ')).status, 422);
  assert.equal((await send('ana', chat.id, 'x'.repeat(4001))).status, 422);
  assert.equal((await api('ana', 'POST', `/conversations/${chat.id}/messages`, { clientId: 'bad id!', text: 'x' })).status, 422);

  await send('ana', chat.id, 'Second');
  const cyList = data(await api('cy', 'GET', '/conversations')).conversations;
  const row = cyList.find((c) => c.id === chat.id);
  assert.equal(row.unread, 2);
  assert.equal(row.lastMessage.preview, 'Second');
  assert.equal(data(await api('cy', 'GET', '/unread')).total, 2);

  // Opening the list marked them delivered for Cy; reading marks them read.
  let detail = data(await api('ana', 'GET', `/conversations/${chat.id}`));
  assert.equal(detail.members.find((m) => m.id === ids.cy).lastDeliveredSeq, 2);
  assert.equal(detail.members.find((m) => m.id === ids.cy).lastReadSeq, 0);
  data(await api('cy', 'POST', `/conversations/${chat.id}/read`, { seq: 99 }));
  detail = data(await api('ana', 'GET', `/conversations/${chat.id}`));
  assert.equal(detail.members.find((m) => m.id === ids.cy).lastReadSeq, 2); // capped at the last message
  assert.equal(data(await api('cy', 'GET', '/unread')).total, 0);
});

test('paging: newest first page, older pages, catching up and jumping to a message', async () => {
  const chat = data(await api('ben', 'POST', '/conversations', { type: 'direct', userId: ids.dee }));
  for (let i = 1; i <= 25; i++) await send(i % 2 ? 'ben' : 'dee', chat.id, `m${i}`);
  const latest = data(await api('ben', 'GET', `/conversations/${chat.id}/messages?limit=10`));
  assert.deepEqual(latest.messages.map((m) => m.text), ['m16', 'm17', 'm18', 'm19', 'm20', 'm21', 'm22', 'm23', 'm24', 'm25']);
  assert.equal(latest.hasMoreBefore, true);
  const older = data(await api('ben', 'GET', `/conversations/${chat.id}/messages?limit=10&before=${latest.messages[0].seq}`));
  assert.equal(older.messages.at(-1).text, 'm15');
  const after = data(await api('ben', 'GET', `/conversations/${chat.id}/messages?after=23`));
  assert.deepEqual(after.messages.map((m) => m.text), ['m24', 'm25']);
  const around = data(await api('ben', 'GET', `/conversations/${chat.id}/messages?around=5&limit=6`));
  assert.deepEqual(around.messages.map((m) => m.seq), [2, 3, 4, 5, 6, 7]);
  assert.equal((await api('ben', 'GET', `/conversations/${chat.id}/messages?before=3&after=1`)).status, 422);
});

test('editing, unsending, deleting for me, reactions, replies and forwarding follow their rules', async () => {
  const chat = data(await api('ana', 'POST', '/conversations', { type: 'direct', userId: ids.dee }));
  const msg = data(await send('ana', chat.id, 'Original')).message;

  assert.equal((await api('dee', 'PUT', `/messages/${msg.id}`, { text: 'Hijack' })).status, 403);
  const edited = data(await api('ana', 'PUT', `/messages/${msg.id}`, { text: 'Edited' })).message;
  assert.equal(edited.text, 'Edited');
  assert.ok(edited.editedAt);

  await Message.collection.updateOne({ _id: new mongoose.Types.ObjectId(msg.id) }, { $set: { createdAt: new Date(Date.now() - 16 * 60 * 1000) } });
  const late = await api('ana', 'PUT', `/messages/${msg.id}`, { text: 'Too late' });
  assert.equal(late.status, 422);
  assert.match(late.body.message, /15 minutes/);

  // Reactions: an emoji only, toggled per person.
  assert.equal((await api('dee', 'PUT', `/messages/${msg.id}/reactions`, { emoji: 'lol' })).status, 422);
  data(await api('dee', 'PUT', `/messages/${msg.id}/reactions`, { emoji: '👍' }));
  data(await api('dee', 'PUT', `/messages/${msg.id}/reactions`, { emoji: '👍' }));
  let reacted = data(await api('ana', 'PUT', `/messages/${msg.id}/reactions`, { emoji: '❤️' })).message;
  assert.deepEqual(reacted.reactions.map((r) => r.emoji).sort(), ['❤️', '👍']);
  reacted = data(await api('dee', 'DELETE', `/messages/${msg.id}/reactions?emoji=${encodeURIComponent('👍')}`)).message;
  assert.deepEqual(reacted.reactions.map((r) => r.emoji), ['❤️']);

  // Replies carry a preview of the original.
  const reply = data(await send('dee', chat.id, 'Answer', { replyToId: msg.id })).message;
  assert.equal(reply.replyTo.id, msg.id);
  assert.equal(reply.replyTo.text, 'Edited');

  // Forwarding: into chats the forwarder can write in only.
  const other = data(await api('ana', 'POST', '/conversations', { type: 'direct', userId: ids.ben }));
  const fwdId = cid();
  const fwd = data(await api('ana', 'POST', `/messages/${reply.id}/forward`, { clientId: fwdId, conversationIds: [other.id] }));
  assert.equal(fwd.messages[0].forwarded, true);
  assert.equal(fwd.messages[0].text, 'Answer');
  data(await api('ana', 'POST', `/messages/${reply.id}/forward`, { clientId: fwdId, conversationIds: [other.id] }));
  assert.equal(await Message.countDocuments({ conversationId: other.id, forwarded: true }), 1);
  const stranger = data(await api('cy', 'POST', '/conversations', { type: 'direct', userId: ids.ben }));
  assert.equal((await api('ana', 'POST', `/messages/${reply.id}/forward`, { clientId: cid(), conversationIds: [stranger.id] })).status, 404);

  // Delete for me hides it for that person only.
  data(await api('dee', 'POST', `/messages/${msg.id}/hide`));
  const deeView = data(await api('dee', 'GET', `/conversations/${chat.id}/messages`)).messages;
  assert.ok(!deeView.some((m) => m.id === msg.id));
  assert.equal(deeView.find((m) => m.id === reply.id).replyTo.unavailable, true);
  const anaView = data(await api('ana', 'GET', `/conversations/${chat.id}/messages`)).messages;
  assert.ok(anaView.some((m) => m.id === msg.id));

  // Unsend: own messages, within 24 hours; leaves a marker.
  assert.equal((await api('ana', 'POST', `/messages/${reply.id}/unsend`)).status, 403);
  const unsent = data(await api('dee', 'POST', `/messages/${reply.id}/unsend`)).message;
  assert.ok(unsent.unsentAt);
  assert.equal(unsent.text, '');
  assert.equal(unsent.replyTo, null);
  await Message.collection.updateOne({ _id: new mongoose.Types.ObjectId(msg.id) }, { $set: { createdAt: new Date(Date.now() - 25 * 3600 * 1000) } });
  assert.equal((await api('ana', 'POST', `/messages/${msg.id}/unsend`)).status, 422);
  assert.equal((await send('ana', chat.id, 'x', { replyToId: reply.id })).status, 422);
});

test('groups: admins manage, members don’t, leaving hands over admin, history follows membership', async () => {
  assert.equal((await api('ana', 'POST', '/conversations', { type: 'group', name: 'Team', memberIds: [ids.outsider] })).status, 422);
  const group = data(await api('ana', 'POST', '/conversations', { type: 'group', name: ' Launch  team ', memberIds: [ids.ben, ids.cy] }));
  assert.equal(group.name, 'Launch  team');
  assert.equal(group.role, 'admin');
  assert.equal(group.memberCount, 3);
  assert.ok(await Notification.exists({ userId: ids.ben, type: 'message_group_added' }));

  await send('ana', group.id, 'before dee');
  assert.equal((await api('ben', 'PUT', `/conversations/${group.id}`, { name: 'Mine' })).status, 403);
  assert.equal((await api('ben', 'POST', `/conversations/${group.id}/members`, { userIds: [ids.dee] })).status, 403);
  assert.equal((await api('ben', 'DELETE', `/conversations/${group.id}/members/${ids.cy}`)).status, 403);

  data(await api('ana', 'PUT', `/conversations/${group.id}`, { name: 'Launch' }));
  data(await api('ana', 'POST', `/conversations/${group.id}/members`, { userIds: [ids.dee] }));
  // Dee sees messages from when she joined, not before.
  const deeSees = data(await api('dee', 'GET', `/conversations/${group.id}/messages`)).messages;
  assert.ok(!deeSees.some((m) => m.text === 'before dee'));
  assert.ok(deeSees.some((m) => m.kind === 'system' && m.system.action === 'added'));
  await send('dee', group.id, 'hello all');

  // Members leave; when the only admin leaves, the longest-standing member takes over.
  data(await api('ana', 'PUT', `/conversations/${group.id}/members/${ids.cy}`, { role: 'admin' }));
  data(await api('ana', 'PUT', `/conversations/${group.id}/members/${ids.cy}`, { role: 'member' }));
  assert.equal((await api('ana', 'PUT', `/conversations/${group.id}/members/${ids.ana}`, { role: 'member' })).status, 422);
  const left = data(await api('ana', 'POST', `/conversations/${group.id}/leave`));
  assert.equal(left.left, true);
  assert.equal(left.canSend, false);
  assert.equal((await send('ana', group.id, 'still here?')).status, 403);
  const detail = data(await api('ben', 'GET', `/conversations/${group.id}`));
  assert.equal(detail.members.find((m) => m.id === ids.ben).role, 'admin');
  assert.ok(!detail.members.some((m) => m.id === ids.ana));

  // Ana keeps read-only history up to her leaving, and nothing after.
  await send('ben', group.id, 'after ana left');
  const anaSees = data(await api('ana', 'GET', `/conversations/${group.id}/messages`)).messages;
  assert.ok(anaSees.some((m) => m.text === 'hello all'));
  assert.ok(!anaSees.some((m) => m.text === 'after ana left'));
  assert.equal(anaSees.at(-1).system?.action, 'left');

  // Removed members lose the ability to post; admin can remove.
  data(await api('ben', 'DELETE', `/conversations/${group.id}/members/${ids.dee}`));
  assert.equal((await send('dee', group.id, 'hi')).status, 403);
  data(await api('ana', 'DELETE', `/conversations/${group.id}`)); // from her list
  assert.equal((await api('ana', 'GET', `/conversations/${group.id}`)).status, 404);
  assert.equal((await api('ben', 'DELETE', `/conversations/${group.id}`)).status, 422);
});

test('pin, archive, mute and clear are personal', async () => {
  const chat = data(await api('cy', 'POST', '/conversations', { type: 'direct', userId: ids.dee }));
  await send('dee', chat.id, 'one');
  const before = data(await api('cy', 'GET', '/unread')).total;
  const set = data(await api('cy', 'PUT', `/conversations/${chat.id}/settings`, { pinned: true, archived: true, mute: '8h' }));
  assert.equal(set.pinned, true);
  assert.equal(set.archived, true);
  assert.equal(set.muted, true);
  assert.equal(data(await api('cy', 'GET', '/unread')).total, before - 1); // muted and archived don't count
  const deeView = data(await api('dee', 'GET', `/conversations/${chat.id}`));
  assert.equal(deeView.pinned, false);
  assert.equal(deeView.muted, false);
  assert.equal((await api('cy', 'PUT', `/conversations/${chat.id}/settings`, { mute: 'forever' })).status, 422);

  data(await api('cy', 'POST', `/conversations/${chat.id}/clear`));
  assert.equal(data(await api('cy', 'GET', `/conversations/${chat.id}/messages`)).messages.length, 0);
  assert.equal(data(await api('dee', 'GET', `/conversations/${chat.id}/messages`)).messages.length, 1);
});

test('search finds only what the person can see', async () => {
  const chat = data(await api('ben', 'POST', '/conversations', { type: 'direct', userId: ids.cy }));
  await send('ben', chat.id, 'The quarterly budget is ready');
  const secret = data(await api('ana', 'POST', '/conversations', { type: 'group', name: 'Budget secrets', memberIds: [ids.dee] }));
  await send('ana', secret.id, 'Secret budget numbers');

  const found = data(await api('cy', 'GET', '/search?q=budget'));
  assert.deepEqual(found.messages.map((m) => m.text), ['The quarterly budget is ready']);
  assert.equal(found.conversations.length, 0);
  const anas = data(await api('ana', 'GET', '/search?q=budget'));
  assert.ok(anas.conversations.some((c) => c.name === 'Budget secrets'));
  assert.ok(data(await api('ana', 'GET', '/search?q=b.*')).messages.length === 0); // treated as text, not a pattern
  const people = data(await api('ana', 'GET', '/people?q=BE'));
  assert.deepEqual(people.people.map((p) => p.name), ['ben']);
  assert.equal(people.people[0].email, undefined);
});

test('attachments: type and content checks, members-only signed links, byte ranges, unsend removes', async () => {
  const chat = data(await api('ana', 'POST', '/conversations', { type: 'direct', userId: ids.ben }));
  assert.equal((await upload('ana', chat.id, 'tool.exe', PNG)).status, 415);
  assert.equal((await upload('ana', chat.id, 'fake.png', Buffer.from('<html></html>'))).status, 415);
  assert.equal((await upload('ana', chat.id, 'empty.png', Buffer.alloc(0))).status, 422);
  assert.equal((await upload('cy', chat.id, 'photo.png', PNG)).status, 404);

  const up = await upload('ana', chat.id, 'photo.png', PNG, { width: '640', height: '480' });
  assert.equal(up.status, 201);
  assert.equal(up.body.data.kind, 'image');
  assert.equal(up.body.data.width, 640);
  // Someone else can't send Ana's upload.
  assert.equal((await send('ben', chat.id, '', { uploadIds: [up.body.data.id] })).status, 422);
  const sent = data(await send('ana', chat.id, '', { uploadIds: [up.body.data.id] })).message;
  assert.equal(sent.attachments[0].name, 'photo.png');
  assert.equal((await send('ana', chat.id, '', { uploadIds: [up.body.data.id] })).status, 422); // already used
  const fileId = sent.attachments[0].fileId;

  const links = data(await api('ben', 'POST', '/files/links', { fileIds: [fileId] })).links;
  assert.ok(links[fileId]);
  assert.deepEqual(data(await api('cy', 'POST', '/files/links', { fileIds: [fileId] })).links, {});
  const url = `${base}/api${links[fileId].url}`;
  const full = await fetch(url);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'image/png');
  assert.equal(full.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), PNG);
  const part = await fetch(url, { headers: { Range: 'bytes=2-5' } });
  assert.equal(part.status, 206);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), PNG.subarray(2, 6));
  assert.equal((await fetch(url.replace(/t=[^&]+/, 't=forged'))).status, 403);
  // A link made for Ben doesn't work in another workspace's path.
  assert.equal((await fetch(url.replace(`/files/`, '/files/').replace(/files\/[0-9a-f]{24}/, `files/${'0'.repeat(24)}`))).status, 403);

  // Voice notes: audio types only.
  const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(40, 1)]);
  const voice = await upload('ben', chat.id, 'voice.ogg', ogg, { voice: '1', durationMs: '3200' });
  assert.equal(voice.status, 201);
  assert.equal(voice.body.data.kind, 'voice');
  assert.equal(voice.body.data.durationMs, 3200);
  assert.equal((await upload('ben', chat.id, 'voice.pdf', ogg, { voice: '1' })).status, 415);
  data(await api('ben', 'DELETE', `/uploads/${voice.body.data.id}`));

  // Delete-for-me cuts the link for that person; unsending removes the file for everyone.
  data(await api('ben', 'POST', `/messages/${sent.id}/hide`));
  assert.equal((await fetch(url)).status, 404);
  data(await api('ana', 'POST', `/messages/${sent.id}/unsend`));
  assert.equal(await mongoose.connection.db.collection('messages.files').countDocuments({ _id: new mongoose.Types.ObjectId(fileId) }), 0);
});

test('group photo: admins only, images only, visible to members', async () => {
  const group = data(await api('cy', 'POST', '/conversations', { type: 'group', name: 'Photo group', memberIds: [ids.dee] }));
  const put = (who, name, bytes) =>
    fetch(`${base}/api/messaging/conversations/${group.id}/photo?fileName=${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/octet-stream' },
      body: bytes,
    });
  assert.equal((await put('dee', 'p.png', PNG)).status, 403);
  assert.equal((await put('cy', 'p.pdf', PNG)).status, 415);
  const res = await put('cy', 'p.png', PNG);
  assert.equal(res.status, 200);
  const view = (await res.json()).data;
  assert.ok(view.photoFileId);
  assert.ok(data(await api('dee', 'POST', '/files/links', { fileIds: [view.photoFileId] })).links[view.photoFileId]);
  assert.deepEqual(data(await api('ana', 'POST', '/files/links', { fileIds: [view.photoFileId] })).links, {});
});

test('blocking stops direct messages both ways and adding to groups', async () => {
  const chat = data(await api('ben', 'POST', '/conversations', { type: 'direct', userId: ids.dee }));
  data(await api('dee', 'PUT', `/blocks/${ids.ben}`));
  const fromBen = await send('ben', chat.id, 'hello?');
  assert.equal(fromBen.status, 403);
  assert.match(fromBen.body.message, /can’t message dee/);
  const fromDee = await send('dee', chat.id, 'hello?');
  assert.match(fromDee.body.message, /Unblock/);
  assert.equal(data(await api('ben', 'GET', `/conversations/${chat.id}`)).canSend, false);
  assert.equal((await api('ben', 'POST', '/conversations', { type: 'group', name: 'G', memberIds: [ids.dee] })).status, 403);
  assert.deepEqual(data(await api('dee', 'GET', '/blocks')).blocked.map((b) => b.name), ['ben']);
  data(await api('dee', 'DELETE', `/blocks/${ids.ben}`));
  assert.equal((await send('ben', chat.id, 'hello again')).status, 201);
});

test('reports: snapshot with context for administrators, who can remove the message', async () => {
  const chat = data(await api('cy', 'POST', '/conversations', { type: 'direct', userId: ids.ana }));
  await send('ana', chat.id, 'context one');
  const bad = data(await send('ana', chat.id, 'Something nasty')).message;
  assert.equal((await api('ana', 'POST', `/messages/${bad.id}/report`, { reason: 'spam' })).status, 422);
  assert.equal((await api('cy', 'POST', `/messages/${bad.id}/report`, { reason: 'rude' })).status, 422);
  data(await api('cy', 'POST', `/messages/${bad.id}/report`, { reason: 'harassment', note: 'Not ok' }));
  assert.equal((await api('cy', 'POST', `/messages/${bad.id}/report`, { reason: 'harassment' })).status, 409);
  assert.ok(await Notification.exists({ userId: ids.admin, type: 'message_report' }));

  assert.equal((await api('cy', 'GET', '/reports')).status, 403);
  const { reports, open } = data(await api('admin', 'GET', '/reports'));
  assert.equal(open, 1);
  assert.equal(reports[0].message.text, 'Something nasty');
  assert.ok(reports[0].context.some((c) => c.text === 'context one'));
  assert.equal(reports[0].reporter.name, 'cy');
  assert.equal((await api('outsider', 'GET', '/reports')).body.data.reports.length, 0);

  data(await api('admin', 'PUT', `/reports/${reports[0].id}`, { action: 'remove' }));
  const after = data(await api('ana', 'GET', `/conversations/${chat.id}/messages`)).messages.find((m) => m.id === bad.id);
  assert.ok(after.unsentAt);
  assert.equal(after.moderated, true);
});

test('preferences are personal and validated', async () => {
  const p = data(await api('ben', 'GET', '/prefs'));
  assert.deepEqual(p, { sounds: true, inApp: true, browser: false, previews: true, showOnline: true });
  const q = data(await api('ben', 'PUT', '/prefs', { sounds: false, browser: true }));
  assert.equal(q.sounds, false);
  assert.equal(q.browser, true);
  assert.equal((await api('ben', 'PUT', '/prefs', { volume: 3 })).status, 422);
  assert.equal(data(await api('cy', 'GET', '/prefs')).sounds, true);
});

test('socket: refuses bad tokens, pushes messages, receipts, typing and presence', async () => {
  const bad = socketFor('ana', 'nope');
  const err = await once(bad, 'connect_error');
  assert.equal(err.message, 'unauthorized');

  const chat = data(await api('ana', 'POST', '/conversations', { type: 'direct', userId: ids.cy }));
  const anaSock = socketFor('ana');
  await once(anaSock, 'ready');
  const presence = once(anaSock, 'presence');
  const cySock = socketFor('cy');
  await once(cySock, 'ready');
  assert.deepEqual(await presence, { userId: ids.cy, online: true, lastSeenAt: null });
  const people = data(await api('ana', 'GET', '/people?q=cy')).people;
  assert.equal(people[0].online, true);

  const incoming = once(cySock, 'message:new');
  const sent = data(await send('ana', chat.id, 'live!')).message;
  const got = await incoming;
  assert.equal(got.message.text, 'live!');

  // Cy's app acknowledges it: Ana gets a delivered receipt.
  const receipt = once(anaSock, 'receipt');
  cySock.emit('delivered', { conversationId: chat.id, seq: sent.seq });
  const r = await receipt;
  assert.equal(r.userId, ids.cy);
  assert.equal(r.lastDeliveredSeq, sent.seq);

  const typing = once(anaSock, 'typing');
  cySock.emit('typing', { conversationId: chat.id, typing: true });
  assert.deepEqual(await typing, { conversationId: chat.id, userId: ids.cy, name: 'cy', typing: true });
  // Typing in a chat you're not in goes nowhere.
  const stray = once(anaSock, 'typing', 400).then(() => 'received', () => 'silent');
  socketFor('dee').emit('typing', { conversationId: chat.id, typing: true });
  assert.equal(await stray, 'silent');

  const updated = once(cySock, 'message:updated');
  await api('ana', 'PUT', `/messages/${sent.id}`, { text: 'live (edited)' });
  assert.equal((await updated).message.text, 'live (edited)');

  const offline = once(anaSock, 'presence');
  cySock.close();
  const off = await offline;
  assert.equal(off.online, false);
  assert.ok(off.lastSeenAt);
});
