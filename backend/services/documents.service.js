import crypto from 'node:crypto';
import mongoose from 'mongoose';
import DocItem, { DOC_VISIBILITY, MAX_VERSIONS } from '../models/DocItem.model.js';
import DocActivity from '../models/DocActivity.model.js';
import DocShareLink from '../models/DocShareLink.model.js';
import { TeamLink } from '../models/Team.model.js';
import User from '../models/User.model.js';
import { FILE_TYPES, MAX_FILE_BYTES, QUOTA_BYTES, openDownload, removeFiles, storeUpload, typeOf } from './doc-storage.js';
import logger from '../utils/logger.js';
import { resourceScopes } from './teams/access.js';

/*
 * The document library: folders and files, each owned by the person who made it.
 *
 * Who can see an item: its owner, people it (or a folder above it) is shared with, and everyone in
 * the workspace when the item or any folder above it is set to "view" or "edit". Private means
 * private — administrators don't see other people's private items. Who can change an item: its
 * owner, the owner of a folder above it, editors it (or a folder above it) is shared with, everyone
 * when the item or a folder above it is set to "edit", and administrators (for items they can see).
 * Only the owner or an administrator changes who can see an item or deletes it for good.
 */

export const TRASH_DAYS = 30;
const MAX_ITEMS = 5000;
const MAX_DEPTH = 10;
const RANK = { user: 1, manager: 2, admin: 3, superadmin: 4 };
const OPEN = { private: 0, view: 1, edit: 2 };
const isAdmin = (user) => (RANK[user.role] || 0) >= RANK.admin;
const httpError = (status, message) => Object.assign(new Error(message), { status });
const sid = (v) => (v == null ? null : String(v._id ?? v));
const notFound = () => httpError(404, 'Document not found');

/* ── Access ───────────────────────────────────────────── */

/** Every folder in the workspace, and which of them this person can see or change directly. */
async function accessContext(user) {
  const [folders, scopes] = await Promise.all([
    DocItem.find({ tenantId: user.tenantId, kind: 'folder', deleted: false }).select('name parentId ancestors ownerId visibility access').lean(),
    resourceScopes(user, { administrative: false }),
  ]);
  const grants = scopes.read.length ? await TeamLink.find({
    tenantId: user.tenantId, teamId: { $in: scopes.read }, kind: 'document', grantsDocumentView: true,
  }).select('targetId documentGrantOwner').lean() : [];
  const teamFiles = new Map(grants.map((grant) => [String(grant.targetId), String(grant.documentGrantOwner)]));
  const me = String(user.userId);
  const view = new Set();
  const edit = new Set();
  const shared = new Set(); // folders shared with this person by name
  for (const f of folders) {
    const mine = sid(f.ownerId) === me;
    const entry = roleOf(f, me);
    if (entry) shared.add(String(f._id));
    if (mine || f.visibility !== 'private' || entry) view.add(String(f._id));
    if (mine || f.visibility === 'edit' || entry === 'editor') edit.add(String(f._id));
  }
  return { user, me, admin: isAdmin(user), folders: new Map(folders.map((f) => [String(f._id), f])), view, edit, shared, teamFiles };
}

/** 'viewer' | 'editor' when the item itself is shared with this person, else null. */
const roleOf = (item, me) => (item.access || []).find((a) => sid(a.userId) === me)?.role ?? null;

const above = (item) => (item.ancestors || []).map(String);
const teamCanView = (item, ctx) => Boolean(item.ownerId && ctx.teamFiles?.get(String(item._id)) === sid(item.ownerId));
const nativeCanView = (item, ctx) =>
  sid(item.ownerId) === ctx.me || item.visibility !== 'private' || Boolean(roleOf(item, ctx.me)) || above(item).some((id) => ctx.view.has(id));
export const canView = (item, ctx) => nativeCanView(item, ctx) || teamCanView(item, ctx);
export const canEdit = (item, ctx) =>
  nativeCanView(item, ctx) &&
  (ctx.admin || sid(item.ownerId) === ctx.me || item.visibility === 'edit' || roleOf(item, ctx.me) === 'editor' || above(item).some((id) => ctx.edit.has(id)));
export { accessContext, toItem };
export const canManage = (item, ctx) => sid(item.ownerId) === ctx.me || (ctx.admin && nativeCanView(item, ctx));

