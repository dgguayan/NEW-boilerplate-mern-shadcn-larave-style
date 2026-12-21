import mongoose from 'mongoose';
import { Client, ClientContact, ClientDeal, ClientInvoice, ClientActivity, ClientTask, ClientPref, ClientView, ClientStatusChange, clientNameKey } from '../../models/Client.model.js';
import { Team } from '../../models/Team.model.js';
import User from '../../models/User.model.js';
import { notify, quietly } from '../notification.service.js';
import { audit } from '../../utils/audit.js';
import { invoiceTotals } from './money.js';
import { healthScore } from './health.js';
import { checkCustom, definitions, visibleCustom } from './fields.js';
import Project from '../../models/Project.model.js';
import DocItem from '../../models/DocItem.model.js';
import CalendarEvent from '../../models/CalendarEvent.model.js';
import { projectCounts } from './links.js';
import { canCreate, canEdit, loadClient, seesMoney, stripMoney } from './access.js';
import { addSystemActivity } from './people.js';

export const TRASH_DAYS = 30;
const DAY = 86_400_000;
const MAX_VIEWS = 20;
const fail = (message, status, details) => Object.assign(new Error(message), { status, ...(details && { details }) });
const oid = (value) => new mongoose.Types.ObjectId(String(value));
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const domainOf = (website) => {
  const host = String(website || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').split(/[/?#:]/)[0].replace(/^www\./, '');
  return host.includes('.') ? host : '';
};
// "Initech, Inc." and "initech" are the same company for duplicate detection.
export const looseKey = (name) => clientNameKey(name).replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+(inc|llc|ltd|corp|co|gmbh|plc|company|corporation)$/u, '').replace(/\s+/g, '');

const summary = (c) => ({ _id: c._id, name: c.name, website: c.website, status: c.status });

export async function findDuplicates(tenantId, { name, website }, excludeId) {
  const ne = excludeId ? { _id: { $ne: excludeId } } : {};
  const base = { tenantId, deletedAt: null, ...ne };
  const exact = await Client.findOne({ ...base, nameKey: clientNameKey(name) }).select('name website status').lean();
  const found = new Map();
  if (exact) found.set(String(exact._id), exact);
  const key = looseKey(name);
  if (key) {
    const names = await Client.find(base).select('name website status').lean();
    for (const c of names) if (looseKey(c.name) === key) found.set(String(c._id), c);
  }
  const domain = domainOf(website);
  if (domain) {
    const re = new RegExp(`^(?:[a-z]+://)?(?:www\\.)?${escapeRe(domain)}(?:[/:?#]|$)`, 'i');
    for (const c of await Client.find({ ...base, website: re }).select('name website status').lean()) found.set(String(c._id), c);
  }
  return { exact: !!exact, duplicates: [...found.values()].map(summary) };
}

