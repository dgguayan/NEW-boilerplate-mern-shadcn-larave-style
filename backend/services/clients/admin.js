import mongoose from 'mongoose';
import {
  Client, ClientActivity, ClientContact, ClientDeal, ClientField, ClientInvoice, ClientPref, ClientStatusChange, ClientTask, clientNameKey,
} from '../../models/Client.model.js';
import Project from '../../models/Project.model.js';
import DocItem from '../../models/DocItem.model.js';
import CalendarEvent from '../../models/CalendarEvent.model.js';
import User from '../../models/User.model.js';
import { audit } from '../../utils/audit.js';
import { checkCustom, definitions } from './fields.js';
import { domainOf, looseKey } from './directory.js';
import { loadClient } from './access.js';
import { addSystemActivity } from './people.js';
import { importRowSchema } from '../../validators/clients.validators.js';

const fail = (message, status) => Object.assign(new Error(message), { status });
const MAX_FIELDS = 30;

// ---- Custom fields ----
export async function listFields({ user }) {
  return { fields: (await definitions(user.tenantId)).map(({ key, label, type, options }) => ({ key, label, type, options })) };
}

// Replaces the whole set. Upserts first and deletes last, so a failure midway loses nothing.
// Removing a definition keeps the stored values on clients, but they are no longer returned or validated.
export async function putFields({ req, user, data }) {
  const { fields } = data;
  if (fields.length > MAX_FIELDS) throw fail(`You can have up to ${MAX_FIELDS} custom fields`, 422);
  for (const [order, f] of fields.entries()) {
    await ClientField.updateOne(
      { tenantId: user.tenantId, key: f.key },
      { $set: { label: f.label, type: f.type, options: f.type === 'select' ? f.options : [], order } },
      { upsert: true },
    );
  }
  await ClientField.deleteMany({ tenantId: user.tenantId, key: { $nin: fields.map((f) => f.key) } });
  audit(req, {
    action: 'client.fields_updated', category: 'client', target: { type: 'client_fields', label: 'Custom fields' },
    summary: `Set the custom client fields (${fields.length})`,
  });
  return listFields({ user });
}

// ---- Import ----
const CSV_KEYS = new Set(['name', 'legalName', 'status', 'tier', 'industry', 'source', 'website', 'email', 'phone', 'address', 'color', 'logoUrl', 'tags', 'description', 'currency', 'paymentTermsDays', 'taxId', 'custom', 'sentiment', 'owner']);

const ENUM_KEYS = ['status', 'tier', 'source', 'sentiment'];
const BARE_DOMAIN = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]\S*)?$/i;

// CSV cells are all strings: trim them, match enums case-insensitively, give bare domains a scheme,
// and turn numeric strings into numbers for number fields. Unknown columns are collected, not fatal.
function normalizeRow(raw, defs, ignored) {
  const row = {};
  const custom = {};
  const typeOf = new Map(defs.map((d) => [d.key, d.type]));
  for (const [key, original] of Object.entries(raw)) {
    const value = typeof original === 'string' ? original.trim() : original;
    if (value === '' || value === null || value === undefined) continue;
    if (key.startsWith('custom.')) {
      const name = key.slice(7);
      const numeric = typeOf.get(name) === 'number' && typeof value === 'string' && Number.isFinite(Number(value));
      custom[name] = numeric ? Number(value) : value;
    } else if (key === 'custom' || CSV_KEYS.has(key)) row[key] = value;
    else ignored.add(key);
  }
  for (const key of ENUM_KEYS) if (typeof row[key] === 'string') row[key] = row[key].toLowerCase();
  if (typeof row.website === 'string' && BARE_DOMAIN.test(row.website)) row.website = `https://${row.website}`;
  if (Object.keys(custom).length) row.custom = { ...(typeof row.custom === 'object' ? row.custom : {}), ...custom };
  if (typeof row.tags === 'string') row.tags = row.tags.split(/[;,]/).map((t) => t.trim()).filter(Boolean);
  return row;
}