/** Where the item's audience comes from: its own setting, or the most open folder above it. */
function effectiveVisibility(item, ctx) {
  let level = item.visibility;
  let from = null;
  for (const id of above(item).reverse()) {
    const f = ctx.folders.get(id);
    if (f && OPEN[f.visibility] > OPEN[level]) {
      level = f.visibility;
      from = { id, name: f.name };
    }
  }
  return { level, from };
}

/* ── Shape for the client ─────────────────────────────── */

const fileName = (item, version) => `${item.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 180) || 'document'}.${version.ext}`;

function toVersion(v, names) {
  return {
    no: v.no,
    size: v.size,
    ext: v.ext,
    mimeType: v.mimeType,
    label: FILE_TYPES[v.ext]?.label || v.ext.toUpperCase(),
    originalName: v.originalName || '',
    note: v.note || '',
    restoredFrom: v.restoredFrom ?? null,
    uploadedAt: v.uploadedAt,
    uploadedBy: v.uploadedBy ? { id: sid(v.uploadedBy), name: names.get(sid(v.uploadedBy)) || 'A former member' } : null,
  };
}

function toItem(item, ctx, names) {
  const current = item.versions?.at(-1);
  // A parent the viewer can't see is left out: the item then shows at the top level for them.
  const path = above(item)
    .filter((id) => ctx.folders.has(id) && canView(ctx.folders.get(id), ctx))
    .map((id) => ({ id, name: ctx.folders.get(id).name }));
  const parentVisible = item.parentId && path.at(-1)?.id === sid(item.parentId);
  const { level, from } = effectiveVisibility(item, ctx);
  const ownerId = sid(item.ownerId);
  const mine = ownerId === ctx.me;
  return {
    _id: String(item._id),
    kind: item.kind,
    name: item.name,
    description: item.description || '',
    parentId: parentVisible ? sid(item.parentId) : null,
    path: parentVisible ? path : [],
    owner: { id: ownerId, name: (ownerId && names.get(ownerId)) || 'A former member' },
    isMine: mine,
    visibility: item.visibility,
    sharedWith: (item.access || []).map((a) => ({ id: sid(a.userId), name: names.get(sid(a.userId)) || 'A former member', role: a.role })),
    // Shared with this person by name (the item or a folder above it), as opposed to workspace-wide.
    sharedWithMe: !mine && (Boolean(roleOf(item, ctx.me)) || teamCanView(item, ctx) || above(item).some((id) => ctx.shared.has(id))),
    projectIds: (item.projectIds || []).map(String),
    clientIds: (item.clientIds || []).map(String),
    access: level,
    accessFrom: from,
    tags: item.tags || [],
    starred: (item.starredBy || []).some((u) => String(u) === ctx.me),
    demo: Boolean(item.demo),
    file: current ? { ...toVersion(current, names), preview: FILE_TYPES[current.ext]?.preview ?? null, fileName: fileName(item, current) } : null,
    versionCount: item.versions?.length || 0,
    pages: item.pages ?? null,
    hasThumbnail: Boolean(item.hasThumbnail),
    // The browser reads page count, preview image and search text once per version, if it can.
    needsDerive: Boolean(current) && item.derivedVersion !== current.no && Boolean(FILE_TYPES[current.ext]?.preview),
    size: current?.size ?? 0,
    type: item.kind === 'folder' ? 'folder' : current?.ext || 'file',
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    updatedBy: item.updatedBy ? names.get(sid(item.updatedBy)) || 'A former member' : null,
    deletedAt: item.deletedAt || null,
    deletedBy: item.deletedBy ? names.get(sid(item.deletedBy)) || 'A former member' : null,
    canEdit: canEdit(item, ctx),
    canManage: canManage(item, ctx),
  };
}

export async function namesFor(tenantId, items) {
  const ids = new Set();
  for (const i of items) {
    for (const v of [i.ownerId, i.updatedBy, i.deletedBy, ...(i.versions || []).map((x) => x.uploadedBy), ...(i.access || []).map((a) => a.userId)]) if (v) ids.add(sid(v));
  }
  const users = await User.find({ tenantId, _id: { $in: [...ids] } }).select('name').lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}

/* ── Activity ─────────────────────────────────────────── */

/** Records what happened to a document. Never fails the request; views and downloads count once an hour. */
export async function record(user, docId, action, detail, versionNo) {
  try {
    if (action === 'viewed' || action === 'downloaded') {
      const recent = await DocActivity.exists({ tenantId: user.tenantId, docId, action, 'actor.userId': user.userId, createdAt: { $gt: new Date(Date.now() - 3600_000) } });
      if (recent) return;
    }
    await DocActivity.create({ tenantId: user.tenantId, docId, actor: { userId: user.userId, name: user.name }, action, detail: detail?.slice(0, 300), versionNo });
  } catch (err) {
    logger.error(`Document activity (${action}) failed: ${err.message}`);
  }
}

