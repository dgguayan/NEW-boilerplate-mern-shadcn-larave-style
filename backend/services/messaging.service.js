/*
 * Messaging: direct and group conversations inside one workspace.
 *
 * Every read and write starts from the caller's ConversationMember record, so a person only ever
 * reaches conversations they are (or were) in, and only the messages in their visible range
 * (see ConversationMember). Administrators get no extra access to conversations; they see
 * reported messages through reports (messaging-moderation.service.js).
 *
 * Writes come through the REST API; each change is then pushed to the members' open tabs
 * through messaging-hub (Socket.IO).
 */
import mongoose from 'mongoose';
import Conversation from '../models/Conversation.model.js';
import ConversationMember from '../models/ConversationMember.model.js';
import Message from '../models/Message.model.js';
import MessagingPrefs from '../models/MessagingPrefs.model.js';
import UserBlock from '../models/UserBlock.model.js';
import User from '../models/User.model.js';
import { emitToUsers, isConnected } from './messaging-hub.js';
import { notify, quietly } from './notification.service.js';

export const EDIT_WINDOW_MS = 15 * 60 * 1000;
export const UNSEND_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_GROUP_MEMBERS = 256;
export const MAX_TEXT = 4000;
export const PAGE_SIZE = 40;
const MAX_REACTIONS = 30; // distinct emoji per message
const FOREVER = new Date('9999-12-31T00:00:00Z');

export const httpError = (status, message) => Object.assign(new Error(message), { status });
const sid = (v) => String(v?._id ?? v);
const same = (a, b) => sid(a) === sid(b);
const oid = (v) => new mongoose.Types.ObjectId(sid(v));
const notFound = () => httpError(404, 'Conversation not found');

/* ── Text ─────────────────────────────────────────────── */

// Control characters and bidirectional overrides (which can disguise text) are removed.
const STRIP = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‎‏‪-‮⁦-⁩]/g;

