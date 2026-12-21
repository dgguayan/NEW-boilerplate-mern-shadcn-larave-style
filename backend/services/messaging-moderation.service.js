/*
 * Messaging preferences, blocking and reporting.
 *
 * Reports are how administrators see messages: a copy of the reported message and the few
 * before it (as the reporter saw them), never the conversation itself.
 */
import mongoose from 'mongoose';
import Conversation from '../models/Conversation.model.js';
import ConversationMember from '../models/ConversationMember.model.js';
import Message from '../models/Message.model.js';
import MessageReport from '../models/MessageReport.model.js';
import MessagingPrefs from '../models/MessagingPrefs.model.js';
import UserBlock from '../models/UserBlock.model.js';
import User from '../models/User.model.js';
import { emitToUsers } from './messaging-hub.js';
import { httpError, pushChanged, unsendMessage } from './messaging.service.js';
import { removeMessageFiles } from './messaging-uploads.service.js';
import { notify, quietly } from './notification.service.js';
import { rank } from '../config/permissions.js';

const sid = (v) => String(v?._id ?? v);
const same = (a, b) => sid(a) === sid(b);
const CONTEXT = 5; // messages before the reported one, kept with the report

/* ── Preferences ──────────────────────────────────────── */

const PREF_FIELDS = ['sounds', 'inApp', 'browser', 'previews', 'showOnline'];
const prefsView = (p) => Object.fromEntries(PREF_FIELDS.map((f) => [f, p?.[f] ?? MessagingPrefs.schema.path(f).defaultValue]));

export async function getPrefs({ user }) {
  return prefsView(await MessagingPrefs.findOne({ tenantId: user.tenantId, userId: user.userId }).lean());
}

export async function updatePrefs({ user, changes }) {
  const set = Object.fromEntries(Object.entries(changes).filter(([k]) => PREF_FIELDS.includes(k)));
  const p = await MessagingPrefs.findOneAndUpdate({ tenantId: user.tenantId, userId: user.userId }, { $set: set }, { upsert: true, new: true }).lean();
  return prefsView(p);
}

/** Marks when someone was last online (their last tab closed). */
export async function touchLastSeen(tenantId, userId, when = new Date()) {
  await MessagingPrefs.updateOne({ tenantId, userId }, { $set: { lastSeenAt: when } }, { upsert: true });
}

/** Whether others may see this person's online status. */
export async function showsOnline(tenantId, userId) {
  const p = await MessagingPrefs.findOne({ tenantId, userId }).select('showOnline').lean();
  return p?.showOnline !== false;
}

/* ── Blocking ─────────────────────────────────────────── */

export async function listBlocked({ user }) {
  const rows = await UserBlock.find({ tenantId: user.tenantId, blockerId: user.userId }).sort({ createdAt: -1 }).lean();
  const users = await User.find({ _id: { $in: rows.map((r) => r.blockedId) } }).select('name').lean();
  const names = new Map(users.map((u) => [sid(u._id), u.name]));
  return rows.map((r) => ({ id: sid(r.blockedId), name: names.get(sid(r.blockedId)) || 'Former member', blockedAt: r.createdAt }));
}

async function directWith(user, otherId) {
  const key = [sid(user.userId), sid(otherId)].sort().join(':');
  return Conversation.findOne({ tenantId: user.tenantId, directKey: key }).select('_id').lean();
}

export async function block({ user, userId }) {
  if (same(userId, user.userId)) throw httpError(422, 'You can’t block yourself.');
  if (!mongoose.isValidObjectId(userId)) throw httpError(404, 'Person not found');
  const person = await User.findOne({ _id: userId, tenantId: user.tenantId }).select('name').lean();
  if (!person) throw httpError(404, 'Person not found');
  await UserBlock.updateOne(
    { tenantId: user.tenantId, blockerId: user.userId, blockedId: userId },
    { $setOnInsert: { tenantId: user.tenantId, blockerId: user.userId, blockedId: userId } },
    { upsert: true }
  );
  const direct = await directWith(user, userId);
  if (direct) pushChanged([user.userId, userId], direct._id);
  // Each stops seeing the other's presence straight away.
  emitToUsers([user.userId], 'presence', { userId: sid(userId), online: false, lastSeenAt: null });
  emitToUsers([userId], 'presence', { userId: sid(user.userId), online: false, lastSeenAt: null });
  return listBlocked({ user });
}

export async function unblock({ user, userId }) {
  if (!mongoose.isValidObjectId(userId)) throw httpError(404, 'Person not found');
  await UserBlock.deleteOne({ tenantId: user.tenantId, blockerId: user.userId, blockedId: userId });
  const direct = await directWith(user, userId);
  if (direct) pushChanged([user.userId, userId], direct._id);
  return listBlocked({ user });
}

/* ── Reporting ────────────────────────────────────────── */

const snapshot = (m, names) => ({
  messageId: m._id,
  senderId: m.senderId,
  senderName: names.get(sid(m.senderId)) || 'Former member',
  text: m.unsentAt ? '' : m.text,
  attachments: m.unsentAt ? [] : (m.attachments || []).map((a) => ({ name: a.name, kind: a.kind })),
  createdAt: m.createdAt,
});