export async function listActivity({ user, id }) {
  const item = await findVisible(user, id, { includeDeleted: true });
  const rows = await DocActivity.find({ tenantId: user.tenantId, docId: item._id }).sort({ createdAt: -1 }).limit(200).lean();
  return rows.map((r) => ({ id: String(r._id), action: r.action, detail: r.detail || '', versionNo: r.versionNo ?? null, actor: r.actor?.name || 'Someone', at: r.createdAt }));
}

/** The documents this person opened or changed most recently, newest first. */
export async function listRecent({ user }) {
  const rows = await DocActivity.aggregate([
    { $match: { tenantId: new mongoose.Types.ObjectId(String(user.tenantId)), 'actor.userId': new mongoose.Types.ObjectId(String(user.userId)), createdAt: { $gt: new Date(Date.now() - 90 * 86400_000) } } },
    { $group: { _id: '$docId', at: { $max: '$createdAt' } } },
    { $sort: { at: -1 } },
    { $limit: 50 },
  ]);
  return rows.map((r) => ({ id: String(r._id), at: r.at }));
}

/* ── Reading ──────────────────────────────────────────── */

export async function findVisible(user, id, { includeDeleted = false, select = '' } = {}) {
  if (!mongoose.isValidObjectId(id)) throw notFound();
  const item = await DocItem.findOne({ _id: id, tenantId: user.tenantId, ...(!includeDeleted && { deleted: false }) }).select(select);
  if (!item) throw notFound();
  const ctx = await accessContext(user);
  // Someone else's private item is "not found", never "forbidden": its existence stays private.
  if (item.deleted ? !canSeeInTrash(item, ctx) : !canView(item, ctx)) throw notFound();
  item.$ctx = ctx;
  return item;
}

export async function findEditable(user, id, opts) {
  const item = await findVisible(user, id, opts);
  if (!canEdit(item, item.$ctx)) throw httpError(403, 'You can view this, but not change it. Ask its owner for edit access.');
  return item;
}

export async function usage(tenantId) {
  const [row] = await DocItem.aggregate([
    { $match: { tenantId: new mongoose.Types.ObjectId(String(tenantId)), kind: 'file' } },
    { $unwind: '$versions' },
    { $group: { _id: '$versions.fileId', size: { $first: '$versions.size' } } },
    { $group: { _id: null, used: { $sum: '$size' } } },
  ]);
  return { used: row?.used || 0, quota: QUOTA_BYTES, maxFileBytes: MAX_FILE_BYTES, types: Object.keys(FILE_TYPES).filter((e) => e !== 'jpeg') };
}

function itemCandidates(user, ctx) {
  return {
    tenantId: user.tenantId,
    deleted: false,
    $or: [
      { ownerId: user.userId },
      { visibility: { $ne: 'private' } },
      { 'access.userId': user.userId },
      { _id: { $in: [...ctx.teamFiles.keys()] } },
      { ancestors: { $in: [...ctx.view].map((id) => new mongoose.Types.ObjectId(id)) } },
    ],
  };
}

/** Every item this person can see (not in the trash), with storage use. */
export async function listItems({ user }) {
  const ctx = await accessContext(user);
  const items = await DocItem.find(itemCandidates(user, ctx))
    .sort({ kind: -1, name: 1 })
    .limit(MAX_ITEMS)
    .lean();
  const visible = items.filter((i) => canView(i, ctx));
  const names = await namesFor(user.tenantId, visible);
  return { items: visible.map((i) => toItem(i, ctx, names)), usage: await usage(user.tenantId), truncated: items.length === MAX_ITEMS };
}

export async function findLinkableItems({ user, name }) {
  const ctx = await accessContext(user);
  const items = await DocItem.find({ ...itemCandidates(user, ctx), name })
    .sort({ name: 1, _id: 1 }).limit(100).lean();
  return items.filter((item) => canView(item, ctx)).slice(0, 25).map((item) => ({ _id: item._id, title: item.name }));
}

export async function viewDocumentLinks(user, ids) {
  if (!ids.length) return [];
  const [ctx, items] = await Promise.all([
    accessContext(user),
    DocItem.find({ tenantId: user.tenantId, _id: { $in: ids }, deleted: false })
      .select('name kind ownerId visibility access ancestors').lean(),
  ]);
  return items.filter((item) => canView(item, ctx));
}

