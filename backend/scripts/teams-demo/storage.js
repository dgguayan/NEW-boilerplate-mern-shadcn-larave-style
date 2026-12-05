import assert from 'node:assert/strict';
import Tenant from '../../models/Tenant.model.js';
import User from '../../models/User.model.js';
import { buildDemo, seedTag } from './build.js';

export function assertLocalDemoTarget(uri, environment) {
  if (String(environment).toLowerCase() === 'production') throw new Error('The Teams demonstration seed is disabled in production.');
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('Set MONGO_URI to a local development MongoDB connection.');
  }
  if (parsed.protocol !== 'mongodb:' || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    throw new Error('The Teams demonstration seed accepts a local MongoDB address only.');
  }
}

function gridRows(blobs, tenantId) {
  const files = [], chunks = [];
  for (const { fileId, chunkId, content, fileName, ext, ownerId, at } of blobs.values()) {
    const chunkSize = 255 * 1024;
    assert.ok(content.byteLength <= chunkSize, `${fileName} must fit into a single GridFS chunk`);
    files.push({
      _id: fileId, length: content.byteLength, chunkSize, uploadDate: at, filename: fileName,
      metadata: { tenantId, demoSeed: seedTag, ownerId, ext },
    });
    chunks.push({ _id: chunkId, files_id: fileId, n: 0, data: content, demoSeed: seedTag });
  }
  return { 'documents.files': files, 'documents.chunks': chunks };
}

// Validate using the same Mongoose schemas as the application. Collection writes below preserve
// explicitly dated histories and never go through notification delivery or realtime hooks.
function materialize(fixture, accounts) {
  verifyReferences(fixture, accounts);
  const batches = new Map();
  for (const [name, { model, rows }] of fixture.details) {
    const documents = [...rows.values()].map((row) => {
      const typed = new model(row);
      const error = typed.validateSync();
      if (error) throw new Error(`Invalid demo fixture ${name}/${row._id}: ${error.message}`);
      return { ...typed.toObject(), demoSeed: seedTag };
    });
    batches.set(name, { model, documents });
  }
  for (const [name, documents] of Object.entries(gridRows(fixture.blobs, fixture.tenantId))) batches.set(name, { documents });
  return batches;
}

function verifyReferences(fixture, accounts) {
  const { tenantId } = fixture;
  const modelRows = new Map([...fixture.details.values()].map(({ model, rows }) =>
    [model.modelName, new Map([...rows.values()].map((row) => [String(row._id), row]))]));
  modelRows.set('User', new Map(accounts.map((account) => [String(account._id), account])));
  const resolve = (type, id) => {
    const record = modelRows.get(type)?.get(String(id));
    assert.ok(record, `Missing ${type} fixture ${id}`);
    return record;
  };
  const all = new Set([...modelRows.values()].flatMap((rows) => [...rows.keys()]));
  const links = { project: 'Project', document: 'DocItem', event: 'CalendarEvent', conversation: 'Conversation' };
  const verify = {
    Team(row) {
      resolve('User', row.ownerId);
      const seen = new Set([String(row._id)]);
      for (let parent = row.parentId; parent; parent = resolve('Team', parent).parentId) {
        assert.ok(!seen.has(String(parent)), 'Cyclic demo team hierarchy');
        seen.add(String(parent));
      }
    },
    TeamMember(row) {
      if (row.expiresAt) assert.ok(row.expiresAt > row.joinedAt);
      if (row.leftAt) assert.ok(row.leftAt >= row.joinedAt);
    },
    TeamTask(row) {
      if (row.completedAt) assert.ok(row.completedAt >= row.createdAt && row.status === 'completed' && row.completedBy);
      if (row.projectId) assert.ok([...modelRows.get('TeamLink').values()].some((link) =>
        link.kind === 'project' && String(link.targetId) === String(row.projectId) && String(link.teamId) === String(row.teamId)));
    },
    TeamPost(row) {
      if (row.parentId) {
        const parent = resolve('TeamPost', row.parentId);
        assert.equal(String(parent.teamId), String(row.teamId));
        assert.equal(parent.kind, 'discussion');
        assert.ok(parent.createdAt <= row.createdAt);
      }
      for (const id of row.mentions || []) resolve('User', id);
    },
    TeamLink(row) {
      if (row.targetId) {
        const target = resolve(links[row.kind], row.targetId);
        assert.ok(target.createdAt <= row.createdAt, `A ${row.kind} link predates its record`);
        if (row.grantsDocumentView) assert.equal(String(row.documentGrantOwner), String(target.ownerId));
      }
    },
    TeamActivity(row) {
      if (row.targetId) assert.ok(all.has(String(row.targetId)), `Missing audit target for ${row.action}`);
    },
    CalendarEvent(row) {
      for (const attachment of row.attachments || []) assert.ok(resolve('DocItem', attachment.documentId).createdAt <= row.createdAt);
    },
    Conversation(row) {
      assert.equal(resolve('Message', row.lastMessage.messageId).seq, row.seq);
    },
    DocItem(row) {
      for (const project of row.projectIds) resolve('Project', project);
      for (const version of row.versions) assert.ok([...fixture.blobs.values()].some((file) => String(file.fileId) === String(version.fileId)));
    },
  };
  const users = ['userId', 'actorId', 'createdBy', 'updatedBy', 'ownerId', 'leadId', 'completedBy', 'authorId', 'resolvedBy', 'senderId'];
  const refs = { conversationId: 'Conversation', teamId: 'Team', eventId: 'CalendarEvent', projectId: 'Project', docId: 'DocItem' };
  for (const [model, entries] of modelRows) {
    for (const row of entries.values()) {
      assert.equal(String(row.tenantId), String(tenantId));
      for (const field of users) if (row[field]) resolve('User', row[field]);
      for (const [field, target] of Object.entries(refs)) if (row[field]) resolve(target, row[field]);
      verify[model]?.(row);
    }
  }
}

export async function seedTeams(database, workspace = 'acme') {
  const tenant = await database.collection(Tenant.collection.name).findOne({ slug: workspace, isActive: true });
  if (!tenant) throw new Error(`No active workspace named ${workspace}.`);
  const accounts = await database.collection(User.collection.name)
    .find({ tenantId: tenant._id, isActive: true }, { projection: { name: 1, email: 1, role: 1, tenantId: 1 } })
    .sort({ email: 1, _id: 1 }).toArray();
  if (!accounts.length) throw new Error(`Workspace ${workspace} has no active accounts to use for Teams.`);

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const batches = materialize(buildDemo({ anchor: today, tenantId: tenant._id, accounts }), accounts);
  const counts = {};
  for (const [name, { model, documents }] of batches) {
    if (model) await model.createIndexes();
    const collection = database.collection(name);
    // Stable IDs and insert-only updates preserve both existing workspace records and edits to showcase rows.
    const filter = name === 'documents.files'
      ? { 'metadata.tenantId': tenant._id, 'metadata.demoSeed': seedTag }
      : { demoSeed: seedTag, ...(name !== 'documents.chunks' && { tenantId: tenant._id }) };
    counts[name] = (await collection.bulkWrite(documents.map(({ _id, ...values }) => ({
      updateOne: { filter: { _id, ...filter }, update: { $setOnInsert: values }, upsert: true },
    })))).upsertedCount;
  }
  await database.collection('documents.files').createIndex({ filename: 1, uploadDate: 1 });
  await database.collection('documents.chunks').createIndex({ files_id: 1, n: 1 }, { unique: true });
  return { workspace: tenant.name, counts };
}