export function cleanText(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(STRIP, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

const EMOJI_RE = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[‍️⃣#*0-9])+$/u;
const HAS_PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

export function isEmoji(value) {
  return typeof value === 'string' && value.length <= 32 && EMOJI_RE.test(value) && HAS_PICTURE.test(value);
}

const ATTACHMENT_WORD = { image: 'Photo', video: 'Video', audio: 'Audio', voice: 'Voice message', file: 'File' };

function previewOf(message) {
  if (message.unsentAt) return '';
  if (message.kind === 'system') return systemText(message.system);
  if (message.text) return message.text.slice(0, 140);
  const first = message.attachments?.[0];
  if (!first) return '';
  const word = ATTACHMENT_WORD[first.kind] || 'File';
  return first.kind === 'file' ? `${word}: ${first.name}` : message.attachments.length > 1 ? `${message.attachments.length} attachments` : word;
}

/** "Ana added Ben and Chris", as plain text, for previews and notifications. */
export function systemText(system = {}) {
  const who = system.actorName || 'Someone';
  const names = (system.targets || []).map((t) => t.name);
  const list = names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  switch (system.action) {
    case 'created': return `${who} created the group “${system.name}”`;
    case 'added': return `${who} added ${list}`;
    case 'removed': return `${who} removed ${list}`;
    case 'left': return `${who} left`;
    case 'renamed': return `${who} renamed the group to “${system.name}”`;
    case 'photo': return `${who} changed the group photo`;
    case 'photo_removed': return `${who} removed the group photo`;
    case 'admin': return `${who} made ${list} an admin`;
    case 'admin_removed': return `${who} removed ${list} as admin`;
    case 'admin_auto': return `${list} is now an admin`;
    default: return '';
  }
}

/* ── Membership and visibility ────────────────────────── */

const isActive = (m) => m.leftSeq == null;
const floorSeq = (m) => Math.max(m.joinedSeq || 0, m.clearedSeq || 0);
const isMuted = (m, now = Date.now()) => Boolean(m.mutedUntil && new Date(m.mutedUntil).getTime() > now);

/** The seq range a member can see, as a Mongo condition. */
function seqRange(m) {
  const range = { $gt: floorSeq(m) };
  if (m.leftSeq != null) range.$lte = m.leftSeq;
  return range;
}

const visibleFilter = (m) => ({ conversationId: m.conversationId, seq: seqRange(m), hiddenFor: { $ne: oid(m.userId) } });

const inRange = (m, seq) => seq > floorSeq(m) && (m.leftSeq == null || seq <= m.leftSeq);

function canSee(m, message) {
  return inRange(m, message.seq) && !(message.hiddenFor || []).some((u) => same(u, m.userId));
}

/** The caller's membership and the conversation, or a 404 (also for other workspaces). */
export async function access(user, conversationId) {
  if (!mongoose.isValidObjectId(conversationId)) throw notFound();
  const [member, conversation] = await Promise.all([
    ConversationMember.findOne({ tenantId: user.tenantId, conversationId, userId: user.userId }).lean(),
    Conversation.findOne({ _id: conversationId, tenantId: user.tenantId }).lean(),
  ]);
  if (!member || !conversation) throw notFound();
  return { member, conversation };
}

async function activeMemberIds(conversationId) {
  const list = await ConversationMember.find({ conversationId, leftSeq: null }).select('userId').lean();
  return list.map((m) => sid(m.userId));
}

/** A message the caller can see, with their membership. */
async function visibleMessage(user, messageId) {
  if (!mongoose.isValidObjectId(messageId)) throw httpError(404, 'Message not found');
  const message = await Message.findOne({ _id: messageId, tenantId: user.tenantId }).lean();
  if (!message) throw httpError(404, 'Message not found');
  const member = await ConversationMember.findOne({ conversationId: message.conversationId, userId: user.userId }).lean();
  if (!member || !canSee(member, message)) throw httpError(404, 'Message not found');
  return { message, member };
}

/* ── Blocks ───────────────────────────────────────────── */

/** Ids of everyone the person blocked or was blocked by. */
export async function blockedWith(user) {
  const rows = await UserBlock.find({ tenantId: user.tenantId, $or: [{ blockerId: user.userId }, { blockedId: user.userId }] }).lean();
  return new Set(rows.map((r) => (same(r.blockerId, user.userId) ? sid(r.blockedId) : sid(r.blockerId))));
}

async function blockBetween(tenantId, a, b) {
  const row = await UserBlock.findOne({ tenantId, $or: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] }).lean();
  if (!row) return null;
  return same(row.blockerId, a) ? 'byMe' : 'byThem';
}

/* ── Presence ─────────────────────────────────────────── */

/** Online / last seen for some people, as the viewer may see it (hidden by choice or by a block). */
export async function presenceFor(user, userIds, blocked) {
  const ids = [...new Set(userIds.map(sid))];
  if (!ids.length) return new Map();
  const blocks = blocked ?? (await blockedWith(user));
  const prefs = await MessagingPrefs.find({ tenantId: user.tenantId, userId: { $in: ids } }).select('userId showOnline lastSeenAt').lean();
  const byId = new Map(prefs.map((p) => [sid(p.userId), p]));
  return new Map(
    ids.map((id) => {
      const p = byId.get(id);
      const hidden = blocks.has(id) || p?.showOnline === false;
      return [id, hidden ? { online: false, lastSeenAt: null } : { online: isConnected(sid(user.tenantId), id), lastSeenAt: p?.lastSeenAt ?? null }];
    })
  );
}

/* ── Views ────────────────────────────────────────────── */

async function namesOf(ids) {
  const users = await User.find({ _id: { $in: [...new Set(ids.map(sid))] } }).select('name isActive').lean();
  return new Map(users.map((u) => [sid(u._id), u]));
}

const attachmentView = (a) => ({
  fileId: sid(a.fileId),
  kind: a.kind,
  name: a.name,
  size: a.size,
  mimeType: a.mimeType,
  width: a.width ?? null,
  height: a.height ?? null,
  durationMs: a.durationMs ?? null,
});

/** Messages as the viewer sees them, with names and the messages they reply to. */
async function messageViews(messages, member) {
  if (!messages.length) return [];
  const replyIds = messages.filter((m) => m.replyToId && !m.unsentAt).map((m) => m.replyToId);
  const replies = replyIds.length ? await Message.find({ _id: { $in: replyIds } }).lean() : [];
  const replyById = new Map(replies.map((r) => [sid(r._id), r]));
  const names = await namesOf([...messages.map((m) => m.senderId), ...replies.map((r) => r.senderId)]);
  return messages.map((m) => toView(m, names, replyById, member));
}

function toView(m, names, replyById = new Map(), member = null) {
  const unsent = Boolean(m.unsentAt);
  let replyTo = null;
  if (m.replyToId && !unsent) {
    const r = replyById.get(sid(m.replyToId));
    const unavailable = !r || (member && !canSee(member, r));
    replyTo = unavailable
      ? { id: sid(m.replyToId), unavailable: true }
      : {
          id: sid(r._id),
          seq: r.seq,
          senderId: sid(r.senderId),
          senderName: names.get(sid(r.senderId))?.name || 'Former member',
          text: r.unsentAt ? '' : (r.text || '').slice(0, 200),
          attachmentKind: r.unsentAt ? null : r.attachments?.[0]?.kind ?? null,
          unsent: Boolean(r.unsentAt),
        };
  }
  return {
    id: sid(m._id),
    conversationId: sid(m.conversationId),
    seq: m.seq,
    clientId: m.clientId ?? null,
    senderId: sid(m.senderId),
    senderName: names.get(sid(m.senderId))?.name || 'Former member',
    kind: m.kind,
    text: unsent ? '' : m.text,
    system: m.kind === 'system' ? { ...m.system, text: systemText(m.system), targets: (m.system?.targets || []).map((t) => ({ id: sid(t.id), name: t.name })) } : null,
    attachments: unsent ? [] : (m.attachments || []).map(attachmentView),
    replyTo,
    forwarded: Boolean(m.forwarded),
    reactions: unsent ? [] : (m.reactions || []).map((r) => ({ emoji: r.emoji, userId: sid(r.userId) })),
    editedAt: m.editedAt ?? null,
    unsentAt: m.unsentAt ?? null,
    moderated: Boolean(m.moderated),
    createdAt: m.createdAt,
  };
}

/** One message as everyone in the conversation sees it (for pushes). */
async function sharedView(message) {
  const [view] = await messageViews([message], null);
  return view;
}

function summaryFor(member, conversation, latest) {
  const lm = latest ?? conversation.lastMessage;
  if (!lm?.messageId && !lm?._id) return null;
  return {
    id: sid(lm.messageId ?? lm._id),
    seq: lm.seq,
    senderId: sid(lm.senderId),
    senderName: lm.senderName,
    kind: lm.kind,
    preview: lm.preview ?? previewOf(lm),
    unsent: Boolean(lm.unsent ?? lm.unsentAt),
    at: lm.at ?? lm.createdAt ?? conversation.lastMessageAt,
  };
}

/**
 * The viewer's own view of several conversations: name, the other person (direct), unread count,
 * their settings and the latest message they can see.
 */
async function conversationViews(user, members, conversations) {
  const byId = new Map(conversations.map((c) => [sid(c._id), c]));
  members = members.filter((m) => byId.has(sid(m.conversationId)));
  if (!members.length) return [];
  const me = oid(user.userId);

  // Unread: other people's messages after what I've read, in my visible range.
  const counts = new Map();
  const unreadOr = members.map((m) => ({
    conversationId: m.conversationId,
    seq: { ...seqRange(m), $gt: Math.max(floorSeq(m), m.lastReadSeq || 0) },
  }));
  const agg = await Message.aggregate([
    { $match: { $or: unreadOr, senderId: { $ne: me }, kind: 'text', unsentAt: null, hiddenFor: { $ne: me } } },
    { $group: { _id: '$conversationId', n: { $sum: 1 } } },
  ]);
  for (const row of agg) counts.set(sid(row._id), row.n);

  // The other person in each direct chat.
  const directIds = conversations.filter((c) => c.type === 'direct').map((c) => c._id);
  const others = directIds.length ? await ConversationMember.find({ conversationId: { $in: directIds }, userId: { $ne: me } }).select('conversationId userId').lean() : [];
  const otherOf = new Map(others.map((o) => [sid(o.conversationId), sid(o.userId)]));
  const people = await namesOf([...otherOf.values()]);
  const blocked = await blockedWith(user);
  const presence = await presenceFor(user, [...otherOf.values()], blocked);

  // The latest message each viewer can see is usually the conversation's last one; when it is
  // outside their range or hidden for them, look up the latest one they can see.
  const lastIds = conversations.map((c) => c.lastMessage?.messageId).filter(Boolean);
  const hidden = lastIds.length ? new Set((await Message.find({ _id: { $in: lastIds }, hiddenFor: me }).select('_id').lean()).map((m) => sid(m._id))) : new Set();
  const latestOf = new Map();
  await Promise.all(
    members.map(async (m) => {
      const c = byId.get(sid(m.conversationId));
      const lm = c.lastMessage;
      if (!lm?.messageId) return;
      if (inRange(m, lm.seq) && !hidden.has(sid(lm.messageId))) return;
      const latest = await Message.findOne(visibleFilter(m)).sort({ seq: -1 }).lean();
      const names = latest ? await namesOf([latest.senderId]) : null;
      latestOf.set(sid(c._id), latest ? { ...latest, senderName: names.get(sid(latest.senderId))?.name, preview: previewOf(latest) } : 'none');
    })
  );

  const counted = await ConversationMember.aggregate([
    { $match: { conversationId: { $in: conversations.filter((c) => c.type === 'group').map((c) => c._id) }, leftSeq: null } },
    { $group: { _id: '$conversationId', n: { $sum: 1 } } },
  ]);
  const memberCount = new Map(counted.map((r) => [sid(r._id), r.n]));

  return members.map((m) => {
    const c = byId.get(sid(m.conversationId));
    const otherId = otherOf.get(sid(c._id));
    const other = otherId ? people.get(otherId) : null;
    const latest = latestOf.get(sid(c._id));
    const direct = c.type === 'direct';
    const blockState = direct && otherId && blocked.has(otherId) ? 'blocked' : null;
    return {
      id: sid(c._id),
      type: c.type,
      name: direct ? other?.name || 'Former member' : c.name,
      hasPhoto: Boolean(c.photoFileId),
      photoFileId: c.photoFileId ? sid(c.photoFileId) : null,
      other: direct ? { id: otherId, name: other?.name || 'Former member', active: other?.isActive !== false, ...presence.get(otherId) } : null,
      role: m.role,
      left: !isActive(m),
      canSend: isActive(m) && (!direct || (other?.isActive !== false && !blockState)),
      blocked: blockState,
      memberCount: direct ? 2 : memberCount.get(sid(c._id)) || 0,
      pinned: Boolean(m.pinnedAt),
      pinnedAt: m.pinnedAt,
      archived: Boolean(m.archivedAt),
      muted: isMuted(m),
      mutedUntil: isMuted(m) ? m.mutedUntil : null,
      unread: counts.get(sid(c._id)) || 0,
      lastReadSeq: m.lastReadSeq || 0,
      seq: m.leftSeq ?? c.seq,
      lastMessage: latest === 'none' ? null : summaryFor(m, c, latest),
      lastMessageAt: latest === 'none' ? null : latest?.createdAt ?? c.lastMessageAt ?? null,
      createdAt: c.createdAt,
    };
  });
}

async function conversationView(user, conversationId) {
  const member = await ConversationMember.findOne({ tenantId: user.tenantId, conversationId, userId: user.userId }).lean();
  const conversation = await Conversation.findById(conversationId).lean();
  if (!member || !conversation) throw notFound();
  const [view] = await conversationViews(user, [member], [conversation]);
  return view;
}

/** Asks each listed person's open tabs to reload one conversation (its details changed). */
export function pushChanged(userIds, conversationId) {
  emitToUsers(userIds, 'conversation:changed', { conversationId: sid(conversationId) });
}

/* ── Conversations ────────────────────────────────────── */

/**
 * Every conversation the person is or was in. Opening the list also counts as the person's app
 * having received everything in it (delivered receipts).
 */
export async function listConversations({ user }) {
  const members = await ConversationMember.find({ tenantId: user.tenantId, userId: user.userId }).lean();
  if (!members.length) return [];
  const conversations = await Conversation.find({ _id: { $in: members.map((m) => m.conversationId) }, tenantId: user.tenantId }).lean();
  // A direct chat is listed once someone writes in it (the app shows one being started).
  const shown = conversations.filter((c) => c.type === 'group' || c.seq > 0);
  const views = await conversationViews(user, members, shown);
  await markAllDelivered(user, members, shown);
  return views.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.pinned && a.pinned ? new Date(b.pinnedAt) - new Date(a.pinnedAt) : 0) || new Date(b.lastMessageAt || b.createdAt) - new Date(a.lastMessageAt || a.createdAt));
}