export async function getItem({ user, id }) {
  const item = await findVisible(user, id, { includeDeleted: true });
  const names = await namesFor(user.tenantId, [item]);
  return { ...toItem(item.toObject(), item.$ctx, names), versions: (item.versions || []).map((v) => toVersion(v, names)).reverse() };
}

/** Full-text search over names, tags, descriptions and the text inside documents. */
export async function searchContent({ user, q }) {
  const term = String(q || '').trim().slice(0, 100);
  if (term.length < 2) return [];
  const ctx = await accessContext(user);
  const base = { tenantId: user.tenantId, deleted: false, kind: 'file' };
  let hits;
  try {
    hits = await DocItem.find({ ...base, $text: { $search: term } }, { score: { $meta: 'textScore' } })
      .select('+contentText ownerId visibility access ancestors name')
      .sort({ score: { $meta: 'textScore' } })
      .limit(200)
      .lean();
  } catch (err) {
    if (err.code !== 27) throw err; // the text index is still being built (first start): plain matching meanwhile
    const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    hits = await DocItem.find({ ...base, $or: [{ name: re }, { tags: re }, { description: re }, { contentText: re }] })
      .select('+contentText ownerId visibility access ancestors name')
      .limit(200)
      .lean();
  }
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  return hits
    .filter((h) => canView(h, ctx))
    .slice(0, 50)
    .map((h) => {
      const body = h.contentText || '';
      const lower = body.toLowerCase();
      const at = words.map((w) => lower.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
      const snippet = at === undefined ? '' : `${at > 60 ? '…' : ''}${body.slice(Math.max(0, at - 60), at + 140).replace(/\s+/g, ' ').trim()}${at + 140 < body.length ? '…' : ''}`;
      return { id: String(h._id), score: h.score, snippet };
    });
}

/* ── Creating ─────────────────────────────────────────── */

const cleanTags = (tags = []) => [...new Set(tags.map((t) => String(t).trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40)).filter(Boolean))].slice(0, 20);

/** The folder new things go into: null for the top level, else a folder this person can change. */
async function targetFolder(user, parentId, ctx) {
  if (!parentId) return null;
  if (!mongoose.isValidObjectId(parentId)) throw httpError(404, 'Folder not found');
  const folder = await DocItem.findOne({ _id: parentId, tenantId: user.tenantId, kind: 'folder', deleted: false });
  if (!folder || !canView(folder, ctx)) throw httpError(404, 'Folder not found');
  if (!canEdit(folder, ctx)) throw httpError(403, 'You can’t add to this folder. Ask its owner for edit access.');
  if (folder.ancestors.length + 1 >= MAX_DEPTH) throw httpError(422, `Folders can be nested ${MAX_DEPTH} levels deep.`);
  return folder;
}

export async function createFolder({ user, data }) {
  const ctx = await accessContext(user);
  const parent = await targetFolder(user, data.parentId, ctx);
  const doc = await DocItem.create({
    tenantId: user.tenantId,
    kind: 'folder',
    name: data.name,
    description: data.description || '',
    parentId: parent?._id ?? null,
    ancestors: parent ? [...parent.ancestors, parent._id] : [],
    ownerId: user.userId,
    visibility: data.visibility || 'private',
    tags: cleanTags(data.tags),
    updatedBy: user.userId,
  });
  record(user, doc._id, 'created', 'Created the folder');
  return getItem({ user, id: doc._id });
}

async function checkRoom(user, incoming) {
  if (incoming > MAX_FILE_BYTES) throw httpError(413, `Files can be up to ${Math.round(MAX_FILE_BYTES / 1048576)} MB.`);
  const { used } = await usage(user.tenantId);
  if (used + (incoming || 0) > QUOTA_BYTES) throw httpError(413, 'The workspace’s document storage is full. Empty the trash or delete old versions to make room.');
  return QUOTA_BYTES - used;
}

const baseName = (fileName) => String(fileName).replace(/\.[^.]+$/, '').trim().slice(0, 200) || 'Untitled';

