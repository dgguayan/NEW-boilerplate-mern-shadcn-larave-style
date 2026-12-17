import { Client, ClientActivity, ClientContact, ClientTask } from '../../models/Client.model.js';
import User from '../../models/User.model.js';
import { audit } from '../../utils/audit.js';
import { canEdit, loadClient, seesMoney } from './access.js';
import { notify, quietly } from '../notification.service.js';

const fail = (message, status) => Object.assign(new Error(message), { status });
const PAGE_SIZE = 20;
// " (50,000 USD)" as older system entries wrote it.
const AMOUNT = /\s*\(\s*[\d.,]+\s+[A-Z]{3}\s*\)/g;
const CONTACT_KINDS = ['call', 'email', 'meeting'];

const log = (req, verb, client, summary) => audit(req, {
  action: `client.${verb}`, category: 'client', target: { type: 'client', id: client._id, label: client.name }, summary,
});
const scope = (user, client) => ({ tenantId: user.tenantId, clientId: client._id });

async function loadItem(Model, user, client, itemId) {
  const item = await Model.findOne({ _id: itemId, ...scope(user, client) });
  if (!item) throw fail('Not found', 404);
  return item;
}

// Only people in the same workspace count; everyone else is dropped.
async function workspaceIds(user, ids = []) {
  if (!ids.length) return [];
  const found = await User.find({ _id: { $in: ids }, tenantId: user.tenantId }).select('_id').lean();
  return found.map((u) => String(u._id));
}

// ---- Contacts ----
export async function listContacts({ user, id, archived }) {
  const client = await loadClient(user, id);
  const items = await ClientContact.find({ ...scope(user, client), archivedAt: archived ? { $ne: null } : null })
    .sort({ isPrimary: -1, name: 1 }).lean();
  return { items };
}

async function ensurePrimary(user, client, preferId) {
  const live = { ...scope(user, client), archivedAt: null };
  if (await ClientContact.exists({ ...live, isPrimary: true })) return;
  const next = preferId
    ? await ClientContact.findOne({ ...live, _id: preferId })
    : await ClientContact.findOne(live).sort({ createdAt: 1 });
  if (next) await ClientContact.updateOne({ _id: next._id, tenantId: user.tenantId }, { $set: { isPrimary: true } });
}

async function requireEditor(user, client) {
  if (!canEdit(user, client)) throw fail('Only the client’s owner or an administrator can change its contacts', 403);
}

export async function addContact({ req, user, id, data }) {
  const client = await loadClient(user, id);
  await requireEditor(user, client);
  const hasPrimary = await ClientContact.exists({ ...scope(user, client), archivedAt: null, isPrimary: true });
  const isPrimary = data.isPrimary === true || !hasPrimary;
  if (isPrimary) await ClientContact.updateMany({ ...scope(user, client), isPrimary: true }, { $set: { isPrimary: false } });
  const contact = await ClientContact.create({ ...data, ...scope(user, client), isPrimary });
  log(req, 'contact_added', client, `Added contact “${contact.name}” to “${client.name}”`);
  return { contact: contact.toObject() };
}

export async function updateContact({ req, user, id, itemId, data }) {
  const client = await loadClient(user, id);
  await requireEditor(user, client);
  const contact = await loadItem(ClientContact, user, client, itemId);
  const { archived, ...fields } = data;
  const changes = { ...fields };
  if (archived !== undefined) {
    changes.archivedAt = archived ? new Date() : null;
    if (archived) changes.isPrimary = false;
  }
  const staysLive = changes.archivedAt === undefined ? !contact.archivedAt : changes.archivedAt === null;
  if (changes.isPrimary && staysLive) {
    await ClientContact.updateMany({ ...scope(user, client), _id: { $ne: contact._id }, isPrimary: true }, { $set: { isPrimary: false } });
  }
  await ClientContact.updateOne({ _id: contact._id, ...scope(user, client) }, { $set: changes });
  await ensurePrimary(user, client);
  const fresh = await ClientContact.findOne({ _id: contact._id, ...scope(user, client) }).lean();
  log(req, 'contact_updated', client, `Updated contact “${fresh.name}” of “${client.name}”`);
  return { contact: fresh };
}

