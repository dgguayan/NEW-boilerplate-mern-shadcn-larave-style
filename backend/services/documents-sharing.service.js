import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import DocItem from '../models/DocItem.model.js';
import DocShareLink from '../models/DocShareLink.model.js';
import Project from '../models/Project.model.js';
import CalendarEvent from '../models/CalendarEvent.model.js';
import Tenant from '../models/Tenant.model.js';
import User from '../models/User.model.js';
import { Client } from '../models/Client.model.js';
import { accessFilter } from './calendar.service.js';
import { accessContext, canManage, canView, findEditable, findVisible, getItem, namesFor, record } from './documents.service.js';
import { FILE_TYPES, openDownload } from './doc-storage.js';
import { notify, quietly } from './notification.service.js';

/*
 * Sharing a document: with people in the workspace (viewer or editor), with anyone through a link,
 * and attaching it to projects and calendar events.
 */

const httpError = (status, message) => Object.assign(new Error(message), { status });
const sid = (v) => (v == null ? null : String(v._id ?? v));
const ROLE_WORD = { viewer: 'view', editor: 'edit' };

/** Active members, for the share picker. */
export async function listMembers({ user }) {
  // Names only: members' email addresses are for administrators (User Management).
  const users = await User.find({ tenantId: user.tenantId, isActive: { $ne: false } }).select('name').sort({ name: 1 }).limit(1000).lean();
  return users.map((u) => ({ id: String(u._id), name: u.name, isMe: String(u._id) === String(user.userId) }));
}

/* ── People ───────────────────────────────────────────── */

/** Replaces who an item is shared with. Only the owner or an administrator can. Newly added people are notified. */
export async function setAccess({ user, id, entries }) {
  const item = await findVisible(user, id);
  if (!canManage(item, item.$ctx)) throw httpError(403, 'Only the owner or an administrator can change who this is shared with.');
  const wanted = new Map();
  for (const e of entries) if (String(e.userId) !== sid(item.ownerId)) wanted.set(String(e.userId), e.role);
  const valid = await User.find({ tenantId: user.tenantId, isActive: { $ne: false }, _id: { $in: [...wanted.keys()] } }).select('name').lean();
  if (valid.length !== wanted.size) throw httpError(422, 'Some of those people aren’t active members of this workspace.');

  const before = new Map((item.access || []).map((a) => [sid(a.userId), a]));
  const added = [];
  const changed = [];
  item.access = [...wanted].map(([userId, role]) => {
    const old = before.get(userId);
    if (!old) added.push({ userId, role });
    else if (old.role !== role) changed.push({ userId, role });
    return old && old.role === role ? old : { userId, role, addedBy: user.userId, addedAt: new Date() };
  });
  const removed = [...before.keys()].filter((u) => !wanted.has(u));
  if (!added.length && !changed.length && !removed.length) return getItem({ user, id: item._id });
  item.updatedBy = user.userId;
  await item.save();

  const names = new Map(valid.map((u) => [String(u._id), u.name]));
  const removedNames = await namesFor(user.tenantId, [{ access: removed.map((userId) => ({ userId })) }]);
  const parts = [
    ...added.map((a) => `shared with ${names.get(a.userId)} (can ${ROLE_WORD[a.role]})`),
    ...changed.map((a) => `${names.get(a.userId)} can now ${ROLE_WORD[a.role]}`),
    ...removed.map((u) => `stopped sharing with ${removedNames.get(u) || 'a former member'}`),
  ];
  record(user, item._id, 'shared', parts.join('; ').replace(/^./, (c) => c.toUpperCase()));

  if (added.length) {
    const what = item.kind === 'folder' ? 'folder' : 'document';
    await quietly('document_shared', () =>
      notify(
        user.tenantId,
        added
          .filter((a) => a.userId !== String(user.userId))
          .map((a) => ({
            userId: a.userId,
            type: 'document_shared',
            title: `${user.name || 'Someone'} shared the ${what} “${item.name}” with you`.slice(0, 200),
            body: a.role === 'editor' ? 'You can view and edit it.' : 'You can view it.',
            link: `/documents?doc=${item._id}`,
            dedupeKey: `doc:share:${item._id}:${a.userId}:${Math.floor(Date.now() / 60000)}`,
          }))
      )
    );
  }
  return getItem({ user, id: item._id });
}

/* ── Links for anyone ─────────────────────────────────── */

const toLink = (l, names) => ({
  id: String(l._id),
  url: l.token ? `/s/${l.token}` : null,
  hasPassword: Boolean(l.passwordHash),
  expiresAt: l.expiresAt,
  active: !l.revokedAt && l.expiresAt > new Date(),
  revokedAt: l.revokedAt || null,
  views: l.views,
  lastViewedAt: l.lastViewedAt || null,
  createdAt: l.createdAt,
  createdBy: names.get(sid(l.createdBy)) || 'A former member',
});