/** A new file from an upload stream. `meta`: { fileName, parentId, visibility, size (Content-Length) } */
export async function uploadFile({ user, stream, meta }) {
  const type = typeOf(meta.fileName);
  const ctx = await accessContext(user);
  const parent = await targetFolder(user, meta.parentId, ctx);
  const room = await checkRoom(user, meta.size);
  const stored = await storeUpload(stream, { fileName: meta.fileName, ext: type.ext, maxBytes: Math.min(MAX_FILE_BYTES, room), metadata: { tenantId: String(user.tenantId) } });
  try {
    const doc = await DocItem.create({
      tenantId: user.tenantId,
      kind: 'file',
      name: meta.name?.trim() || baseName(meta.fileName),
      parentId: parent?._id ?? null,
      ancestors: parent ? [...parent.ancestors, parent._id] : [],
      ownerId: user.userId,
      visibility: DOC_VISIBILITY.includes(meta.visibility) ? meta.visibility : 'private',
      tags: cleanTags(meta.tags),
      versions: [{ no: 1, fileId: stored.fileId, size: stored.size, mimeType: type.mimeType, ext: type.ext, originalName: meta.fileName.slice(0, 255), sha256: stored.sha256, uploadedBy: user.userId }],
      updatedBy: user.userId,
    });
    record(user, doc._id, 'created', `Uploaded ${meta.fileName.slice(0, 200)}`, 1);
    return getItem({ user, id: doc._id });
  } catch (err) {
    await removeFiles([stored.fileId]).catch(() => {});
    throw err;
  }
}

/** Deletes GridFS files no version of any item points at any more. */
async function release(fileIds) {
  const unused = [];
  for (const id of new Set(fileIds.map(String))) {
    if (!(await DocItem.exists({ 'versions.fileId': new mongoose.Types.ObjectId(id) }))) unused.push(id);
  }
  if (unused.length) await removeFiles(unused).catch((err) => logger.error(`Removing document files failed: ${err.message}`));
}

async function pushVersion(item, version, user) {
  item.versions.push(version);
  const dropped = item.versions.length > MAX_VERSIONS ? item.versions.splice(0, item.versions.length - MAX_VERSIONS) : [];
  item.updatedBy = user.userId;
  // The thumbnail, page count and search text describe the old file; the browser sends new ones.
  item.hasThumbnail = false;
  item.thumbnail = undefined;
  item.pages = undefined;
  item.contentText = undefined;
  item.derivedVersion = undefined;
  await item.save();
  await release(dropped.map((v) => v.fileId));
  return dropped.length;
}

export async function addVersion({ user, id, stream, meta }) {
  const item = await findEditable(user, id);
  if (item.kind !== 'file') throw httpError(422, 'Folders don’t have versions.');
  const type = typeOf(meta.fileName);
  const room = await checkRoom(user, meta.size);
  const stored = await storeUpload(stream, { fileName: meta.fileName, ext: type.ext, maxBytes: Math.min(MAX_FILE_BYTES, room), metadata: { tenantId: String(user.tenantId) } });
  const no = (item.versions.at(-1)?.no || 0) + 1;
  try {
    await pushVersion(item, { no, fileId: stored.fileId, size: stored.size, mimeType: type.mimeType, ext: type.ext, originalName: meta.fileName.slice(0, 255), sha256: stored.sha256, note: meta.note?.slice(0, 300), uploadedBy: user.userId }, user);
  } catch (err) {
    await release([stored.fileId]);
    throw err;
  }
  record(user, item._id, 'version_added', meta.note ? `Version ${no}: ${meta.note}` : `Uploaded version ${no}`, no);
  return getItem({ user, id: item._id });
}

export async function restoreVersion({ user, id, no }) {
  const item = await findEditable(user, id);
  const old = item.versions?.find((v) => v.no === Number(no));
  if (!old) throw httpError(404, 'That version no longer exists.');
  if (old === item.versions.at(-1)) throw httpError(409, 'That is already the current version.');
  const next = item.versions.at(-1).no + 1;
  const { _id, ...copy } = old.toObject();
  await pushVersion(item, { ...copy, no: next, restoredFrom: old.no, note: `Restored from version ${old.no}`, uploadedBy: user.userId, uploadedAt: new Date() }, user);
  record(user, item._id, 'version_restored', `Restored version ${old.no} as version ${next}`, next);
  return getItem({ user, id: item._id });
}

export async function deleteVersion({ user, id, no }) {
  const item = await findEditable(user, id);
  const index = item.versions?.findIndex((v) => v.no === Number(no)) ?? -1;
  if (index < 0) throw httpError(404, 'That version no longer exists.');
  if (index === item.versions.length - 1) throw httpError(409, 'The current version can’t be deleted. Restore another version first, or move the document to the trash.');
  const [removed] = item.versions.splice(index, 1);
  item.updatedBy = user.userId;
  await item.save();
  await release([removed.fileId]);
  record(user, item._id, 'version_deleted', `Deleted version ${removed.no}`, removed.no);
  return getItem({ user, id: item._id });
}