/* Money and health, computed from invoices, deals and linked projects. */
export async function measure(tenantId, clients, { now = new Date(), money = true, maxTimeMS } = {}) {
  const bound = (query) => (maxTimeMS ? query.maxTimeMS(maxTimeMS) : query);
  const ids = clients.map((c) => c._id);
  const [invoices, deals, projects] = await Promise.all([
    bound(ClientInvoice.find({ tenantId, clientId: { $in: ids }, status: { $in: ['sent', 'paid'] } }).lean()),
    ClientDeal.aggregate([
      { $match: { tenantId: oid(tenantId), clientId: { $in: ids }, stage: { $nin: ['won', 'lost'] } } },
      { $group: { _id: '$clientId', count: { $sum: 1 }, value: { $sum: '$value' } } },
    ]).option(maxTimeMS ? { maxTimeMS } : {}),
    projectCounts(tenantId, ids, now, { maxTimeMS }),
  ]);
  const byClient = new Map(ids.map((id) => [String(id), { lifetimeValue: 0, outstanding: 0, overdue: 0, openDeals: 0, openDealValue: 0 }]));
  for (const invoice of invoices) {
    const m = byClient.get(String(invoice.clientId));
    const t = invoiceTotals(invoice, now);
    m.lifetimeValue = Math.round((m.lifetimeValue + t.paid) * 100) / 100;
    if (t.state === 'overdue' || t.state === 'partly_paid' || t.state === 'sent') m.outstanding = Math.round((m.outstanding + t.balance) * 100) / 100;
    if (t.state === 'overdue') m.overdue = Math.round((m.overdue + t.balance) * 100) / 100;
  }
  for (const d of deals) {
    const m = byClient.get(String(d._id));
    m.openDeals = d.count;
    m.openDealValue = d.value;
  }
  const out = new Map();
  for (const c of clients) {
    const m = byClient.get(String(c._id));
    const health = healthScore({
      daysSinceContact: c.lastContactAt ? Math.floor((now - new Date(c.lastContactAt)) / DAY) : null,
      projectsOnTrack: projects.get(String(c._id)).onTrack, projectsLate: projects.get(String(c._id)).late,
      overdueAmount: m.overdue, outstandingAmount: m.outstanding, openDeals: m.openDeals, sentiment: c.sentiment, money,
    });
    out.set(String(c._id), { ...m, health });
  }
  return out;
}

const names = async (model, tenantId, ids, field) => {
  const rows = await model.find({ _id: { $in: ids.filter(Boolean) }, tenantId }).select(field).lean();
  return new Map(rows.map((r) => [String(r._id), r[field]]));
};

// Which clients the directory shows this viewer. Everyone in the workspace sees every client.
export const clientScope = (user, { trash = false } = {}) => ({ tenantId: user.tenantId, deletedAt: trash ? { $ne: null } : null });

export async function listClients({ user, query = {} }) {
  const trash = query.trash === true;
  const filter = clientScope(user, { trash });
  if (query.status) filter.status = query.status;
  if (query.tier) filter.tier = query.tier;
  if (query.ownerId) filter.ownerId = query.ownerId;
  if (query.tag) filter.tags = query.tag;
  if (query.q) {
    const re = new RegExp(escapeRe(query.q.trim()), 'i');
    filter.$or = [{ name: re }, { legalName: re }, { email: re }, { industry: re }, { tags: re }];
  }
  const clients = await Client.find(filter).sort({ nameKey: 1 }).lean();
  const [measured, prefs, owners, teams] = await Promise.all([
    measure(user.tenantId, clients, { money: seesMoney(user) }),
    ClientPref.find({ tenantId: user.tenantId, userId: user.userId, clientId: { $in: clients.map((c) => c._id) } }).lean(),
    names(User, user.tenantId, clients.map((c) => c.ownerId), 'name'),
    names(Team, user.tenantId, clients.map((c) => c.teamId), 'name'),
  ]);
  const prefOf = new Map(prefs.map((p) => [String(p.clientId), p]));
  const defs = await definitions(user.tenantId);
  let outstanding = 0;
  const items = clients.map((c) => {
    const m = measured.get(String(c._id));
    outstanding = Math.round((outstanding + m.outstanding) * 100) / 100;
    const pref = prefOf.get(String(c._id));
    return stripMoney(user, {
      ...c,
      custom: visibleCustom(defs, c.custom),
      ownerName: owners.get(String(c.ownerId)) || null,
      teamName: teams.get(String(c.teamId)) || null,
      health: m.health,
      lifetimeValue: m.lifetimeValue,
      outstanding: m.outstanding,
      starred: !!pref?.starred,
      pinned: !!pref?.pinned,
      ...(trash && { purgeAt: new Date(new Date(c.deletedAt).getTime() + TRASH_DAYS * DAY) }),
    });
  });
  const counts = {
    total: items.length,
    active: items.filter((c) => c.status === 'active').length,
    lead: items.filter((c) => c.status === 'lead').length,
    atRisk: items.filter((c) => c.sentiment === 'at_risk' || c.health?.band === 'at_risk').length,
  };
  return { items, counts, ...(seesMoney(user) && { outstanding }), canCreate: canCreate(user) };
}