export async function getConversation({ user, id }) {
  const { member, conversation } = await access(user, id);
  const [view] = await conversationViews(user, [member], [conversation]);
  const all = await ConversationMember.find({ conversationId: conversation._id }).lean();
  const listed = all.filter((m) => isActive(m) || conversation.type === 'direct');
  const people = await namesOf(listed.map((m) => m.userId));
  const presence = await presenceFor(user, listed.map((m) => m.userId));
  return {
    ...view,
    members: listed
      .map((m) => ({
        id: sid(m.userId),
        name: people.get(sid(m.userId))?.name || 'Former member',
        active: people.get(sid(m.userId))?.isActive !== false,
        role: m.role,
        isMe: same(m.userId, user.userId),
        joinedAt: m.joinedAt,
        lastReadSeq: m.lastReadSeq || 0,
        lastDeliveredSeq: m.lastDeliveredSeq || 0,
        ...presence.get(sid(m.userId)),
      }))
      .sort((a, b) => Number(b.role === 'admin') - Number(a.role === 'admin') || a.name.localeCompare(b.name)),
  };
}

async function activePeople(tenantId, ids) {
  const unique = [...new Set(ids.map(sid))];
  const users = await User.find({ tenantId, _id: { $in: unique }, isActive: { $ne: false } }).select('name').lean();
  if (users.length !== unique.length) throw httpError(422, 'Some of those people aren’t active members of this workspace.');
  return users;
}