/** A copy of a file's current version: a new item that shares the stored bytes. */
export async function copyItem({ user, id, data = {} }) {
  const item = await findVisible(user, id);
  if (item.kind !== 'file') throw httpError(422, 'Only files can be copied.');
  const ctx = item.$ctx;
  const parent = await targetFolder(user, data.parentId === undefined ? (canEditParent(item, ctx) ? item.parentId : null) : data.parentId, ctx);
  const current = item.versions.at(-1).toObject();
  const doc = await DocItem.create({
    tenantId: user.tenantId,
    kind: 'file',
    name: `Copy of ${item.name}`.slice(0, 200),
    description: item.description,
    parentId: parent?._id ?? null,
    ancestors: parent ? [...parent.ancestors, parent._id] : [],
    ownerId: user.userId,
    visibility: 'private',
    tags: item.tags,
    versions: [{ ...current, no: 1, restoredFrom: undefined, note: `Copied from “${item.name}”`.slice(0, 300), uploadedBy: user.userId, uploadedAt: new Date() }],
    pages: item.pages,
    updatedBy: user.userId,
  });
  record(user, doc._id, 'copied', `Copied from “${item.name}”`.slice(0, 300), 1);
  return getItem({ user, id: doc._id });
}

const canEditParent = (item, ctx) => {
  if (!item.parentId) return true;
  const parent = ctx.folders.get(String(item.parentId));
  return Boolean(parent) && canEdit(parent, ctx);
};

/* ── Changing ─────────────────────────────────────────── */

export async function updateItem({ user, id, data }) {
  const item = await findEditable(user, id);
  const ctx = item.$ctx;
  const changes = [];
  if (data.name !== undefined && data.name !== item.name) {
    changes.push(['renamed', `Renamed from “${item.name}” to “${data.name}”`]);
    item.name = data.name;
  }
  if (data.description !== undefined && data.description !== item.description) {
    item.description = data.description;
    changes.push(['edited', 'Changed the description']);
  }
  if (data.tags !== undefined) {
    const tags = cleanTags(data.tags);
    if (tags.join('|') !== item.tags.join('|')) {
      item.tags = tags;
      changes.push(['edited', tags.length ? `Tags: ${tags.join(', ')}` : 'Removed the tags']);
    }
  }
  if (data.visibility !== undefined && data.visibility !== item.visibility) {
    if (!canManage(item, ctx)) throw httpError(403, 'Only the owner or an administrator can change who sees this.');
    changes.push(['visibility_changed', `Visibility: ${{ private: 'only the owner', view: 'everyone can view', edit: 'everyone can edit' }[data.visibility]}`]);
    item.visibility = data.visibility;
  }
  let moved = null;
  let moving = false;
  if (data.parentId !== undefined && sid(data.parentId) !== sid(item.parentId)) {
    if (data.parentId && String(data.parentId) === String(item._id)) throw httpError(422, 'A folder can’t be moved into itself.');
    const target = await targetFolder(user, data.parentId, ctx);
    if (target && target.ancestors.some((a) => String(a) === String(item._id))) {
      throw httpError(422, 'A folder can’t be moved into one of its own folders.');
    }
    if (!canEditParent(item, ctx)) throw httpError(403, 'You can’t move things out of this folder.');
    moved = target;
    moving = true;
    changes.push(['moved', `Moved to ${target ? `“${target.name}”` : 'the top level'}`]);
  }
  if (!changes.length) return { item: await getItem({ user, id: item._id }), changes: [] };

  if (moving) {
    const oldAncestors = item.ancestors.map(String);
    const newAncestors = moved ? [...moved.ancestors, moved._id] : [];
    if (item.kind === 'folder') {
      const descendants = await DocItem.find({ tenantId: user.tenantId, ancestors: item._id }).select('ancestors').lean();
      const deepest = Math.max(0, ...descendants.map((d) => d.ancestors.length - oldAncestors.length));
      if (newAncestors.length + deepest >= MAX_DEPTH) throw httpError(422, `Folders can be nested ${MAX_DEPTH} levels deep.`);
      if (descendants.length) {
        await DocItem.bulkWrite(
          descendants.map((d) => {
            const rest = d.ancestors.slice(d.ancestors.findIndex((a) => String(a) === String(item._id)));
            return { updateOne: { filter: { _id: d._id }, update: { $set: { ancestors: [...newAncestors, ...rest] } } } };
          })
        );
      }
    }
    item.parentId = moved?._id ?? null;
    item.ancestors = newAncestors;
  }
  item.updatedBy = user.userId;
  await item.save();
  for (const [action, detail] of changes) record(user, item._id, action, detail);
  return { item: await getItem({ user, id: item._id }), changes: changes.map(([action]) => action) };
}