export async function deleteContact({ req, user, id, itemId }) {
  const client = await loadClient(user, id);
  await requireEditor(user, client);
  const contact = await loadItem(ClientContact, user, client, itemId);
  await ClientContact.deleteOne({ _id: contact._id, ...scope(user, client) });
  await ClientActivity.updateMany(scope(user, client), { $pull: { contactIds: contact._id } });
  await ensurePrimary(user, client);
  log(req, 'contact_removed', client, `Removed contact “${contact.name}” from “${client.name}”`);
  return { deleted: true };
}

// ---- Timeline ----
export async function listActivity({ user, id, query }) {
  const client = await loadClient(user, id);
  const filter = { ...scope(user, client), ...(query.kind && { kind: query.kind }) };
  // Role user never sees money: invoice entries are left out and amounts in older entries are cut.
  if (!seesMoney(user)) filter.$nor = [{ kind: 'system', body: /^Invoice\b/ }];
  const [rows, total] = await Promise.all([
    ClientActivity.find(filter).sort({ pinned: -1, occurredAt: -1, _id: -1 }).skip((query.page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
    ClientActivity.countDocuments(filter),
  ]);
  const items = seesMoney(user) ? rows : rows.map((e) => (e.kind === 'system' ? { ...e, body: e.body.replace(AMOUNT, '') } : e));
  return { items, total, page: query.page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

async function validContactIds(user, client, ids = []) {
  if (!ids.length) return [];
  const found = await ClientContact.find({ _id: { $in: ids }, ...scope(user, client) }).select('_id').lean();
  return found.map((c) => c._id);
}

async function notifyMentions(user, client, mentions) {
  const targets = mentions.filter((m) => m !== String(user.userId));
  if (!targets.length) return;
  await quietly('client mention', () => notify(user.tenantId, targets.map((userId) => ({
    userId, type: 'client_mention', title: `${user.name || 'Someone'} mentioned you on “${client.name}”`,
    link: `/clients/${client._id}`,
  }))));
}

export async function addActivity({ req, user, id, data }) {
  const client = await loadClient(user, id);
  const mentions = await workspaceIds(user, data.mentions);
  const entry = await ClientActivity.create({
    ...scope(user, client), kind: data.kind, body: data.body, pinned: data.pinned === true, authorId: user.userId,
    occurredAt: data.occurredAt || new Date(), mentions, contactIds: await validContactIds(user, client, data.contactIds),
  });
  if (CONTACT_KINDS.includes(entry.kind)) {
    await Client.updateOne(
      { _id: client._id, tenantId: user.tenantId, $or: [{ lastContactAt: null }, { lastContactAt: { $lt: entry.occurredAt } }] },
      { $set: { lastContactAt: entry.occurredAt } },
    );
  }
  await notifyMentions(user, client, mentions);
  log(req, 'activity_added', client, `Added a ${entry.kind} to “${client.name}”`);
  return { entry: entry.toObject() };
}

const mayChange = (user, client, item, ownerField) => String(item[ownerField]) === String(user.userId) || canEdit(user, client);

export async function updateActivity({ req, user, id, itemId, data }) {
  const client = await loadClient(user, id);
  const entry = await loadItem(ClientActivity, user, client, itemId);
  if (entry.kind === 'system') throw fail('System entries can’t be edited', 403);
  if (!mayChange(user, client, entry, 'authorId')) throw fail('You can only edit your own entries', 403);
  const changes = { ...data };
  let added = [];
  if (data.mentions) {
    changes.mentions = await workspaceIds(user, data.mentions);
    const before = entry.mentions.map(String);
    added = changes.mentions.filter((m) => !before.includes(m));
  }
  if (data.contactIds) changes.contactIds = await validContactIds(user, client, data.contactIds);
  await ClientActivity.updateOne({ _id: entry._id, ...scope(user, client) }, { $set: changes });
  const fresh = await ClientActivity.findOne({ _id: entry._id, ...scope(user, client) }).lean();
  if (CONTACT_KINDS.includes(fresh.kind)) {
    await Client.updateOne(
      { _id: client._id, tenantId: user.tenantId, $or: [{ lastContactAt: null }, { lastContactAt: { $lt: fresh.occurredAt } }] },
      { $set: { lastContactAt: fresh.occurredAt } },
    );
  }
  await notifyMentions(user, client, added);
  log(req, 'activity_updated', client, `Edited a ${fresh.kind} on “${client.name}”`);
  return { entry: fresh };
}

export async function deleteActivity({ req, user, id, itemId }) {
  const client = await loadClient(user, id);
  const entry = await loadItem(ClientActivity, user, client, itemId);
  if (entry.kind === 'system' ? !canEdit(user, client) : !mayChange(user, client, entry, 'authorId')) {
    throw fail('You can only delete your own entries', 403);
  }
  await ClientActivity.deleteOne({ _id: entry._id, ...scope(user, client) });
  log(req, 'activity_removed', client, `Deleted a ${entry.kind} from “${client.name}”`);
  return { deleted: true };
}

// System entries (status change, deal won, invoice paid, merge...). Never moves lastContactAt.
export async function addSystemActivity(client, actor, body) {
  return ClientActivity.create({
    tenantId: client.tenantId, clientId: client._id, kind: 'system', body, authorId: actor?.userId || null, occurredAt: new Date(),
  });
}

// ---- Tasks ----
const taskFilter = (status) => (status === 'done' ? { doneAt: { $ne: null } } : status === 'open' ? { doneAt: null } : {});

export async function listTasks({ user, id, status }) {
  const client = await loadClient(user, id);
  const items = await ClientTask.find({ ...scope(user, client), ...taskFilter(status) }).sort({ doneAt: 1, dueAt: 1, createdAt: -1 }).lean();
  return { items };
}

export async function myTasks({ user }) {
  const items = await ClientTask.find({ tenantId: user.tenantId, assigneeId: user.userId, doneAt: null }).sort({ dueAt: 1, createdAt: -1 }).lean();
  const clients = await Client.find({ _id: { $in: items.map((t) => t.clientId) }, tenantId: user.tenantId, deletedAt: null }).select('name').lean();
  const names = new Map(clients.map((c) => [String(c._id), c.name]));
  return { items: items.filter((t) => names.has(String(t.clientId))).map((t) => ({ ...t, clientName: names.get(String(t.clientId)) })) };
}

async function checkAssignee(user, assigneeId) {
  if (!assigneeId) return;
  if (!(await workspaceIds(user, [assigneeId])).length) throw fail('That person isn’t in this workspace', 422);
}

async function notifyAssignee(user, client, task) {
  if (!task.assigneeId || String(task.assigneeId) === String(user.userId)) return;
  await quietly('client task', () => notify(user.tenantId, [{
    userId: task.assigneeId, type: 'client_task', title: `${user.name || 'Someone'} assigned you “${task.title}”`,
    body: `Client: ${client.name}`, link: `/clients/${client._id}`,
  }]));
}

export async function addTask({ req, user, id, data }) {
  const client = await loadClient(user, id);
  await checkAssignee(user, data.assigneeId);
  const task = await ClientTask.create({ ...data, ...scope(user, client), createdBy: user.userId });
  await notifyAssignee(user, client, task);
  log(req, 'task_added', client, `Added task “${task.title}” to “${client.name}”`);
  return { task: task.toObject() };
}

export async function updateTask({ req, user, id, itemId, data }) {
  const client = await loadClient(user, id);
  const task = await loadItem(ClientTask, user, client, itemId);
  const { done, ...fields } = data;
  const isAssignee = task.assigneeId && String(task.assigneeId) === String(user.userId);
  if (!mayChange(user, client, task, 'createdBy') && !(isAssignee && !Object.keys(fields).length)) {
    throw fail('You can only edit your own tasks', 403);
  }
  await checkAssignee(user, fields.assigneeId);
  const changes = { ...fields };
  if (done === true && !task.doneAt) Object.assign(changes, { doneAt: new Date(), doneBy: user.userId });
  if (done === false) Object.assign(changes, { doneAt: null, doneBy: null });
  await ClientTask.updateOne({ _id: task._id, ...scope(user, client) }, { $set: changes });
  const fresh = await ClientTask.findOne({ _id: task._id, ...scope(user, client) }).lean();
  if (fields.assigneeId && String(fields.assigneeId) !== String(task.assigneeId)) await notifyAssignee(user, client, fresh);
  log(req, 'task_updated', client, `${done === true ? 'Completed' : 'Updated'} task “${fresh.title}” on “${client.name}”`);
  return { task: fresh };
}

export async function deleteTask({ req, user, id, itemId }) {
  const client = await loadClient(user, id);
  const task = await loadItem(ClientTask, user, client, itemId);
  if (!mayChange(user, client, task, 'createdBy')) throw fail('You can only delete your own tasks', 403);
  await ClientTask.deleteOne({ _id: task._id, ...scope(user, client) });
  log(req, 'task_removed', client, `Deleted task “${task.title}” from “${client.name}”`);
  return { deleted: true };
}