/** Opens (or creates) the direct chat with one person. */
export async function openDirect({ user, userId }) {
  if (same(userId, user.userId)) throw httpError(422, 'Choose someone other than yourself.');
  const [other] = await activePeople(user.tenantId, [userId]);
  const directKey = [sid(user.userId), sid(other._id)].sort().join(':');
  let conversation = await Conversation.findOne({ tenantId: user.tenantId, directKey }).lean();
  if (!conversation) {
    try {
      conversation = (await Conversation.create({ tenantId: user.tenantId, type: 'direct', directKey, createdBy: user.userId })).toObject();
      await ConversationMember.insertMany([
        { tenantId: user.tenantId, conversationId: conversation._id, userId: user.userId },
        { tenantId: user.tenantId, conversationId: conversation._id, userId: other._id },
      ]);
    } catch (err) {
      if (err?.code !== 11000) throw err;
      conversation = await Conversation.findOne({ tenantId: user.tenantId, directKey }).lean(); // opened at the same moment by the other person
    }
  }
  return conversationView(user, conversation._id);
}

async function assertNoBlocks(user, ids, verb = 'add') {
  const blocked = await blockedWith(user);
  const clash = ids.map(sid).filter((id) => blocked.has(id));
  if (clash.length) {
    const names = await namesOf(clash);
    throw httpError(403, `You can’t ${verb} ${clash.map((id) => names.get(id)?.name).join(', ')} because one of you blocked the other.`);
  }
}

export async function createGroup({ user, name, memberIds }) {
  const others = [...new Set(memberIds.map(sid))].filter((id) => !same(id, user.userId));
  if (!others.length) throw httpError(422, 'Add at least one other person to the group.');
  if (others.length + 1 > MAX_GROUP_MEMBERS) throw httpError(422, `Groups can have up to ${MAX_GROUP_MEMBERS} members.`);
  const people = await activePeople(user.tenantId, others);
  await assertNoBlocks(user, others);
  const groupName = cleanText(name).replace(/\n/g, ' ');
  if (!groupName) throw httpError(422, 'Give the group a name.');

  const conversation = await Conversation.create({ tenantId: user.tenantId, type: 'group', name: groupName, createdBy: user.userId });
  await ConversationMember.insertMany([
    { tenantId: user.tenantId, conversationId: conversation._id, userId: user.userId, role: 'admin' },
    ...people.map((p) => ({ tenantId: user.tenantId, conversationId: conversation._id, userId: p._id })),
  ]);
  await postSystem(user, conversation._id, { action: 'created', name: groupName });
  await quietly('group added', () =>
    notify(user.tenantId, people.map((p) => ({
      userId: p._id,
      type: 'message_group_added',
      title: `${user.name} added you to “${groupName}”`,
      link: `/messages/${conversation._id}`,
    })))
  );
  pushChanged(others, conversation._id);
  return conversationView(user, conversation._id);
}

async function requireAdmin(user, id) {
  const { member, conversation } = await access(user, id);
  if (conversation.type !== 'group') throw httpError(422, 'Only group chats have these settings.');
  if (!isActive(member)) throw httpError(403, 'You’re no longer in this group.');
  if (member.role !== 'admin') throw httpError(403, 'Only group admins can do that.');
  return { member, conversation };
}

export async function renameGroup({ user, id, name }) {
  const { conversation } = await requireAdmin(user, id);
  const groupName = cleanText(name).replace(/\n/g, ' ');
  if (!groupName) throw httpError(422, 'Give the group a name.');
  if (groupName === conversation.name) return conversationView(user, id);
  await Conversation.updateOne({ _id: id }, { name: groupName });
  await postSystem(user, id, { action: 'renamed', name: groupName });
  pushChanged(await activeMemberIds(id), id);
  return conversationView(user, id);
}

/** Replaces or removes the group photo (the upload itself is handled by the uploads service). */
export async function setGroupPhoto({ user, id, fileId, removeOld }) {
  const { conversation } = await requireAdmin(user, id);
  await Conversation.updateOne({ _id: id }, fileId ? { photoFileId: fileId } : { $unset: { photoFileId: 1 } });
  if (conversation.photoFileId) await removeOld(conversation.photoFileId);
  await postSystem(user, id, { action: fileId ? 'photo' : 'photo_removed' });
  pushChanged(await activeMemberIds(id), id);
  return conversationView(user, id);
}