export async function importClients({ req, user, data }) {
  const { rows, dryRun } = data;
  const defs = await definitions(user.tenantId);
  const existing = await Client.find({ tenantId: user.tenantId, deletedAt: null }).select('name website').lean();
  const byKey = new Map(existing.map((c) => [clientNameKey(c.name), c]));
  const byLoose = new Map(existing.map((c) => [looseKey(c.name), c]).filter(([k]) => k));
  const byDomain = new Map(existing.map((c) => [domainOf(c.website), c]).filter(([k]) => k));

  const rawOwners = rows.map((r) => String(r?.owner || '').trim().toLowerCase()).filter(Boolean);
  const members = rawOwners.length
    ? await User.find({ tenantId: user.tenantId, isActive: true, email: { $in: rawOwners } }).select('email').lean()
    : [];
  const ownerOf = new Map(members.map((m) => [String(m.email).toLowerCase(), m._id]));

  const ignoredColumns = new Set();
  const errors = [];
  const duplicates = [];
  const docs = [];
  const seen = new Map();
  for (const [index, raw] of rows.entries()) {
    const row = index + 1;
    const input = normalizeRow(raw, defs, ignoredColumns);
    const { value, error } = importRowSchema.validate(input, { abortEarly: false, convert: true });
    const messages = error ? error.details.map((d) => d.message.replace(/"/g, "'")) : [];
    if (!value?.name || messages.length) { errors.push({ row, messages: messages.length ? messages : ['Name is required'] }); continue; }
    const { owner, ...fields } = value;
    let ownerId = user.userId;
    if (owner) {
      ownerId = ownerOf.get(owner.toLowerCase());
      if (!ownerId) { errors.push({ row, messages: [`No workspace member has the email '${owner}'`] }); continue; }
    }
    let custom;
    try {
      custom = fields.custom ? checkCustom(defs, fields.custom).set : {};
    } catch (err) { errors.push({ row, messages: [err.message] }); continue; }
    const nameKey = clientNameKey(fields.name);
    const match = byKey.get(nameKey) || byLoose.get(looseKey(fields.name)) || byDomain.get(domainOf(fields.website));
    if (match) { duplicates.push({ row, clientId: String(match._id) }); continue; }
    if (seen.has(nameKey)) { errors.push({ row, messages: [`Same client as row ${seen.get(nameKey)}`] }); continue; }
    seen.set(nameKey, row);
    docs.push({ row, doc: { ...fields, custom, nameKey, tenantId: user.tenantId, ownerId, createdBy: user.userId, updatedBy: user.userId } });
  }

  let created = docs.length;
  const failedRows = new Set();
  if (!dryRun && docs.length) {
    for (const d of docs) d.doc._id = new mongoose.Types.ObjectId();
    try {
      await Client.insertMany(docs.map((d) => d.doc), { ordered: false });
    } catch (err) {
      const failed = err?.writeErrors || err?.results?.filter?.((r) => r instanceof Error);
      if (!failed) throw err;
      created -= failed.length;
      for (const w of failed) {
        const at = docs[w.index ?? w.err?.index];
        if (at) failedRows.add(at.row);
        if (at) errors.push({ row: at.row, messages: [w.err?.code === 11000 || w.code === 11000 ? 'A client with that name already exists' : 'Could not be saved'] });
      }
    }
    const at = new Date();
    const changes = docs.filter((d) => d.doc.status && d.doc.status !== 'lead' && !failedRows.has(d.row))
      .map((d) => ({ tenantId: user.tenantId, clientId: d.doc._id, from: null, to: d.doc.status, at, byId: user.userId }));
    if (changes.length) await ClientStatusChange.insertMany(changes);
    audit(req, {
      action: 'client.imported', category: 'client', target: { type: 'client', label: `${created} clients` },
      summary: `Imported ${created} clients (${errors.length} rows with errors, ${duplicates.length} duplicates)`,
    });
  }
  errors.sort((a, b) => a.row - b.row);
  return { created, errors, duplicates, ignoredColumns: [...ignoredColumns], dryRun: !!dryRun };
}

// ---- Merge ----
const FILL = ['legalName', 'industry', 'website', 'email', 'phone', 'description', 'taxId', 'color', 'logoUrl', 'teamId'];
const blank = (v) => v === undefined || v === null || v === '';

export async function mergeClients({ req, user, id, intoId }) {
  if (String(id) === String(intoId)) throw fail('Pick a different client to merge into', 422);
  const source = await loadClient(user, id);
  const target = await loadClient(user, intoId);
  const scope = (clientId) => ({ tenantId: user.tenantId, clientId });
  const from = source._id;
  const to = target._id;
  const moved = {};

  // 1. Contacts: the target keeps its own primary; otherwise the source's primary carries over.
  const targetHasPrimary = await ClientContact.exists({ ...scope(to), archivedAt: null, isPrimary: true });
  await ClientContact.updateMany(targetHasPrimary ? scope(from) : { ...scope(from), archivedAt: { $ne: null } }, { $set: { isPrimary: false } });
  moved.contacts = (await ClientContact.updateMany(scope(from), { $set: { clientId: to } })).modifiedCount;
  if (!(await ClientContact.exists({ ...scope(to), archivedAt: null, isPrimary: true }))) {
    const first = await ClientContact.findOne({ ...scope(to), archivedAt: null }).sort({ createdAt: 1 });
    if (first) await ClientContact.updateOne({ _id: first._id, tenantId: user.tenantId }, { $set: { isPrimary: true } });
  }

  // 2. Everything else that hangs off the client.
  for (const [key, Model] of [['deals', ClientDeal], ['invoices', ClientInvoice], ['activity', ClientActivity], ['tasks', ClientTask], ['statusChanges', ClientStatusChange]]) {
    moved[key] = (await Model.updateMany(scope(from), { $set: { clientId: to } })).modifiedCount;
  }
  for (const pref of await ClientPref.find(scope(from))) {
    const mine = await ClientPref.findOne({ ...scope(to), userId: pref.userId });
    if (mine) {
      await ClientPref.updateOne({ _id: mine._id, tenantId: user.tenantId }, { $set: { starred: mine.starred || pref.starred, pinned: mine.pinned || pref.pinned } });
      await ClientPref.deleteOne({ _id: pref._id, tenantId: user.tenantId });
    } else {
      await ClientPref.updateOne({ _id: pref._id, tenantId: user.tenantId }, { $set: { clientId: to } });
    }
  }

  // 3. Links from other modules.
  moved.projects = (await Project.updateMany({ tenantId: user.tenantId, clientId: from }, { $set: { clientId: to, client: target.name } })).modifiedCount;
  moved.events = (await CalendarEvent.updateMany({ tenantId: user.tenantId, clientId: from }, { $set: { clientId: to } })).modifiedCount;
  moved.documents = (await DocItem.updateMany({ tenantId: user.tenantId, clientIds: from }, { $addToSet: { clientIds: to } })).modifiedCount;
  await DocItem.updateMany({ tenantId: user.tenantId, clientIds: from }, { $pull: { clientIds: from } });

  // 4. The target absorbs the source's tags and fills its own gaps.
  const $set = { updatedBy: user.userId };
  for (const key of FILL) if (blank(target[key]) && !blank(source[key])) $set[key] = source[key];
  const sourceAddress = source.toObject().address || {};
  const targetAddress = target.toObject().address || {};
  for (const [part, value] of Object.entries(sourceAddress)) if (blank(targetAddress[part]) && !blank(value)) $set[`address.${part}`] = value;
  for (const [key, value] of Object.entries(source.custom || {})) if (blank(target.custom?.[key])) $set[`custom.${key}`] = value;
  if (source.lastContactAt && (!target.lastContactAt || source.lastContactAt > target.lastContactAt)) $set.lastContactAt = source.lastContactAt;
  await Client.updateOne({ _id: to, tenantId: user.tenantId }, { $set, ...(source.tags?.length && { $addToSet: { tags: { $each: source.tags } } }) });

  await addSystemActivity(target, user, `Merged “${source.name}” into this client`);

  // 5. Last: the source goes. Its children are already elsewhere.
  await Client.deleteOne({ _id: from, tenantId: user.tenantId });
  audit(req, {
    action: 'client.merged', category: 'client', target: { type: 'client', id: to, label: target.name },
    summary: `Merged client “${source.name}” into “${target.name}”`, metadata: { sourceId: String(from), moved },
  });
  const client = await Client.findOne({ _id: to, tenantId: user.tenantId }).lean();
  return { client, moved };
}