export async function getClient({ user, id }) {
  const doc = await loadClient(user, id);
  const client = doc.toObject();
  client.custom = visibleCustom(await definitions(user.tenantId), client.custom);
  const [measured, pref, contacts, owner, team] = await Promise.all([
    measure(user.tenantId, [client], { money: seesMoney(user) }),
    ClientPref.findOne({ tenantId: user.tenantId, userId: user.userId, clientId: client._id }).lean(),
    ClientContact.countDocuments({ tenantId: user.tenantId, clientId: client._id, archivedAt: null }),
    client.ownerId ? User.findOne({ _id: client.ownerId, tenantId: user.tenantId }).select('name').lean() : null,
    client.teamId ? Team.findOne({ _id: client.teamId, tenantId: user.tenantId }).select('name').lean() : null,
  ]);
  const m = measured.get(String(client._id));
  return {
    client: { ...client, ownerName: owner?.name || null, teamName: team?.name || null, starred: !!pref?.starred, pinned: !!pref?.pinned },
    metrics: stripMoney(user, { contacts, openDeals: m.openDeals, openDealValue: m.openDealValue, lifetimeValue: m.lifetimeValue, outstanding: m.outstanding, overdue: m.overdue }),
    health: m.health,
    canEdit: canEdit(user, client),
    seesMoney: seesMoney(user),
  };
}

async function checkPeople(user, { ownerId, teamId }) {
  if (ownerId && !(await User.exists({ _id: ownerId, tenantId: user.tenantId, isActive: true }))) throw fail('Owner must be a member of this workspace', 422);
  if (teamId && !(await Team.exists({ _id: teamId, tenantId: user.tenantId }))) throw fail('Team not found', 422);
}

const onDuplicateKey = (err) => {
  if (err?.code === 11000) throw fail('A client with that name already exists', 409);
  throw err;
};

async function notifyOwner(user, client, ownerId) {
  if (!ownerId || String(ownerId) === String(user.userId)) return;
  await quietly('client owner', async () => {
    const owner = await User.findOne({ _id: ownerId, tenantId: user.tenantId }).select('role').lean();
    // Role user never works with deals or invoices, so the note doesn't mention them.
    const body = owner && seesMoney(owner) ? 'You can now edit this client and manage its deals and invoices.' : 'You can now edit this client and manage its contacts, timeline and tasks.';
    await notify(user.tenantId, [{
      userId: ownerId, type: 'client_owner', title: `${user.name || 'Someone'} made you the owner of “${client.name}”`,
      body, link: `/clients/${client._id}`,
    }]);
  });
}

const statusLabel = (value) => String(value).replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
// Status and owner changes go on the timeline as system entries.
async function logChanges(user, client, { status, ownerId }) {
  if (status && status !== client.status) {
    await ClientStatusChange.create({ tenantId: user.tenantId, clientId: client._id, from: client.status, to: status, byId: user.userId });
    await addSystemActivity(client, user, `Status changed from ${statusLabel(client.status)} to ${statusLabel(status)}`);
  }
  if (ownerId && String(ownerId) !== String(client.ownerId)) {
    const owner = await User.findOne({ _id: ownerId, tenantId: user.tenantId }).select('name').lean();
    await addSystemActivity(client, user, `Owner changed to ${owner?.name || 'a team member'}`);
  }
}

const log = (req, verb, client, summaryText) => audit(req, {
  action: `client.${verb}`, category: 'client', target: { type: 'client', id: client._id, label: client.name }, summary: summaryText,
});