export async function addMembers({ user, id, userIds }) {
  const { conversation } = await requireAdmin(user, id);
  const current = await ConversationMember.find({ conversationId: id }).lean();
  const activeIds = new Set(current.filter(isActive).map((m) => sid(m.userId)));
  const adding = [...new Set(userIds.map(sid))].filter((u) => !activeIds.has(u));
  if (!adding.length) return getConversation({ user, id });
  if (activeIds.size + adding.length > MAX_GROUP_MEMBERS) throw httpError(422, `Groups can have up to ${MAX_GROUP_MEMBERS} members.`);
  const people = await activePeople(user.tenantId, adding);
  await assertNoBlocks(user, adding);

  const { seq } = await Conversation.findById(id).select('seq').lean();
  // Rejoining starts a new visible range: what was said while they were away stays hidden.
  await ConversationMember.bulkWrite(
    people.map((p) => ({
      updateOne: {
        filter: { conversationId: oid(id), userId: p._id },
        update: {
          $set: { tenantId: oid(user.tenantId), role: 'member', joinedAt: new Date(), joinedSeq: seq, leftSeq: null, clearedSeq: 0, lastReadSeq: seq, lastDeliveredSeq: seq, archivedAt: null },
          $unset: { leftAt: 1 },
        },
        upsert: true,
      },
    }))
  );
  await postSystem(user, id, { action: 'added', targets: people.map((p) => ({ id: p._id, name: p.name })) });
  await quietly('group added', () =>
    notify(user.tenantId, people.map((p) => ({
      userId: p._id,
      type: 'message_group_added',
      title: `${user.name} added you to “${conversation.name}”`,
      link: `/messages/${id}`,
    })))
  );
  pushChanged([...activeIds, ...adding], id);
  return getConversation({ user, id });
}

/** Ends a membership (leave or removal); the last admin to go hands over to the longest-standing member. */
async function endMembership(user, conversationId, targetId, system) {
  const { seq } = await Conversation.findById(conversationId).select('seq').lean();
  const target = await ConversationMember.findOneAndUpdate(
    { conversationId, userId: targetId, leftSeq: null },
    { leftSeq: seq + 1, leftAt: new Date(), role: 'member', pinnedAt: null },
    { new: false }
  ).lean();
  if (!target) throw httpError(404, 'That person isn’t in this group.');
  const message = await postSystem(user, conversationId, system);
  // They see the system message about their own leaving, then nothing more.
  await ConversationMember.updateOne({ _id: target._id }, { leftSeq: message.seq });

  const remaining = await ConversationMember.find({ conversationId, leftSeq: null }).sort({ joinedAt: 1 }).lean();
  if (target.role === 'admin' && remaining.length && !remaining.some((m) => m.role === 'admin')) {
    const heir = remaining[0];
    await ConversationMember.updateOne({ _id: heir._id }, { role: 'admin' });
    const names = await namesOf([heir.userId]);
    await postSystem(user, conversationId, { action: 'admin_auto', targets: [{ id: heir.userId, name: names.get(sid(heir.userId))?.name }] });
  }
  pushChanged([...remaining.map((m) => sid(m.userId)), sid(targetId)], conversationId);
}

export async function removeMember({ user, id, userId }) {
  if (same(userId, user.userId)) return leaveGroup({ user, id });
  await requireAdmin(user, id);
  const names = await namesOf([userId]);
  await endMembership(user, id, oid(userId), { action: 'removed', targets: [{ id: userId, name: names.get(sid(userId))?.name || 'Former member' }] });
  return getConversation({ user, id });
}

export async function leaveGroup({ user, id }) {
  const { member, conversation } = await access(user, id);
  if (conversation.type !== 'group') throw httpError(422, 'You can’t leave a direct chat. Archive or clear it instead.');
  if (!isActive(member)) throw httpError(422, 'You already left this group.');
  await endMembership(user, id, oid(user.userId), { action: 'left' });
  return conversationView(user, id);
}

export async function setMemberRole({ user, id, userId, role }) {
  await requireAdmin(user, id);
  if (same(userId, user.userId) && role === 'member') {
    const admins = await ConversationMember.countDocuments({ conversationId: id, leftSeq: null, role: 'admin' });
    if (admins < 2) throw httpError(422, 'Make someone else an admin first.');
  }
  const target = await ConversationMember.findOneAndUpdate({ conversationId: id, userId, leftSeq: null }, { role }, { new: false }).lean();
  if (!target) throw httpError(404, 'That person isn’t in this group.');
  if (target.role !== role) {
    const names = await namesOf([userId]);
    await postSystem(user, id, { action: role === 'admin' ? 'admin' : 'admin_removed', targets: [{ id: userId, name: names.get(sid(userId))?.name }] });
    pushChanged(await activeMemberIds(id), id);
  }
  return getConversation({ user, id });
}

const MUTE_FOR = { '1h': 3600e3, '8h': 8 * 3600e3, '1w': 7 * 24 * 3600e3 };

/** The person's own settings for a conversation: pinned, archived, muted. */
export async function updateSettings({ user, id, pinned, archived, mute }) {
  await access(user, id);
  const set = {};
  if (pinned !== undefined) set.pinnedAt = pinned ? new Date() : null;
  if (archived !== undefined) set.archivedAt = archived ? new Date() : null;
  if (mute !== undefined) set.mutedUntil = mute === 'off' ? null : mute === 'always' ? FOREVER : new Date(Date.now() + MUTE_FOR[mute]);
  if (pinned) {
    const count = await ConversationMember.countDocuments({ tenantId: user.tenantId, userId: user.userId, pinnedAt: { $ne: null }, conversationId: { $ne: oid(id) } });
    if (count >= 10) throw httpError(422, 'You can pin up to 10 chats. Unpin one first.');
  }
  await ConversationMember.updateOne({ conversationId: id, userId: user.userId }, set);
  pushChanged([user.userId], id);
  return conversationView(user, id);
}

/** Clears the chat for the caller only: earlier messages disappear from their view. */
export async function clearConversation({ user, id }) {
  const { member, conversation } = await access(user, id);
  const upTo = member.leftSeq ?? conversation.seq;
  await ConversationMember.updateOne({ _id: member._id }, { clearedSeq: upTo, lastReadSeq: Math.max(member.lastReadSeq || 0, upTo) });
  pushChanged([user.userId], id);
  return conversationView(user, id);
}

/** Removes a group the caller has left from their list. */
export async function removeFromList({ user, id }) {
  const { member, conversation } = await access(user, id);
  if (conversation.type !== 'group' || isActive(member)) throw httpError(422, 'Leave the group first.');
  await ConversationMember.deleteOne({ _id: member._id });
  emitToUsers([user.userId], 'conversation:removed', { conversationId: sid(id) });
  return { removed: true };
}