export async function reportMessage({ user, messageId, reason, note }) {
  if (!mongoose.isValidObjectId(messageId)) throw httpError(404, 'Message not found');
  const message = await Message.findOne({ _id: messageId, tenantId: user.tenantId }).lean();
  const member = message && (await ConversationMember.findOne({ conversationId: message.conversationId, userId: user.userId }).lean());
  const floor = member ? Math.max(member.joinedSeq || 0, member.clearedSeq || 0) : 0;
  const visible = member && message.seq > floor && (member.leftSeq == null || message.seq <= member.leftSeq);
  if (!visible) throw httpError(404, 'Message not found');
  if (same(message.senderId, user.userId)) throw httpError(422, 'You can’t report your own message.');
  if (message.kind !== 'text' || message.unsentAt) throw httpError(422, 'This message can’t be reported.');

  const before = await Message.find({
    conversationId: message.conversationId,
    seq: { $lt: message.seq, $gt: floor },
    kind: 'text',
    hiddenFor: { $ne: user.userId },
  })
    .sort({ seq: -1 })
    .limit(CONTEXT)
    .lean();
  const users = await User.find({ _id: { $in: [message.senderId, ...before.map((m) => m.senderId)] } }).select('name').lean();
  const names = new Map(users.map((u) => [sid(u._id), u.name]));

  let report;
  try {
    report = await MessageReport.create({
      tenantId: user.tenantId,
      reporterId: user.userId,
      conversationId: message.conversationId,
      messageId: message._id,
      reportedUserId: message.senderId,
      reason,
      note: note?.trim() || undefined,
      message: snapshot(message, names),
      context: before.reverse().map((m) => snapshot(m, names)),
    });
  } catch (err) {
    if (err?.code === 11000) throw httpError(409, 'You already reported this message. An administrator will review it.');
    throw err;
  }
  const admins = await User.find({ tenantId: user.tenantId, isActive: { $ne: false }, role: { $in: ['admin', 'superadmin'] }, _id: { $ne: user.userId } }).select('_id').lean();
  await quietly('message report', () =>
    notify(user.tenantId, admins.map((a) => ({
      userId: a._id,
      type: 'message_report',
      title: 'A message was reported',
      body: `Reason: ${reason}. Review it in Message reports.`,
      link: `/message-reports?report=${report._id}`,
    })))
  );
  return { id: sid(report._id) };
}

const reportView = (r, names) => ({
  id: sid(r._id),
  reason: r.reason,
  note: r.note || '',
  status: r.status,
  reporter: { id: sid(r.reporterId), name: names.get(sid(r.reporterId)) || 'Former member' },
  reported: { id: sid(r.reportedUserId), name: names.get(sid(r.reportedUserId)) || 'Former member' },
  message: { ...r.message, messageId: sid(r.message?.messageId), senderId: sid(r.message?.senderId) },
  context: (r.context || []).map((c) => ({ ...c, messageId: sid(c.messageId), senderId: sid(c.senderId) })),
  resolvedBy: r.resolvedBy ? { id: sid(r.resolvedBy), name: names.get(sid(r.resolvedBy)) || 'Former member' } : null,
  resolvedAt: r.resolvedAt ?? null,
  createdAt: r.createdAt,
});

/** Reports for administrators, newest first. */
export async function listReports({ user, status, reason, from, to }) {
  const filter = { tenantId: user.tenantId, ...(status && status !== 'all' && { status }) };
  // A link from Reports names a reason and days. Anything else in the query string is left out.
  if (typeof reason === 'string' && reason) filter.reason = reason;
  const at = (value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value) : null);
  if (at(from) || at(to)) filter.createdAt = { ...(at(from) && { $gte: at(from) }), ...(at(to) && { $lte: at(to) }) };
  const rows = await MessageReport.find(filter).sort({ createdAt: -1 }).limit(200).lean();
  const ids = rows.flatMap((r) => [r.reporterId, r.reportedUserId, r.resolvedBy].filter(Boolean));
  const users = await User.find({ _id: { $in: ids } }).select('name').lean();
  const names = new Map(users.map((u) => [sid(u._id), u.name]));
  const open = await MessageReport.countDocuments({ tenantId: user.tenantId, status: 'open' });
  return { reports: rows.map((r) => reportView(r, names)), open };
}

/** Dismisses a report, or removes the message for everyone ("removed by an administrator"). */
export async function resolveReport({ user, id, action }) {
  if (rank(user.role) < rank('admin')) throw httpError(403, 'Only administrators can review reports.');
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Report not found');
  const report = await MessageReport.findOne({ _id: id, tenantId: user.tenantId }).lean();
  if (!report) throw httpError(404, 'Report not found');
  if (action === 'remove') {
    await unsendMessage({ user, messageId: report.messageId, removeFiles: removeMessageFiles, moderated: true }).catch((err) => {
      if (err.status !== 404) throw err; // already gone
    });
  }
  const status = action === 'remove' ? 'removed' : 'dismissed';
  // Every open report of the same message is settled together.
  await MessageReport.updateMany(
    { tenantId: user.tenantId, messageId: report.messageId, status: 'open' },
    { status, resolvedBy: user.userId, resolvedAt: new Date() }
  );
  return listReports({ user, status: 'all' });
}