const THUMB_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;

/** What the browser read from the file: page count, a first-page thumbnail and the text for search. */
export async function setDerived({ user, id, data }) {
  const item = await findEditable(user, id, { select: '+contentText' });
  if (item.kind !== 'file') throw httpError(422, 'Folders have no file.');
  const current = item.versions.at(-1);
  if (data.version !== undefined && data.version !== current.no) throw httpError(409, 'A newer version was uploaded meanwhile.');
  if (data.pages !== undefined) item.pages = data.pages;
  if (data.text !== undefined) item.contentText = data.text;
  if (data.thumbnail !== undefined) {
    if (data.thumbnail === null) {
      item.thumbnail = undefined;
      item.hasThumbnail = false;
    } else {
      const m = THUMB_RE.exec(data.thumbnail);
      if (!m) throw httpError(422, 'The preview image must be a PNG, JPEG or WebP data URL.');
      const buffer = Buffer.from(m[2], 'base64');
      if (buffer.length > 200 * 1024) throw httpError(413, 'The preview image is too large.');
      item.thumbnail = { data: buffer, mimeType: `image/${m[1]}`, version: current.no };
      item.hasThumbnail = true;
    }
  }
  item.derivedVersion = current.no;
  await item.save({ timestamps: false });
  return { pages: item.pages ?? null, hasThumbnail: item.hasThumbnail };
}

export async function setStar({ user, id, starred }) {
  const item = await findVisible(user, id);
  await DocItem.updateOne({ _id: item._id }, starred ? { $addToSet: { starredBy: user.userId } } : { $pull: { starredBy: user.userId } }, { timestamps: false });
  return { starred };
}

/* ── Files ────────────────────────────────────────────── */

/** The bytes of a version (the current one by default), with safe headers. */
export async function openContent({ user, id, version, download }) {
  const item = await findVisible(user, id);
  if (item.kind !== 'file') throw httpError(422, 'Folders have no file.');
  const v = version ? item.versions.find((x) => x.no === Number(version)) : item.versions.at(-1);
  if (!v) throw httpError(404, 'That version no longer exists.');
  await record(user, item._id, download ? 'downloaded' : 'viewed', download ? `Downloaded version ${v.no}` : null, v.no);
  return { stream: openDownload(v.fileId), version: v, fileName: fileName(item, v) };
}

export async function openThumbnail({ user, id }) {
  const item = await findVisible(user, id, { select: '+thumbnail' });
  if (!item.hasThumbnail || !item.thumbnail?.data) throw httpError(404, 'No preview image');
  return item.thumbnail;
}

/* ── Trash ────────────────────────────────────────────── */

const canSeeInTrash = (item, ctx) => ctx.admin || sid(item.ownerId) === ctx.me || sid(item.deletedBy) === ctx.me;

export async function trashItem({ user, id }) {
  const item = await findEditable(user, id);
  const batch = crypto.randomUUID();
  const now = new Date();
  const set = { deleted: true, deletedAt: now, deletedBy: user.userId, trashBatch: batch };
  await DocItem.updateOne({ _id: item._id }, { $set: set });
  let contained = 0;
  if (item.kind === 'folder') {
    const res = await DocItem.updateMany({ tenantId: user.tenantId, ancestors: item._id, deleted: false }, { $set: set });
    contained = res.modifiedCount;
  }
  record(user, item._id, 'trashed', contained ? `Moved to the trash with ${contained} item${contained === 1 ? '' : 's'} inside` : 'Moved to the trash');
  return { id: String(item._id), name: item.name, kind: item.kind, contained };
}

/** Purges what has been in the trash longer than TRASH_DAYS. */
export async function purgeExpired(tenantId) {
  const old = await DocItem.find({ tenantId, deleted: true, deletedAt: { $lt: new Date(Date.now() - TRASH_DAYS * 86400_000) } }).select('versions.fileId').lean();
  if (!old.length) return 0;
  await purge(old);
  return old.length;
}