export async function createClient({ req, user, data }) {
  const { force, ...fields } = data;
  await checkPeople(user, fields);
  if (fields.custom) fields.custom = checkCustom(await definitions(user.tenantId), fields.custom).set;
  const { exact, duplicates } = await findDuplicates(user.tenantId, fields);
  if (exact || (duplicates.length && !force)) {
    throw fail(exact ? `A client named “${fields.name}” already exists` : 'This looks like a client you already have', 409, { duplicates });
  }
  let client;
  try {
    client = await Client.create({
      ...fields, tenantId: user.tenantId, ownerId: fields.ownerId || user.userId, createdBy: user.userId, updatedBy: user.userId,
    });
  } catch (err) { onDuplicateKey(err); }
  if (client.status !== 'lead') await ClientStatusChange.create({ tenantId: user.tenantId, clientId: client._id, from: null, to: client.status, at: client.createdAt, byId: user.userId });
  await notifyOwner(user, client, fields.ownerId);
  log(req, 'created', client, `Created client “${client.name}”`);
  return { client: client.toObject(), duplicates };
}

export async function updateClient({ req, user, id, data }) {
  const client = await loadClient(user, id);
  if (!canEdit(user, client)) throw fail('Only the client’s owner or an administrator can edit it', 403);
  await checkPeople(user, data);
  const previousOwner = client.ownerId && String(client.ownerId);
  const { custom, ...rest } = data;
  const changes = { ...rest, updatedBy: user.userId };
  const defs = await definitions(user.tenantId);
  const unset = {};
  if (custom) {
    const checked = checkCustom(defs, custom);
    for (const [key, value] of Object.entries(checked.set)) changes[`custom.${key}`] = value;
    for (const key of checked.unset) unset[`custom.${key}`] = '';
  }
  if (data.name !== undefined) {
    const { exact } = await findDuplicates(user.tenantId, { name: data.name }, client._id);
    if (exact) throw fail(`A client named “${data.name}” already exists`, 409);
    changes.nameKey = clientNameKey(data.name);
  }
  try {
    await Client.updateOne({ _id: client._id, tenantId: user.tenantId }, { $set: changes, ...(Object.keys(unset).length && { $unset: unset }) }, { runValidators: true });
  } catch (err) { onDuplicateKey(err); }
  const fresh = await Client.findOne({ _id: client._id, tenantId: user.tenantId }).lean();
  if (data.name !== undefined && fresh.name !== client.name) {
    await Project.updateMany({ tenantId: user.tenantId, clientId: client._id }, { $set: { client: fresh.name } });
  }
  fresh.custom = visibleCustom(defs, fresh.custom);
  await logChanges(user, client, data);
  if (data.ownerId && String(data.ownerId) !== previousOwner) await notifyOwner(user, fresh, data.ownerId);
  log(req, 'updated', fresh, `Updated client “${fresh.name}” (${Object.keys(data).join(', ')})`);
  return { client: fresh };
}

export async function trashClient({ req, user, id }) {
  const client = await loadClient(user, id);
  if (!canEdit(user, client)) throw fail('Only the client’s owner or an administrator can move it to the trash', 403);
  await Client.updateOne({ _id: client._id, tenantId: user.tenantId }, { $set: { deletedAt: new Date(), deletedBy: user.userId } });
  log(req, 'trashed', client, `Moved client “${client.name}” to the trash`);
  return { id: String(client._id) };
}

export async function restoreClient({ req, user, id }) {
  const client = await loadClient(user, id, { trashed: true });
  if (!canEdit(user, client)) throw fail('Only the client’s owner or an administrator can restore it', 403);
  try {
    await Client.updateOne({ _id: client._id, tenantId: user.tenantId }, { $set: { deletedAt: null, deletedBy: null } });
  } catch (err) {
    if (err?.code === 11000) throw fail(`Another client is already named “${client.name}”. Rename one of them first.`, 409);
    throw err;
  }
  log(req, 'restored', client, `Restored client “${client.name}”`);
  return { id: String(client._id) };
}