async function findManageableFile(user, id) {
  const item = await findVisible(user, id);
  if (item.kind !== 'file') throw httpError(422, 'Only files can be shared with a link.');
  if (!canManage(item, item.$ctx)) throw httpError(403, 'Only the owner or an administrator can share this with a link.');
  return item;
}

export async function listLinks({ user, id }) {
  const item = await findManageableFile(user, id);
  const links = await DocShareLink.find({ tenantId: user.tenantId, docId: item._id }).select('+token +passwordHash').sort({ createdAt: -1 }).lean();
  const names = await namesFor(user.tenantId, links.map((l) => ({ ownerId: l.createdBy })));
  return links.map((l) => toLink(l, names));
}

export async function createLink({ user, id, data }) {
  const item = await findManageableFile(user, id);
  const active = await DocShareLink.countDocuments({ tenantId: user.tenantId, docId: item._id, revokedAt: null, expiresAt: { $gt: new Date() } });
  if (active >= 10) throw httpError(422, 'A document can have 10 working links. Turn one off first.');
  const link = await DocShareLink.create({
    tenantId: user.tenantId,
    docId: item._id,
    token: crypto.randomBytes(32).toString('base64url'),
    passwordHash: data.password ? await bcrypt.hash(data.password, 10) : undefined,
    createdBy: user.userId,
    expiresAt: new Date(Date.now() + data.days * 86400_000),
  });
  record(user, item._id, 'link_created', `Made a link for anyone, valid ${data.days} day${data.days === 1 ? '' : 's'}${data.password ? ', with a password' : ''}`);
  const names = new Map([[String(user.userId), user.name]]);
  return { item, link: toLink(link.toObject(), names) };
}

export async function revokeLink({ user, id, linkId }) {
  const item = await findManageableFile(user, id);
  if (!mongoose.isValidObjectId(linkId)) throw httpError(404, 'Link not found');
  const link = await DocShareLink.findOne({ _id: linkId, tenantId: user.tenantId, docId: item._id });
  if (!link) throw httpError(404, 'Link not found');
  if (!link.revokedAt) {
    link.revokedAt = new Date();
    await link.save();
    record(user, item._id, 'link_revoked', 'Turned off a link for anyone');
  }
  return { item, id: String(link._id) };
}

/** A link's file, for someone without an account. Wrong or missing password → 401; gone → 404. */
async function openLink(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{30,60}$/.test(token)) throw httpError(404, 'This link doesn’t work any more.');
  const link = await DocShareLink.findOne({ token }).select('+passwordHash');
  if (!link || link.revokedAt || link.expiresAt <= new Date()) throw httpError(404, 'This link doesn’t work any more. It may have expired or been turned off.');
  const item = await DocItem.findOne({ _id: link.docId, tenantId: link.tenantId, kind: 'file', deleted: false }).lean();
  if (!item) throw httpError(404, 'This link doesn’t work any more. The file was removed.');
  return { link, item, current: item.versions.at(-1) };
}

export async function publicMeta(token) {
  const { link, item, current } = await openLink(token);
  const tenant = await Tenant.findById(link.tenantId).select('name').lean();
  return {
    name: item.name,
    workspace: tenant?.name || '',
    type: current.ext,
    label: FILE_TYPES[current.ext]?.label || current.ext.toUpperCase(),
    preview: FILE_TYPES[current.ext]?.preview ?? null,
    size: current.size,
    pages: item.pages ?? null,
    updatedAt: current.uploadedAt,
    expiresAt: link.expiresAt,
    needsPassword: Boolean(link.passwordHash),
  };
}

export async function publicContent(token, password) {
  const { link, item, current } = await openLink(token);
  if (link.passwordHash && !(password && (await bcrypt.compare(String(password), link.passwordHash)))) {
    throw httpError(401, password ? 'That password isn’t right.' : 'This link needs a password.');
  }
  await DocShareLink.updateOne({ _id: link._id }, { $inc: { views: 1 }, $set: { lastViewedAt: new Date() } });
  const safe = item.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 180) || 'document';
  return { stream: openDownload(current.fileId), version: current, fileName: `${safe}.${current.ext}` };
}

/* ── Projects and events ──────────────────────────────── */

const canEditProject = (user, project) => user.role !== 'user' || String(project.createdBy) === String(user.userId);

async function findProject(user, projectId, { edit = false } = {}) {
  if (!mongoose.isValidObjectId(projectId)) throw httpError(404, 'Project not found');
  const project = await Project.findOne({ _id: projectId, tenantId: user.tenantId, deleted: false }).select('title code createdBy').lean();
  // People with the "user" role only see their own projects.
  if (!project || (user.role === 'user' && String(project.createdBy) !== String(user.userId))) throw httpError(404, 'Project not found');
  if (edit && !canEditProject(user, project)) throw httpError(403, 'You can’t change this project.');
  return project;
}

export async function linkProject({ user, id, projectId }) {
  const item = await findVisible(user, id);
  const project = await findProject(user, projectId, { edit: true });
  if (!(item.projectIds || []).some((p) => String(p) === String(project._id))) {
    item.projectIds.push(project._id);
    await item.save({ timestamps: false });
    record(user, item._id, 'linked', `Attached to the project “${project.title}”`);
  }
  return { item: await getItem({ user, id: item._id }), project };
}