async function purge(items) {
  const ids = items.map((i) => i._id);
  await DocItem.deleteMany({ _id: { $in: ids } });
  await DocActivity.deleteMany({ docId: { $in: ids } });
  await DocShareLink.deleteMany({ docId: { $in: ids } });
  await release(items.flatMap((i) => (i.versions || []).map((v) => v.fileId)));
}

export async function listTrash({ user }) {
  await purgeExpired(user.tenantId).catch((err) => logger.error(`Trash purge failed: ${err.message}`));
  const ctx = await accessContext(user);
  const items = await DocItem.find({ tenantId: user.tenantId, deleted: true, ...(!ctx.admin && { $or: [{ ownerId: user.userId }, { deletedBy: user.userId }] }) })
    .sort({ deletedAt: -1 })
    .limit(MAX_ITEMS)
    .lean();
  // Things trashed inside a folder are restored with it, so only the folder is listed.
  const byId = new Map(items.map((i) => [String(i._id), i]));
  const tops = items.filter((i) => !(i.parentId && byId.get(String(i.parentId))?.trashBatch === i.trashBatch));
  const names = await namesFor(user.tenantId, tops);
  return tops.map((i) => ({
    ...toItem(i, ctx, names),
    contained: items.filter((x) => x !== i && x.trashBatch === i.trashBatch && x.ancestors.some((a) => String(a) === String(i._id))).length,
    purgeAt: new Date(new Date(i.deletedAt).getTime() + TRASH_DAYS * 86400_000),
    canPurge: ctx.admin || sid(i.ownerId) === ctx.me,
  }));
}

async function findTrashed(user, id) {
  const item = await findVisible(user, id, { includeDeleted: true });
  if (!item.deleted) throw httpError(409, 'That isn’t in the trash.');
  const batch = await DocItem.find({ tenantId: user.tenantId, deleted: true, trashBatch: item.trashBatch, ancestors: item._id }).select('versions.fileId').lean();
  return { item, batch };
}

export async function restoreItem({ user, id }) {
  const { item, batch } = await findTrashed(user, id);
  const ctx = item.$ctx;
  // Back where it was, unless that folder is gone or can't be changed any more: then the top level.
  let parent = item.parentId ? await DocItem.findOne({ _id: item.parentId, tenantId: user.tenantId, kind: 'folder', deleted: false }) : null;
  if (parent && !canEdit(parent, ctx)) parent = null;
  const ancestors = parent ? [...parent.ancestors, parent._id] : [];
  const unset = { deletedAt: 1, deletedBy: 1, trashBatch: 1 };
  if (sid(parent?._id) !== sid(item.parentId)) {
    // Re-root the folder's contents too.
    const all = await DocItem.find({ _id: { $in: batch.map((b) => b._id) } }).select('ancestors').lean();
    if (all.length) {
      await DocItem.bulkWrite(
        all.map((d) => {
          const rest = d.ancestors.slice(d.ancestors.findIndex((a) => String(a) === String(item._id)));
          return { updateOne: { filter: { _id: d._id }, update: { $set: { ancestors: [...ancestors, ...rest] } } } };
        })
      );
    }
  }
  await DocItem.updateOne({ _id: item._id }, { $set: { deleted: false, parentId: parent?._id ?? null, ancestors }, $unset: unset });
  if (batch.length) await DocItem.updateMany({ _id: { $in: batch.map((b) => b._id) } }, { $set: { deleted: false }, $unset: unset });
  record(user, item._id, 'restored', parent || !item.parentId ? 'Restored from the trash' : 'Restored from the trash to the top level (its folder is gone)');
  return { id: String(item._id), name: item.name, restoredTo: parent ? parent.name : null, movedToTop: Boolean(item.parentId) && !parent };
}

export async function purgeItem({ user, id }) {
  const { item, batch } = await findTrashed(user, id);
  if (!(item.$ctx.admin || sid(item.ownerId) === item.$ctx.me)) throw httpError(403, 'Only the owner or an administrator can delete this for good.');
  await purge([item.toObject(), ...batch]);
  return { id: String(item._id), name: item.name, kind: item.kind };
}

export async function emptyTrash({ user }) {
  const ctx = await accessContext(user);
  const items = await DocItem.find({ tenantId: user.tenantId, deleted: true, ...(!ctx.admin && { ownerId: user.userId }) }).select('versions.fileId').lean();
  if (items.length) await purge(items);
  return items.length;
}
