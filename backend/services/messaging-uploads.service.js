/*
 * Files in messages: uploading before sending, attaching on send, signed links for viewing,
 * streaming (with byte ranges, for video and audio seeking), group photos, and removing
 * uploads that were never sent.
 */
import mongoose from 'mongoose';
import Conversation from '../models/Conversation.model.js';
import ConversationMember from '../models/ConversationMember.model.js';
import Message from '../models/Message.model.js';
import MessageUpload from '../models/MessageUpload.model.js';
import { fileInfo, openDownload, removeFiles, storeUpload } from './doc-storage.js';
import {
  BUCKET, IMAGE_EXTS, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_PHOTO_BYTES, MESSAGE_TYPES,
  messageTypeOf, signFileLink, verifyFileLink,
} from './messaging-files.js';
import { access, httpError, setGroupPhoto } from './messaging.service.js';
import { quietly } from './notification.service.js';
import logger from '../utils/logger.js';

const sid = (v) => String(v?._id ?? v);
const same = (a, b) => sid(a) === sid(b);
export const UNSENT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

export const removeMessageFiles = (fileIds) => removeFiles(fileIds, BUCKET);

// Voice notes are recorded in the browser: Chrome and Firefox make WebM or Ogg, Safari makes MP4.
const VOICE_EXTS = ['webm', 'weba', 'ogg', 'oga', 'opus', 'm4a', 'mp4', 'mp3', 'wav'];
const VOICE_MIME = { webm: 'audio/webm', weba: 'audio/webm', mp4: 'audio/mp4', m4a: 'audio/mp4' };

const num = (v, max) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 && n <= max ? n : undefined;
};

const uploadView = (u) => ({
  id: sid(u._id),
  fileId: sid(u.fileId),
  kind: u.kind,
  name: u.name,
  size: u.size,
  mimeType: u.mimeType,
  width: u.width ?? null,
  height: u.height ?? null,
  durationMs: u.durationMs ?? null,
});

/**
 * Stores a file for a message the caller is about to send in a conversation.
 * @param meta  { fileName, voice?, width?, height?, durationMs? } from the query string
 */
export async function upload({ user, conversationId, stream, meta }) {
  const { member } = await access(user, conversationId);
  if (member.leftSeq != null) throw httpError(403, 'You’re no longer in this group.');
  const voice = meta.voice === '1' || meta.voice === 'true';
  const type = voice ? messageTypeOf(meta.fileName, VOICE_EXTS) : messageTypeOf(meta.fileName);
  const name = String(meta.fileName).replace(/[\\/\u0000-\u001f]/g, '_').slice(-200);
  const stored = await storeUpload(stream, {
    fileName: name,
    ext: type.ext,
    maxBytes: MAX_ATTACHMENT_BYTES,
    bucketName: BUCKET,
    types: MESSAGE_TYPES,
    metadata: { tenantId: String(user.tenantId), conversationId: String(conversationId) },
  });
  const kind = voice ? 'voice' : type.kind;
  try {
    const doc = await MessageUpload.create({
      tenantId: user.tenantId,
      uploaderId: user.userId,
      conversationId,
      fileId: stored.fileId,
      kind,
      name,
      size: stored.size,
      mimeType: voice ? VOICE_MIME[type.ext] || type.mimeType : type.mimeType,
      width: kind === 'image' || kind === 'video' ? num(meta.width, 20000) : undefined,
      height: kind === 'image' || kind === 'video' ? num(meta.height, 20000) : undefined,
      durationMs: ['video', 'audio', 'voice'].includes(kind) ? num(meta.durationMs, 24 * 3600e3) : undefined,
    });
    return uploadView(doc);
  } catch (err) {
    await removeMessageFiles([stored.fileId]).catch(() => {});
    throw err;
  }
}

