import 'dotenv/config';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import mongoose from 'mongoose';
import { keyFor } from '../scripts/teams-demo/build.js';
import { assertLocalDemoTarget, seedTeams } from '../scripts/teams-demo/storage.js';
import { directory, updatePreferences } from '../services/teams/core.js';

let db;
let tenantId;
let accounts;

before(async () => {
  const uri = new URL(process.env.MONGO_URI);
  uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_teams_showcase_test`;
  await mongoose.connect(uri.toString(), { autoIndex: false });
  db = mongoose.connection.db;
  await db.dropDatabase();
  tenantId = (await db.collection('tenants').insertOne({ name: 'Acme', slug: 'acme', isActive: true })).insertedId;
  accounts = ['admin', 'manager', 'manager', 'superadmin', 'user', 'user'].map((role, index) => ({
    tenantId, role, name: `Existing account ${index + 1}`, email: `account-${index + 1}@example.com`,
    passwordHash: 'fixture-account', isActive: true,
  }));
  await db.collection('users').insertMany(accounts);
});

after(async () => {
  if (db) await db.dropDatabase();
  await mongoose.disconnect();
});

test('showcase adds only scoped sample records and preserves existing workspace, accounts, and edits', async () => {
  assert.throws(() => assertLocalDemoTarget('mongodb://127.0.0.1/test', 'production'), /production/);
  await assert.rejects(seedTeams(db, 'missing'), /No active workspace/);
  const tenantBefore = await db.collection('tenants').findOne({ _id: tenantId });
  const legacyProject = (await db.collection('projects').insertOne({ tenantId, title: 'Existing project' })).insertedId;
  const result = await seedTeams(db);

  assert.ok(result.counts.teams > 24);
  assert.ok(result.counts.teamtasks > 250);
  assert.ok(result.counts.teamadmissions > 0);
  assert.equal(await db.collection('tenants').countDocuments(), 1);
  assert.deepEqual(await db.collection('tenants').findOne({ _id: tenantId }), tenantBefore);
  assert.deepEqual(await db.collection('users').find({ tenantId }).sort({ email: 1 }).toArray(), accounts);
  assert.equal((await db.collection('projects').findOne({ _id: legacyProject })).title, 'Existing project');

  const seen = await directory({ tenantId, userId: accounts[0]._id, role: accounts[0].role }, { limit: 100 });
  assert.ok(seen.items.some(({ name }) => name === 'Storefront Experience'));
  const ages = await db.collection('teammembers').distinct('userId', { tenantId });
  assert.ok(ages.every((id) => accounts.some((account) => account._id.equals(id))));
  const teamId = keyFor(tenantId, 'Team', 'storefront');
  await db.collection('teams').updateOne({ _id: teamId }, { $set: { description: 'Updated by the workspace' } });
  const repeated = await seedTeams(db);
  assert.ok(Object.values(repeated.counts).every((count) => count === 0));
  assert.equal((await db.collection('teams').findOne({ _id: teamId })).description, 'Updated by the workspace');
});

test('pinning and favoriting update one account concurrently and respect team visibility', async () => {
  await seedTeams(db);
  const teamId = keyFor(tenantId, 'Team', 'new-pod');
  const viewer = { tenantId, userId: accounts[5]._id, role: accounts[5].role };
  const prior = await db.collection('teams').findOne({ _id: teamId });
  await Promise.all([
    updatePreferences(viewer, teamId, { favorite: true }),
    updatePreferences(viewer, teamId, { pinned: true }),
  ]);
  const matchingId = (team) => team._id.equals(teamId);
  assert.ok((await directory(viewer, { favorites: true })).items.some(matchingId));
  assert.ok((await directory(viewer, { pinned: true })).items.some(matchingId));
  assert.ok(!(await directory({ ...viewer, userId: accounts[4]._id }, { pinned: true })).items.some(matchingId));
  await assert.rejects(updatePreferences(viewer, teamId, { meetings: false }), { status: 403 });
  const { prefs } = await updatePreferences(viewer, teamId, { pinned: false });
  assert.equal(prefs.pinned, false);
  assert.equal(prefs.favorite, true);
  assert.ok(!(await directory(viewer, { pinned: true })).items.some(matchingId));
  assert.deepEqual(await db.collection('teams').findOne({ _id: teamId }), prior);
});