/* ── Messages ─────────────────────────────────────────── */

/**
 * A page of messages: the newest, those `before` a seq (scrolling up), those `after` one
 * (catching up after a reconnect) or those `around` one (jumping to a search result or reply).
 */
export async function listMessages({ user, id, before, after, around, limit = PAGE_SIZE }) {
  const { member } = await access(user, id);
  const base = visibleFilter(member);
  const max = Math.min(Math.max(Number(limit) || PAGE_SIZE, 1), 100);
  const page = (extra, sort, n) => Message.find({ ...base, seq: { ...base.seq, ...extra } }).sort({ seq: sort }).limit(n + 1).lean();

  let list;
  let hasMoreBefore = false;
  let hasMoreAfter = false;
  if (around != null) {
    const half = Math.floor(max / 2);
    const [older, newer] = await Promise.all([page({ $lt: around }, -1, half), page({ $gte: around }, 1, max - half)]);
    hasMoreBefore = older.length > half;
    hasMoreAfter = newer.length > max - half;
    list = [...older.slice(0, half).reverse(), ...newer.slice(0, max - half)];
  } else if (after != null) {
    const newer = await page({ $gt: after }, 1, max);
    hasMoreAfter = newer.length > max;
    list = newer.slice(0, max);
    hasMoreBefore = true;
  } else {
    const older = await page(before != null ? { $lt: before } : {}, -1, max);
    hasMoreBefore = older.length > max;
    list = older.slice(0, max).reverse();
  }
  return { messages: await messageViews(list, member), hasMoreBefore, hasMoreAfter };
}

async function assertCanSend(user, member, conversation) {
  if (!isActive(member)) throw httpError(403, 'You can’t send messages here because you’re no longer in this group.');
  if (conversation.type !== 'direct') return;
  const other = await ConversationMember.findOne({ conversationId: conversation._id, userId: { $ne: user.userId } }).lean();
  const person = other && (await User.findById(other.userId).select('name isActive').lean());
  if (!person || person.isActive === false) throw httpError(403, 'This person is no longer active in the workspace.');
  const block = await blockBetween(user.tenantId, user.userId, other.userId);
  if (block === 'byMe') throw httpError(403, `You blocked ${person.name}. Unblock them to send messages.`);
  if (block === 'byThem') throw httpError(403, `You can’t message ${person.name}.`);
}

/** Stores a message with the next number, and updates the conversation's latest message. */
async function insertMessage(user, conversationId, fields) {
  const conversation = await Conversation.findOneAndUpdate({ _id: conversationId }, { $inc: { seq: 1 } }, { new: true }).lean();
  const message = await Message.create({ tenantId: user.tenantId, conversationId, seq: conversation.seq, senderId: user.userId, ...fields });
  // Only move "latest" forward: a slower write must not overwrite a newer message.
  await Conversation.updateOne(
    { _id: conversationId, $or: [{ 'lastMessage.seq': { $lt: message.seq } }, { 'lastMessage.seq': { $exists: false } }] },
    {
      lastMessage: { messageId: message._id, seq: message.seq, senderId: user.userId, senderName: user.name, kind: message.kind, preview: previewOf(message), unsent: false },
      lastMessageAt: message.createdAt,
    }
  );
  return message.toObject();
}

async function postSystem(user, conversationId, system) {
  const message = await insertMessage(user, conversationId, { kind: 'system', system: { actorName: user.name, ...system } });
  emitToUsers(await activeMemberIds(conversationId), 'message:new', { message: await sharedView(message) });
  return message;
}

async function afterSend(user, conversationId, message) {
  // The sender has read everything up to their own message.
  await ConversationMember.updateOne(
    { conversationId, userId: user.userId },
    { $max: { lastReadSeq: message.seq, lastDeliveredSeq: message.seq } }
  );
  const view = await sharedView(message);
  emitToUsers(await activeMemberIds(conversationId), 'message:new', { message: view });
  return view;
}

/**
 * Sends a message. The same clientId from the same sender returns the message already stored,
 * so retrying after a lost connection never posts it twice.
 * @param takeUploads  turns upload ids into attachments (uploads service); required when uploadIds is set
 */
export async function sendMessage({ user, id, clientId, text, replyToId, uploadIds = [], takeUploads }) {
  const { member, conversation } = await access(user, id);
  const existing = await Message.findOne({ conversationId: id, senderId: user.userId, clientId }).lean();
  if (existing) return { message: await sharedView(existing), duplicate: true };

  await assertCanSend(user, member, conversation);
  const body = cleanText(text);
  if (body.length > MAX_TEXT) throw httpError(422, `Messages can be up to ${MAX_TEXT} characters.`);
  if (!body && !uploadIds.length) throw httpError(422, 'Type a message or attach a file.');

  let replyTo;
  if (replyToId) {
    const target = await Message.findOne({ _id: replyToId, conversationId: id }).lean();
    if (!target || !canSee(member, target) || target.kind !== 'text') throw httpError(422, 'The message you replied to isn’t available.');
    if (target.unsentAt) throw httpError(422, 'The message you replied to was unsent.');
    replyTo = target._id;
  }

  const taken = uploadIds.length ? await takeUploads({ user, conversationId: id, uploadIds }) : null;
  let message;
  try {
    message = await insertMessage(user, id, { clientId, text: body, replyToId: replyTo, attachments: taken?.attachments ?? [] });
  } catch (err) {
    if (err?.code === 11000) {
      const stored = await Message.findOne({ conversationId: id, senderId: user.userId, clientId }).lean();
      if (stored) return { message: await sharedView(stored), duplicate: true };
    }
    await taken?.restore();
    throw err;
  }
  await taken?.commit();
  return { message: await afterSend(user, id, message), duplicate: false };
}