/** Cancels an upload the caller hasn't sent yet. */
export async function cancelUpload({ user, uploadId }) {
  if (!mongoose.isValidObjectId(uploadId)) throw httpError(404, 'Upload not found');
  const doc = await MessageUpload.findOneAndDelete({ _id: uploadId, tenantId: user.tenantId, uploaderId: user.userId }).lean();
  if (!doc) throw httpError(404, 'Upload not found');
  await removeMessageFiles([doc.fileId]).catch(() => {});
  return { removed: true };
}

/**
 * Turns the caller's uploads into message attachments. They are claimed first (so two sends
 * can't use the same upload); `restore` gives them back if the message couldn't be stored, and
 * `commit` removes the claims once it was.
 */
export async function takeUploads({ user, conversationId, uploadIds }) {
  const ids = [...new Set(uploadIds.map(sid))];
  if (ids.length > MAX_ATTACHMENTS) throw httpError(422, `You can send up to ${MAX_ATTACHMENTS} files in one message.`);
  if (!ids.every((id) => mongoose.isValidObjectId(id))) throw httpError(422, 'Some attachments are no longer available. Remove them and attach the files again.');
  const claim = String(new mongoose.Types.ObjectId());
  const res = await MessageUpload.updateMany(
    { _id: { $in: ids }, tenantId: user.tenantId, uploaderId: user.userId, conversationId, claim: null },
    { $set: { claim } }
  );
  const docs = await MessageUpload.find({ claim }).lean();
  const restore = () => MessageUpload.updateMany({ claim }, { $unset: { claim: 1 } });
  if (res.modifiedCount !== ids.length || docs.length !== ids.length) {
    await restore();
    throw httpError(422, 'Some attachments are no longer available. Remove them and attach the files again.');
  }
  const order = new Map(ids.map((id, i) => [id, i]));
  docs.sort((a, b) => order.get(sid(a._id)) - order.get(sid(b._id)));
  return {
    attachments: docs.map((d) => ({ fileId: d.fileId, kind: d.kind, name: d.name, size: d.size, mimeType: d.mimeType, width: d.width, height: d.height, durationMs: d.durationMs })),
    restore,
    commit: () => MessageUpload.deleteMany({ _id: { $in: docs.map((d) => d._id) } }),
  };
}

/* ── Reaching a file ──────────────────────────────────── */

/** Whether the person can see a file: in a message they can see, their own pending upload, or a group photo. */
export async function canReachFile(tenantId, userId, fileId) {
  if (!mongoose.isValidObjectId(fileId)) return false;
  const fid = new mongoose.Types.ObjectId(String(fileId));
  const [messages, upload, group] = await Promise.all([
    Message.find({ tenantId, 'attachments.fileId': fid, unsentAt: null }).select('conversationId seq hiddenFor').limit(50).lean(),
    MessageUpload.exists({ tenantId, fileId: fid, uploaderId: userId }),
    Conversation.findOne({ tenantId, photoFileId: fid }).select('_id').lean(),
  ]);
  if (upload) return true;
  if (group && (await ConversationMember.exists({ conversationId: group._id, userId }))) return true;
  if (!messages.length) return false;
  const members = await ConversationMember.find({ userId, conversationId: { $in: messages.map((m) => m.conversationId) } }).lean();
  const byConv = new Map(members.map((m) => [sid(m.conversationId), m]));
  return messages.some((msg) => {
    const m = byConv.get(sid(msg.conversationId));
    if (!m) return false;
    const floor = Math.max(m.joinedSeq || 0, m.clearedSeq || 0);
    return msg.seq > floor && (m.leftSeq == null || msg.seq <= m.leftSeq) && !(msg.hiddenFor || []).some((u) => same(u, userId));
  });
}

/** Signed links for files the caller can see (others are left out). */
export async function fileLinks({ user, fileIds }) {
  const out = {};
  await Promise.all(
    [...new Set(fileIds.map(String))].map(async (fileId) => {
      if (!(await canReachFile(user.tenantId, user.userId, fileId))) return;
      const { token, expiresAt } = signFileLink({ tenantId: String(user.tenantId), userId: String(user.userId), fileId });
      out[fileId] = { url: `/messaging/files/${user.tenantId}/${fileId}?t=${encodeURIComponent(token)}`, expiresAt };
    })
  );
  return out;
}