// Removes the client and everything that hangs off it. Projects, documents and events keep
// existing; they just stop pointing at it (projects keep the client name as text).
export async function removeClientData(tenantId, clientId) {
  const scope = { tenantId, clientId };
  await Promise.all([ClientContact, ClientDeal, ClientInvoice, ClientActivity, ClientTask, ClientPref, ClientStatusChange].map((model) => model.deleteMany(scope)));
  await Promise.all([
    Project.updateMany({ tenantId, clientId }, { $set: { clientId: null } }),
    CalendarEvent.updateMany({ tenantId, clientId }, { $set: { clientId: null } }),
    DocItem.updateMany({ tenantId, clientIds: clientId }, { $pull: { clientIds: clientId } }, { timestamps: false }),
  ]);
  await Client.deleteOne({ _id: clientId, tenantId });
}

// Anything beyond a draft is a record of money owed or received, so that client is never purged.
export const hasIssuedInvoices = (tenantId, clientId) => ClientInvoice.exists({ tenantId, clientId, status: { $ne: 'draft' } });

// Admin only (route guard).
export async function purgeClient({ req, user, id }) {
  const client = await loadClient(user, id, { trashed: true });
  if (await hasIssuedInvoices(user.tenantId, client._id)) throw fail('This client has invoices, so it stays in the trash. Restore it instead.', 409);
  await removeClientData(user.tenantId, client._id);
  log(req, 'purged', client, `Permanently deleted client “${client.name}”`);
  return { id: String(client._id) };
}

export async function setPrefs({ user, id, data }) {
  const client = await loadClient(user, id);
  const pref = await ClientPref.findOneAndUpdate(
    { tenantId: user.tenantId, userId: user.userId, clientId: client._id },
    { $set: data },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return { starred: !!pref.starred, pinned: !!pref.pinned };
}

export async function listViews({ user }) {
  return { views: await ClientView.find({ tenantId: user.tenantId, userId: user.userId }).sort({ createdAt: 1 }).lean() };
}

export async function createView({ user, data }) {
  if ((await ClientView.countDocuments({ tenantId: user.tenantId, userId: user.userId })) >= MAX_VIEWS) throw fail(`You can save up to ${MAX_VIEWS} views`, 409);
  const view = await ClientView.create({ ...data, tenantId: user.tenantId, userId: user.userId });
  return { view: view.toObject() };
}

export async function deleteView({ user, viewId }) {
  const res = await ClientView.deleteOne({ _id: viewId, tenantId: user.tenantId, userId: user.userId });
  if (!res.deletedCount) throw fail('View not found', 404);
  return { id: viewId };
}

export async function bulkUpdate({ req, user, data }) {
  const { ids, ownerId, status, addTag, trash } = data;
  await checkPeople(user, { ownerId });
  const clients = await Client.find({ _id: { $in: ids }, tenantId: user.tenantId, deletedAt: null }).lean();
  const editable = clients.filter((c) => canEdit(user, c));
  if (editable.length) {
    const $set = { updatedBy: user.userId };
    if (ownerId) $set.ownerId = ownerId;
    if (status) $set.status = status;
    if (trash) Object.assign($set, { deletedAt: new Date(), deletedBy: user.userId });
    const update = { $set, ...(addTag && { $addToSet: { tags: addTag } }) };
    await Client.updateMany({ _id: { $in: editable.map((c) => c._id) }, tenantId: user.tenantId }, update);
    for (const c of editable) await logChanges(user, c, { status, ownerId });
    if (ownerId) for (const c of editable) if (String(c.ownerId) !== String(ownerId)) await notifyOwner(user, c, ownerId);
    audit(req, {
      action: 'client.bulk_updated', category: 'client', target: { type: 'client', label: `${editable.length} clients` },
      summary: `Updated ${editable.length} clients (${['ownerId', 'status', 'addTag', 'trash'].filter((k) => data[k]).join(', ')})`,
      metadata: { ids: editable.map((c) => String(c._id)) },
    });
  }
  return { updated: editable.length, skipped: ids.length - editable.length };
}