export async function unlinkProject({ user, id, projectId }) {
  const item = await findVisible(user, id);
  const project = await findProject(user, projectId, { edit: true });
  const before = item.projectIds.length;
  item.projectIds = item.projectIds.filter((p) => String(p) !== String(project._id));
  if (item.projectIds.length !== before) {
    await item.save({ timestamps: false });
    record(user, item._id, 'unlinked', `Removed from the project “${project.title}”`);
  }
  return { item: await getItem({ user, id: item._id }), project };
}

async function findClient(user, clientId) {
  if (!mongoose.isValidObjectId(clientId)) throw httpError(404, 'Client not found');
  const client = await Client.findOne({ _id: clientId, tenantId: user.tenantId, deletedAt: null }).select('name').lean();
  if (!client) throw httpError(404, 'Client not found');
  return client;
}

export async function linkClient({ user, id, clientId }) {
  const item = await findEditable(user, id);
  const client = await findClient(user, clientId);
  if (!(item.clientIds || []).some((c) => String(c) === String(client._id))) {
    item.clientIds.push(client._id);
    await item.save({ timestamps: false });
    record(user, item._id, 'linked', `Attached to the client “${client.name}”`);
  }
  return { item: await getItem({ user, id: item._id }), client };
}

export async function unlinkClient({ user, id, clientId }) {
  const item = await findEditable(user, id);
  const client = await findClient(user, clientId);
  const before = item.clientIds.length;
  item.clientIds = item.clientIds.filter((c) => String(c) !== String(client._id));
  if (item.clientIds.length !== before) {
    await item.save({ timestamps: false });
    record(user, item._id, 'unlinked', `Removed from the client “${client.name}”`);
  }
  return { item: await getItem({ user, id: item._id }), client };
}

/** Documents attached to a project that this person can see. */
export async function listForProject({ user, projectId }) {
  const project = await findProject(user, projectId);
  const { listItems } = await import('./documents.service.js');
  const { items } = await listItems({ user });
  return { project: { id: String(project._id), title: project.title, canEdit: canEditProject(user, project) }, items: items.filter((i) => i.projectIds.includes(String(project._id))) };
}

/** Where a document is used: projects and calendar events this person can see. */
export async function usedIn({ user, id }) {
  const item = await findVisible(user, id);
  const live = { tenantId: user.tenantId, deleted: false, _id: { $in: item.projectIds || [] } };
  const [projects, existing, events] = await Promise.all([
    item.projectIds?.length ? Project.find({ ...live, ...(user.role === 'user' && { createdBy: user.userId }) }).select('title code createdBy').sort({ title: 1 }).lean() : [],
    item.projectIds?.length ? Project.countDocuments(live) : 0,
    CalendarEvent.find({ ...(await accessFilter(user)), 'attachments.documentId': item._id }).select('title start allDay').sort({ start: -1 }).limit(50).lean(),
  ]);
  return {
    projects: projects.map((p) => ({ id: String(p._id), title: p.title, code: p.code || '', canEdit: canEditProject(user, p) })),
    events: events.map((e) => ({ id: String(e._id), title: e.title, start: e.start, allDay: Boolean(e.allDay) })),
    hidden: existing - projects.length, // attached to projects this person can't see (deleted ones don't count)
  };
}

/**
 * Library documents attached to a calendar event must be ones the person attaching them can see.
 * Their link always points at the library, whatever URL the request carried.
 */
export async function checkEventAttachments(user, attachments, eventId) {
  // Documents the event already had stay as they are (even if since trashed or unshared), so the
  // event can still be saved; only newly attached ones are checked.
  const had = new Set();
  if (eventId && mongoose.isValidObjectId(eventId)) {
    const event = await CalendarEvent.findOne({ _id: eventId, tenantId: user.tenantId }).select('attachments').lean();
    for (const a of event?.attachments || []) if (a.documentId) had.add(String(a.documentId));
  }
  const ids = (attachments || []).filter((a) => a.documentId && !had.has(String(a.documentId))).map((a) => String(a.documentId));
  if (!ids.length) return (attachments || []).map((a) => (a.documentId ? { ...a, url: `/documents?doc=${a.documentId}` } : a));
  const ctx = await accessContext(user);
  const docs = await DocItem.find({ _id: { $in: ids }, tenantId: user.tenantId, deleted: false }).select('ownerId visibility access ancestors').lean();
  const visible = new Set(docs.filter((d) => canView(d, ctx)).map((d) => String(d._id)));
  const missing = ids.filter((i) => !visible.has(i));
  if (missing.length) throw httpError(422, 'Some attached documents aren’t in the library any more, or aren’t shared with you.');
  return attachments.map((a) => (a.documentId ? { ...a, url: `/documents?doc=${a.documentId}` } : a));
}