/**
 * Opens a file for a signed link. Access is checked again here, so a link stops working as soon
 * as the person leaves the group, or the message is unsent or hidden for them.
 * @returns {{ info, stream, range }} or throws 404 / 416
 */
export async function openFile({ tenantId, fileId, token, rangeHeader }) {
  const notFound = () => httpError(404, 'This file is no longer available.');
  if (!mongoose.isValidObjectId(tenantId) || !mongoose.isValidObjectId(fileId)) throw notFound();
  const signed = verifyFileLink({ tenantId, fileId, token });
  if (!signed) throw httpError(403, 'This link has expired. Open the conversation again to view the file.');
  if (!(await canReachFile(tenantId, signed.userId, fileId))) throw notFound();
  const info = await fileInfo(fileId, BUCKET);
  if (!info || String(info.metadata?.tenantId) !== String(tenantId)) throw notFound();

  let range = null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : info.length - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : info.length - 1;
    start = Math.max(0, start);
    end = Math.min(end, info.length - 1);
    if (start > end || start >= info.length) throw Object.assign(httpError(416, 'Range not satisfiable'), { size: info.length });
    range = { start, end };
  }
  const stream = openDownload(fileId, { bucketName: BUCKET, range: range ? { start: range.start, end: range.end + 1 } : undefined });
  const type = MESSAGE_TYPES[info.metadata?.ext] || {};
  const upload = await MessageUpload.findOne({ fileId }).select('mimeType').lean();
  const stored = await Message.findOne({ 'attachments.fileId': info._id }, { 'attachments.$': 1 }).lean();
  const mimeType = stored?.attachments?.[0]?.mimeType || upload?.mimeType || type.mimeType || 'application/octet-stream';
  return { info, stream, range, mimeType };
}

/* ── Group photo ──────────────────────────────────────── */

export async function uploadGroupPhoto({ user, conversationId, stream, meta }) {
  const { conversation, member } = await access(user, conversationId);
  if (conversation.type !== 'group') throw httpError(422, 'Only group chats have a photo.');
  if (member.role !== 'admin' || member.leftSeq != null) throw httpError(403, 'Only group admins can do that.');
  const type = messageTypeOf(meta.fileName, IMAGE_EXTS);
  const stored = await storeUpload(stream, {
    fileName: `group-photo.${type.ext}`,
    ext: type.ext,
    maxBytes: MAX_PHOTO_BYTES,
    bucketName: BUCKET,
    types: MESSAGE_TYPES,
    metadata: { tenantId: String(user.tenantId), conversationId: String(conversationId), groupPhoto: true },
  });
  try {
    return await setGroupPhoto({ user, id: conversationId, fileId: stored.fileId, removeOld: (old) => removeMessageFiles([old]).catch(() => {}) });
  } catch (err) {
    await removeMessageFiles([stored.fileId]).catch(() => {});
    throw err;
  }
}

export const removeGroupPhoto = ({ user, conversationId }) =>
  setGroupPhoto({ user, id: conversationId, fileId: null, removeOld: (old) => removeMessageFiles([old]).catch(() => {}) });

/* ── Cleanup ──────────────────────────────────────────── */

/** Deletes uploads that were never sent. */
export async function removeStaleUploads({ now = Date.now() } = {}) {
  const stale = await MessageUpload.find({ createdAt: { $lt: new Date(now - UNSENT_UPLOAD_TTL_MS) } }).lean();
  if (!stale.length) return 0;
  await removeMessageFiles(stale.map((u) => u.fileId));
  await MessageUpload.deleteMany({ _id: { $in: stale.map((u) => u._id) } });
  return stale.length;
}

export function startUploadCleanupJob({ everyMinutes = 60 } = {}) {
  const run = () =>
    quietly('message upload cleanup', async () => {
      const n = await removeStaleUploads();
      if (n) logger.info(`Removed ${n} message uploads that were never sent`);
    });
  run();
  const timer = setInterval(run, everyMinutes * 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