/** Copies a message into other conversations the caller can write in. */
export async function forwardMessage({ user, messageId, conversationIds, clientId }) {
  const { message } = await visibleMessage(user, messageId);
  if (message.kind !== 'text' || message.unsentAt) throw httpError(422, 'That message can’t be forwarded.');
  const results = [];
  for (const [i, targetId] of [...new Set(conversationIds.map(sid))].entries()) {
    const { member, conversation } = await access(user, targetId);
    const cid = `${clientId}.${i}`;
    const existing = await Message.findOne({ conversationId: targetId, senderId: user.userId, clientId: cid }).lean();
    if (existing) {
      results.push(await sharedView(existing));
      continue;
    }
    await assertCanSend(user, member, conversation);
    const copy = await insertMessage(user, targetId, {
      clientId: cid,
      text: message.text,
      attachments: message.attachments,
      forwarded: true,
    });
    results.push(await afterSend(user, targetId, copy));
  }
  return { messages: results };
}

async function refreshLatest(conversationId, message) {
  const conversation = await Conversation.findById(conversationId).select('lastMessage').lean();
  if (!same(conversation?.lastMessage?.messageId, message._id)) return;
  await Conversation.updateOne(
    { _id: conversationId },
    { 'lastMessage.preview': previewOf(message), 'lastMessage.unsent': Boolean(message.unsentAt) }
  );
}

async function pushUpdate(message) {
  emitToUsers(await activeMemberIds(message.conversationId), 'message:updated', { message: await sharedView(message) });
}

export async function editMessage({ user, messageId, text }) {
  const { message, member } = await visibleMessage(user, messageId);
  if (!same(message.senderId, user.userId) || message.kind !== 'text') throw httpError(403, 'You can only edit your own messages.');
  if (message.unsentAt) throw httpError(422, 'That message was unsent.');
  if (!isActive(member)) throw httpError(403, 'You’re no longer in this group.');
  if (Date.now() - new Date(message.createdAt) > EDIT_WINDOW_MS) throw httpError(422, 'Messages can be edited for 15 minutes after sending.');
  const body = cleanText(text);
  if (body.length > MAX_TEXT) throw httpError(422, `Messages can be up to ${MAX_TEXT} characters.`);
  if (!body && !message.attachments?.length) throw httpError(422, 'A message can’t be empty. Unsend it instead.');
  if (body === message.text) return sharedView(message);
  const updated = await Message.findOneAndUpdate({ _id: message._id }, { text: body, editedAt: new Date() }, { new: true }).lean();
  await refreshLatest(message.conversationId, updated);
  await pushUpdate(updated);
  return sharedView(updated);
}

/**
 * Removes a message for everyone, leaving "This message was unsent". Files go too, unless the
 * same file was forwarded elsewhere.
 * @param removeFiles  deletes stored file bytes (uploads service)
 */
export async function unsendMessage({ user, messageId, removeFiles, moderated = false }) {
  const { message } = moderated ? { message: await Message.findById(messageId).lean() } : await visibleMessage(user, messageId);
  if (!message) throw httpError(404, 'Message not found');
  if (!moderated) {
    if (!same(message.senderId, user.userId) || message.kind !== 'text') throw httpError(403, 'You can only unsend your own messages.');
    if (Date.now() - new Date(message.createdAt) > UNSEND_WINDOW_MS) throw httpError(422, 'Messages can be unsent for 24 hours after sending. You can still delete it for yourself.');
  }
  if (message.unsentAt) return sharedView(message);
  const updated = await Message.findOneAndUpdate(
    { _id: message._id },
    { unsentAt: new Date(), text: '', attachments: [], reactions: [], ...(moderated && { moderated: true }) },
    { new: true }
  ).lean();
  const fileIds = (message.attachments || []).map((a) => a.fileId);
  if (fileIds.length && removeFiles) {
    const stillUsed = await Message.find({ 'attachments.fileId': { $in: fileIds } }).select('attachments.fileId').lean();
    const used = new Set(stillUsed.flatMap((m) => m.attachments.map((a) => sid(a.fileId))));
    await quietly('unsend files', () => removeFiles(fileIds.filter((f) => !used.has(sid(f)))));
  }
  await refreshLatest(message.conversationId, updated);
  await pushUpdate(updated);
  return sharedView(updated);
}

/** Hides a message for the caller only. */
export async function hideMessage({ user, messageId }) {
  const { message } = await visibleMessage(user, messageId);
  await Message.updateOne({ _id: message._id }, { $addToSet: { hiddenFor: oid(user.userId) } });
  emitToUsers([user.userId], 'message:hidden', { conversationId: sid(message.conversationId), messageId: sid(message._id) });
  return { hidden: true };
}

export async function react({ user, messageId, emoji, on }) {
  if (!isEmoji(emoji)) throw httpError(422, 'Pick an emoji to react with.');
  const { message, member } = await visibleMessage(user, messageId);
  if (message.kind !== 'text' || message.unsentAt) throw httpError(422, 'You can’t react to this message.');
  if (!isActive(member)) throw httpError(403, 'You’re no longer in this group.');
  const me = oid(user.userId);
  let updated;
  if (on) {
    const distinct = new Set((message.reactions || []).map((r) => r.emoji));
    if (!distinct.has(emoji) && distinct.size >= MAX_REACTIONS) throw httpError(422, 'This message has as many different reactions as it can hold.');
    updated = await Message.findOneAndUpdate(
      { _id: message._id, reactions: { $not: { $elemMatch: { emoji, userId: me } } } },
      { $push: { reactions: { emoji, userId: me } } },
      { new: true }
    ).lean();
  } else {
    updated = await Message.findOneAndUpdate({ _id: message._id }, { $pull: { reactions: { emoji, userId: me } } }, { new: true }).lean();
  }
  if (!updated) return sharedView(message); // already there
  await pushUpdate(updated);
  return sharedView(updated);
}

