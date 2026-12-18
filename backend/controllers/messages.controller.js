import * as messaging from '../services/messaging.service.js';
import * as uploads from '../services/messaging-uploads.service.js';
import * as moderation from '../services/messaging-moderation.service.js';
import { emitToTenant } from '../services/messaging-hub.js';
import { listQuery, searchQuery } from '../validators/messages.validators.js';
import * as apiResponse from '../utils/apiResponse.js';

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    next(err);
  }
};

const query = (schema, req, res) => {
  const { value, error } = schema.validate(req.query, { stripUnknown: true });
  if (error) {
    apiResponse.error(res, error.details[0].message.replace(/"/g, "'"), 422);
    return null;
  }
  return value;
};

const ok = (res, data) => apiResponse.success(res, data);

/* Conversations */
export const list = handle(async (req, res) => ok(res, { conversations: await messaging.listConversations({ user: req.user }) }));
export const unread = handle(async (req, res) => ok(res, await messaging.unreadSummary({ user: req.user })));
export const get = handle(async (req, res) => ok(res, await messaging.getConversation({ user: req.user, id: req.params.id })));
export const create = handle(async (req, res) => {
  const { type, userId, name, memberIds } = req.body;
  const view = type === 'direct' ? await messaging.openDirect({ user: req.user, userId }) : await messaging.createGroup({ user: req.user, name, memberIds });
  return apiResponse.created(res, view);
});
export const rename = handle(async (req, res) => ok(res, await messaging.renameGroup({ user: req.user, id: req.params.id, name: req.body.name })));
export const settings = handle(async (req, res) => ok(res, await messaging.updateSettings({ user: req.user, id: req.params.id, ...req.body })));
export const clear = handle(async (req, res) => ok(res, await messaging.clearConversation({ user: req.user, id: req.params.id })));
export const removeFromList = handle(async (req, res) => ok(res, await messaging.removeFromList({ user: req.user, id: req.params.id })));
export const leave = handle(async (req, res) => ok(res, await messaging.leaveGroup({ user: req.user, id: req.params.id })));
export const addMembers = handle(async (req, res) => ok(res, await messaging.addMembers({ user: req.user, id: req.params.id, userIds: req.body.userIds })));
export const removeMember = handle(async (req, res) => ok(res, await messaging.removeMember({ user: req.user, id: req.params.id, userId: req.params.userId })));
export const setRole = handle(async (req, res) => ok(res, await messaging.setMemberRole({ user: req.user, id: req.params.id, userId: req.params.userId, role: req.body.role })));
export const read = handle(async (req, res) => ok(res, await messaging.markRead({ user: req.user, id: req.params.id, seq: req.body.seq })));

/* Messages */
export const messages = handle(async (req, res) => {
  const q = query(listQuery, req, res);
  if (q) ok(res, await messaging.listMessages({ user: req.user, id: req.params.id, ...q }));
});
export const send = handle(async (req, res) => {
  const result = await messaging.sendMessage({ user: req.user, id: req.params.id, ...req.body, takeUploads: uploads.takeUploads });
  return result.duplicate ? ok(res, result) : apiResponse.created(res, result);
});
export const edit = handle(async (req, res) => ok(res, { message: await messaging.editMessage({ user: req.user, messageId: req.params.messageId, text: req.body.text }) }));
export const unsend = handle(async (req, res) => ok(res, { message: await messaging.unsendMessage({ user: req.user, messageId: req.params.messageId, removeFiles: uploads.removeMessageFiles }) }));
export const hide = handle(async (req, res) => ok(res, await messaging.hideMessage({ user: req.user, messageId: req.params.messageId })));
export const addReaction = handle(async (req, res) => ok(res, { message: await messaging.react({ user: req.user, messageId: req.params.messageId, emoji: req.body.emoji, on: true }) }));
export const removeReaction = handle(async (req, res) => ok(res, { message: await messaging.react({ user: req.user, messageId: req.params.messageId, emoji: String(req.query.emoji || ''), on: false }) }));
export const forward = handle(async (req, res) => ok(res, await messaging.forwardMessage({ user: req.user, messageId: req.params.messageId, ...req.body })));
export const report = handle(async (req, res) => apiResponse.created(res, await moderation.reportMessage({ user: req.user, messageId: req.params.messageId, ...req.body })));

/* People and search */
export const people = handle(async (req, res) => {
  const q = query(searchQuery, req, res);
  if (q) ok(res, { people: await messaging.listPeople({ user: req.user, q: q.q }) });
});
export const search = handle(async (req, res) => {
  const q = query(searchQuery, req, res);
  if (q) ok(res, await messaging.search({ user: req.user, ...q }));
});

/* Files */
const fileMeta = (req) => ({
  fileName: String(req.query.fileName || req.get('X-File-Name') || ''),
  voice: req.query.voice,
  width: req.query.width,
  height: req.query.height,
  durationMs: req.query.durationMs,
});
export const upload = handle(async (req, res) => {
  if (!req.is('application/octet-stream')) return apiResponse.error(res, 'Send the file as application/octet-stream.', 415);
  if (!fileMeta(req).fileName) return apiResponse.error(res, 'fileName is required.', 422);
  return apiResponse.created(res, await uploads.upload({ user: req.user, conversationId: req.params.id, stream: req, meta: fileMeta(req) }));
});
export const cancelUpload = handle(async (req, res) => ok(res, await uploads.cancelUpload({ user: req.user, uploadId: req.params.uploadId })));
export const fileLinks = handle(async (req, res) => ok(res, { links: await uploads.fileLinks({ user: req.user, fileIds: req.body.fileIds }) }));
export const uploadPhoto = handle(async (req, res) => {
  if (!req.is('application/octet-stream')) return apiResponse.error(res, 'Send the image as application/octet-stream.', 415);
  return ok(res, await uploads.uploadGroupPhoto({ user: req.user, conversationId: req.params.id, stream: req, meta: fileMeta(req) }));
});
export const removePhoto = handle(async (req, res) => ok(res, await uploads.removeGroupPhoto({ user: req.user, conversationId: req.params.id })));

/** Streams a file for a signed link (no Authorization header: browsers load these directly). */
export const file = async (req, res, next) => {
  try {
    const { info, stream, range, mimeType } = await uploads.openFile({
      tenantId: req.params.tenantId,
      fileId: req.params.fileId,
      token: req.query.t,
      rangeHeader: req.get('Range'),
    });
    const name = encodeURIComponent(info.filename || 'file');
    const inline = /^(image|video|audio)\//.test(mimeType) || mimeType === 'application/pdf';
    res.set({
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=1800',
      'X-Content-Type-Options': 'nosniff',
      // Shown by the app on another origin (images, players), but never run as a page.
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': `${inline && req.query.download !== '1' ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`,
    });
    if (range) {
      res.status(206).set({ 'Content-Range': `bytes ${range.start}-${range.end}/${info.length}`, 'Content-Length': range.end - range.start + 1 });
    } else {
      res.set('Content-Length', info.length);
    }
    stream.on('error', (err) => (res.headersSent ? res.destroy(err) : next(err)));
    stream.pipe(res);
  } catch (err) {
    if (err.status === 416) res.set('Content-Range', `bytes */${err.size}`);
    next(err);
  }
};

/* Preferences, blocking, reports */
export const getPrefs = handle(async (req, res) => ok(res, await moderation.getPrefs({ user: req.user })));
export const updatePrefs = handle(async (req, res) => {
  const before = await moderation.getPrefs({ user: req.user });
  const after = await moderation.updatePrefs({ user: req.user, changes: req.body });
  if (before.showOnline !== after.showOnline) {
    // Appear or disappear for everyone else at once.
    emitToTenant(req.user.tenantId, 'presence', { userId: String(req.user.userId), online: after.showOnline, lastSeenAt: null }, [req.user.userId]);
  }
  return ok(res, after);
});
export const blocked = handle(async (req, res) => ok(res, { blocked: await moderation.listBlocked({ user: req.user }) }));
export const block = handle(async (req, res) => ok(res, { blocked: await moderation.block({ user: req.user, userId: req.params.userId }) }));
export const unblock = handle(async (req, res) => ok(res, { blocked: await moderation.unblock({ user: req.user, userId: req.params.userId }) }));
export const reports = handle(async (req, res) => ok(res, await moderation.listReports({ user: req.user, status: String(req.query.status || 'open'), reason: req.query.reason, from: req.query.from, to: req.query.to })));
export const resolveReport = handle(async (req, res) => ok(res, await moderation.resolveReport({ user: req.user, id: req.params.reportId, action: req.body.action })));