/* ── Receipts ─────────────────────────────────────────── */

function pushReceipt(conversationId, userIds, member) {
  emitToUsers(userIds, 'receipt', {
    conversationId: sid(conversationId),
    userId: sid(member.userId),
    lastDeliveredSeq: member.lastDeliveredSeq || 0,
    lastReadSeq: member.lastReadSeq || 0,
  });
}

/** The person has seen the conversation up to `seq`. */
export async function markRead({ user, id, seq }) {
  const { member, conversation } = await access(user, id);
  const upTo = Math.min(Number(seq) || 0, member.leftSeq ?? conversation.seq);
  if (upTo <= (member.lastReadSeq || 0)) return conversationView(user, id);
  const updated = await ConversationMember.findOneAndUpdate(
    { _id: member._id },
    { $max: { lastReadSeq: upTo, lastDeliveredSeq: upTo } },
    { new: true }
  ).lean();
  if (isActive(member)) pushReceipt(id, await activeMemberIds(id), updated);
  return conversationView(user, id);
}

/** The person's app received messages up to `seq` (sent from the socket as messages arrive). */
export async function markDelivered({ user, id, seq }) {
  const member = await ConversationMember.findOne({ tenantId: user.tenantId, conversationId: id, userId: user.userId, leftSeq: null }).lean();
  if (!member || (member.lastDeliveredSeq || 0) >= seq) return;
  const conversation = await Conversation.findById(id).select('seq').lean();
  const updated = await ConversationMember.findOneAndUpdate(
    { _id: member._id },
    { $max: { lastDeliveredSeq: Math.min(seq, conversation.seq) } },
    { new: true }
  ).lean();
  pushReceipt(id, await activeMemberIds(id), updated);
}

async function markAllDelivered(user, members, conversations) {
  const seqOf = new Map(conversations.map((c) => [sid(c._id), c.seq]));
  const behind = members.filter((m) => isActive(m) && seqOf.has(sid(m.conversationId)) && (m.lastDeliveredSeq || 0) < seqOf.get(sid(m.conversationId)));
  if (!behind.length) return;
  await ConversationMember.bulkWrite(behind.map((m) => ({ updateOne: { filter: { _id: m._id }, update: { $max: { lastDeliveredSeq: seqOf.get(sid(m.conversationId)) } } } })));
  for (const m of behind) {
    const ids = await activeMemberIds(m.conversationId);
    pushReceipt(m.conversationId, ids, { ...m, lastDeliveredSeq: seqOf.get(sid(m.conversationId)) });
  }
}

/** Unread totals for the badge: muted chats and archived chats don't count. */
export async function unreadSummary({ user }) {
  const list = await listConversations({ user });
  const counted = list.filter((c) => !c.muted && !c.archived && c.unread);
  return { total: counted.reduce((n, c) => n + c.unread, 0), conversations: counted.length };
}

/** Whether the caller may send typing signals in a conversation (socket). */
export async function canType(user, conversationId) {
  if (!mongoose.isValidObjectId(conversationId)) return null;
  const member = await ConversationMember.findOne({ tenantId: user.tenantId, conversationId, userId: user.userId, leftSeq: null }).lean();
  if (!member) return null;
  return activeMemberIds(conversationId);
}

/* ── People and search ────────────────────────────────── */

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Workspace members the caller can start a chat with (names only, as elsewhere in the app). */
export async function listPeople({ user, q, limit = 50 }) {
  const filter = { tenantId: user.tenantId, isActive: { $ne: false }, _id: { $ne: user.userId } };
  if (q) filter.name = { $regex: escapeRe(q.trim()), $options: 'i' };
  const people = await User.find(filter).select('name').sort({ name: 1 }).limit(Math.min(Number(limit) || 50, 200)).lean();
  const blocked = await UserBlock.find({ tenantId: user.tenantId, blockerId: user.userId }).select('blockedId').lean();
  const byMe = new Set(blocked.map((b) => sid(b.blockedId)));
  const presence = await presenceFor(user, people.map((p) => p._id));
  return people.map((p) => ({ id: sid(p._id), name: p.name, blockedByMe: byMe.has(sid(p._id)), ...presence.get(sid(p._id)) }));
}

/** People, chats and messages matching a search, limited to what the caller can see. */
export async function search({ user, q, conversationId }) {
  const text = String(q || '').trim();
  if (text.length < 2) return { people: [], conversations: [], messages: [] };
  const re = { $regex: escapeRe(text), $options: 'i' };
  let members = await ConversationMember.find({ tenantId: user.tenantId, userId: user.userId }).lean();
  if (conversationId) members = members.filter((m) => same(m.conversationId, conversationId));

  const [people, chats, found] = await Promise.all([
    conversationId ? [] : listPeople({ user, q: text, limit: 8 }),
    conversationId ? [] : listConversations({ user }),
    members.length
      ? Message.find({
          $or: members.map((m) => ({ conversationId: m.conversationId, seq: seqRange(m) })),
          hiddenFor: { $ne: oid(user.userId) },
          kind: 'text',
          unsentAt: null,
          $and: [{ $or: [{ text: re }, { 'attachments.name': re }] }],
        })
          .sort({ createdAt: -1 })
          .limit(40)
          .maxTimeMS(5000)
          .lean()
      : [],
  ]);
  const lower = text.toLowerCase();
  const convs = chats.filter((c) => c.name?.toLowerCase().includes(lower)).slice(0, 10);
  const names = await namesOf(found.map((m) => m.senderId));
  const convNames = new Map(chats.map((c) => [c.id, c.name]));
  if (conversationId && !convNames.size) {
    const view = await conversationView(user, conversationId).catch(() => null);
    if (view) convNames.set(view.id, view.name);
  }
  return {
    people,
    conversations: convs,
    messages: found.map((m) => ({
      ...toView(m, names),
      conversationName: convNames.get(sid(m.conversationId)) || '',
    })),
  };
}
