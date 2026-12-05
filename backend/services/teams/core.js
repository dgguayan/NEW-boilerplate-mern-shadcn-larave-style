import mongoose from 'mongoose';
import Tenant from '../../models/Tenant.model.js';
import User from '../../models/User.model.js';
import Project from '../../models/Project.model.js';
import { Team, TeamActivity, TeamAdmission, TeamLink, TeamMember, TeamPreference, TeamTask } from '../../models/Team.model.js';
import { deliverNotice, queueNotices } from './delivery.js';
import {
  canCreate, capabilities, currentMember, defaultTeamRoles, directoryVisibility, expectRevision,
  fail, loadActor, permit, sameId, scope, teamContext, teamPermissions, workspaceAdmin,
} from './access.js';

export const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const pageOf = async (model, filter, { page = 1, limit = 24 } = {}, sort = { createdAt: -1, _id: -1 }, projection = null) => {
  const [items, total] = await Promise.all([
    model.find(filter, projection).sort(sort).skip((page - 1) * limit).limit(limit).lean(),
    model.countDocuments(filter),
  ]);
  return { items, total, page, pages: Math.max(1, Math.ceil(total / limit)) };
};
export const insert = async (model, data, session) => (await model.create([data], { session }))[0];
export const difference = (record, data) => Object.fromEntries(Object.entries(data)
  .filter(([key, next]) => JSON.stringify(record[key] ?? null) !== JSON.stringify(next ?? null))
  .map(([key, next]) => [key, { before: record[key] ?? null, after: next ?? null }]));
export const audit = (user, teamId, action, details, session) => insert(TeamActivity, {
  ...scope(user, teamId), actorId: user.userId, actorName: user.name, action, ...details,
}, session);

export async function atomic(identity, operation, { teamId, hierarchy = false } = {}) {
  try {
    const result = await mongoose.connection.transaction(async (session) => {
      const user = await loadActor(identity, session);
      if (hierarchy) {
        // Serialize hierarchy edits in this tenant, including simultaneous cross-parent moves.
        await Tenant.collection.updateOne({ _id: user.tenantId }, { $inc: { teamHierarchySerial: 1 } }, { session });
      }
      const team = teamId && await Team.findOneAndUpdate(
        { _id: teamId, tenantId: user.tenantId }, { $inc: { mutationSerial: 1 } }, { session, timestamps: false },
      );
      const context = teamId && await teamContext(user, teamId, session, team);
      const effects = [];
      const data = await operation({ user, session, context, effects });
      const notices = await queueNotices(user, effects, session);
      return { data, notices };
    });
    for (const notice of result.notices) await deliverNotice(notice);
    return result.data;
  } catch (err) {
    if (err.code === 11000) {
      fail(409, err.keyPattern?.nameKey ? 'A team with this name already exists' : 'This record already exists');
    }
    if (err.code === 20 && /transaction/i.test(err.message)) {
      fail(503, 'Team changes require a MongoDB replica set or sharded cluster');
    }
    throw err;
  }
}

const summaryFields = 'name description color imageUrl category kind parentId visibility status ownerId deletedAt revision updatedAt';
const defaultPrefs = { favorite: false, pinned: false, announcements: true, mentions: true, assignments: true, reminders: true, meetings: true };
const preferenceFields = `${Object.keys(defaultPrefs).join(' ')} -_id`;
const tenantTeams = (user) => ({ tenantId: user.tenantId });

async function visibleDirectory(user, { trash = false, favorites = false, pinned = false } = {}) {
  const filter = { ...tenantTeams(user), deletedAt: trash ? { $ne: null } : null };
  if (trash && !workspaceAdmin(user)) filter.ownerId = user.userId;
  else if (!workspaceAdmin(user)) {
    const joined = await TeamMember.find({ ...tenantTeams(user), userId: user.userId, ...currentMember() }).distinct('teamId');
    filter.$or = [
      { visibility: { $in: directoryVisibility } }, { ownerId: user.userId }, { _id: { $in: joined } },
    ];
  }
  if (favorites || pinned) {
    filter._id = { $in: await TeamPreference.find({
      ...tenantTeams(user), userId: user.userId, ...(favorites && { favorite: true }), ...(pinned && { pinned: true }),
    }).distinct('teamId') };
  }
  return filter;
}

async function rosterVisibility(user, filter) {
  if (workspaceAdmin(user)) return filter;
  const memberships = await TeamMember.find({ ...tenantTeams(user), userId: user.userId, ...currentMember() })
    .select('teamId role kind allow deny').lean();
  const byTeam = new Map(memberships.map((member) => [String(member.teamId), member]));
  const teams = await Team.find({
    ...filter, $and: [{ $or: [{ ownerId: user.userId }, { _id: { $in: memberships.map((member) => member.teamId) } }] }],
  }).select('ownerId roles allow deny status').lean();
  return { _id: { $in: teams.filter((team) => capabilities(user, team, byTeam.get(String(team._id))).viewMembers).map((team) => team._id) } };
}

export async function directory(user, input) {
  const { status, category, kind, q, sort = 'name', trash } = input;
  const filter = await visibleDirectory(user, input);
  const match = { ...filter, ...(status && { status }), ...(category && { category }), ...(kind && { kind }) };
  if (q) match.$and = [{ $or: ['name', 'description', 'category'].map((field) => ({
    [field]: { $regex: escapeRegex(q), $options: 'i' },
  })) }];
  const [result, counts, preferences, categories, rosterFilter] = await Promise.all([
    pageOf(Team, match, input, sort === 'updated' ? { updatedAt: -1, _id: 1 } : { nameKey: sort === 'reverse' ? -1 : 1, _id: 1 }, summaryFields),
    Team.aggregate([{ $match: filter }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    TeamPreference.find({ ...tenantTeams(user), userId: user.userId, $or: [{ favorite: true }, { pinned: true }] })
      .select('teamId favorite pinned').lean(),
    Team.find(filter).distinct('category'),
    trash ? null : rosterVisibility(user, filter),
  ]);
  const people = trash ? [] : await TeamMember.aggregate([
    { $match: { ...tenantTeams(user), ...currentMember() } },
    { $lookup: { from: Team.collection.name, localField: 'teamId', foreignField: '_id', as: 'visibleTeam', pipeline: [
      { $match: rosterFilter }, { $project: { _id: 1 } },
    ] } },
    { $match: { 'visibleTeam.0': { $exists: true } } },
    { $group: { _id: '$userId' } },
    { $lookup: { from: User.collection.name, localField: '_id', foreignField: '_id', as: 'user', pipeline: [
      { $match: { tenantId: user.tenantId, isActive: true } }, { $project: { _id: 1 } },
    ] } },
    { $match: { 'user.0': { $exists: true } } }, { $count: 'count' },
  ]);
  const preferencesByTeam = new Map(preferences.map((item) => [String(item.teamId), item]));
  return {
    ...result,
    items: result.items.map(({ ownerId, parentId, ...team }) => {
      const preference = preferencesByTeam.get(String(team._id));
      return { ...team, favorite: Boolean(preference?.favorite), pinned: Boolean(preference?.pinned) };
    }),
    counts: Object.fromEntries(counts.map((r) => [r._id, r.count])),
    people: people[0]?.count || 0,
    categories: categories.filter(Boolean).sort(),
    canCreate: canCreate(user),
  };
}

export async function organization(user, input) {
  const filter = await visibleDirectory(user);
  const result = await pageOf(Team, filter, input, { nameKey: 1, _id: 1 }, 'name kind parentId status');
  const parentIds = result.items.map((team) => team.parentId).filter(Boolean);
  const parents = await Team.find({ ...filter, $and: [{ _id: { $in: parentIds } }] }).select('name').lean();
  const allowed = new Map(parents.map((t) => [String(t._id), t.name]));
  return { ...result, items: result.items.map((team) => ({
    ...team, parentId: allowed.has(String(team.parentId)) ? team.parentId : null, parentName: allowed.get(String(team.parentId)),
  })) };
}

export async function detail(user, teamId) {
  const context = await teamContext(user, teamId);
  permit(context, 'view');
  const { team, member, access } = context;
  const [owner, prefs, admission, hierarchy] = await Promise.all([
    User.findOne({ ...tenantTeams(user), _id: team.ownerId }).select('name isActive').lean(),
    TeamPreference.findOne({ ...scope(user, teamId), userId: user.userId }).select(preferenceFields).lean(),
    TeamAdmission.findOne({ ...scope(user, teamId), userId: user.userId, status: 'pending', expiresAt: { $gt: new Date() } })
      .select('kind expiresAt').lean(),
    visibleDirectory(user),
  ]);
  const [parent, children] = await Promise.all([
    team.parentId && Team.findOne({ ...hierarchy, _id: team.parentId }).select('name kind').lean(),
    Team.find({ ...hierarchy, parentId: teamId }).select('name kind status').sort({ nameKey: 1 }).limit(24).lean(),
  ]);
  const profile = Object.fromEntries(summaryFields.split(' ').map((field) => [field, team[field]]));
  if (!access.internal) delete profile.ownerId;
  if (!parent) profile.parentId = null;
  return {
    team: { _id: team._id, ...profile }, parent, children, access, prefs: { ...defaultPrefs, ...prefs }, admission,
    owner: access.internal ? owner : undefined, member: member || undefined,
    roles: access.internal ? [...defaultTeamRoles, ...team.roles.map((r) => r.toObject())] : undefined,
    policy: access.govern ? { permissions: teamPermissions, allow: team.allow, deny: team.deny, customRoles: team.roles } : undefined,
  };
}

const nameKey = (name) => name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-US');

async function validateParent(user, parentId, childId, session, currentParentId = null) {
  if (!parentId) return;
  const visited = new Set();
  let cursor = parentId;
  while (cursor) {
    if (sameId(cursor, childId) || visited.has(String(cursor))) fail(422, 'This change would create a hierarchy cycle');
    if (visited.size === 31) fail(422, 'The team hierarchy can have up to 32 levels');
    visited.add(String(cursor));
    const parent = await Team.findOne({ ...tenantTeams(user), _id: cursor, deletedAt: null }).session(session);
    if (!parent || parent.status === 'archived') fail(422, 'Choose a parent team that is not archived');
    if (sameId(cursor, parentId) && !sameId(parentId, currentParentId)) {
      const { access } = await teamContext(user, parent._id, session, parent);
      if (!access.profile) fail(422, 'Choose a parent team you can manage');
    }
    cursor = parent.parentId;
  }
}

export function createTeam(identity, data, sourceId) {
  return atomic(identity, async ({ user, session, context }) => {
    if (!canCreate(user)) fail(403, 'Only workspace managers and administrators can create teams');
    let fields = data;
    if (sourceId) {
      permit(context, context.team.status === 'archived' ? 'govern' : 'profile');
      if (context.team.deletedAt) fail(404, 'Team not found');
      const { description, color, imageUrl, category, kind, visibility } = context.team;
      fields = { description, color, imageUrl, category, kind, visibility, ...data };
    }
    await validateParent(user, fields.parentId, null, session);
    const team = await insert(Team, { ...fields, ...tenantTeams(user), ownerId: user.userId, nameKey: nameKey(data.name) }, session);
    await insert(TeamMember, { ...scope(user, team._id), userId: user.userId, role: 'leader', joinedAt: new Date() }, session);
    await audit(user, team._id, sourceId ? 'team.duplicated' : 'team.created', {
      changes: { name: team.name, ...(sourceId && { sourceId }) },
    }, session);
    return { id: team._id };
  }, { teamId: sourceId, hierarchy: true });
}

export function editTeam(identity, teamId, { revision, ...data }) {
  return atomic(identity, async ({ user, context, session }) => {
    permit(context, 'profile');
    const { team } = context;
    expectRevision(team, revision);
    if ('parentId' in data && !sameId(data.parentId, team.parentId)) {
      await validateParent(user, data.parentId, team._id, session);
      if (await Team.exists({ ...tenantTeams(user), parentId: teamId, deletedAt: null }).session(session)) {
        const descendants = await Team.aggregate([
          { $match: { _id: team._id } },
          { $graphLookup: { from: Team.collection.name, startWith: '$_id', connectFromField: '_id',
            connectToField: 'parentId', as: 'subtree', depthField: 'depth', maxDepth: 31,
            restrictSearchWithMatch: { ...tenantTeams(user), deletedAt: null } } },
          { $project: { depth: { $max: '$subtree.depth' } } },
        ]).session(session);
        let ancestor = data.parentId;
        let depth = (descendants[0]?.depth ?? 0) + 2;
        while (ancestor) {
          depth += 1;
          ancestor = (await Team.findById(ancestor).where(tenantTeams(user)).select('parentId').session(session))?.parentId;
        }
        if (depth > 32) fail(422, 'Moving this branch would exceed 32 hierarchy levels');
      }
    }
    const changes = difference(team, data);
    team.set({ ...data, ...(data.name && { nameKey: nameKey(data.name) }), revision: team.revision + 1 });
    await team.save({ session });
    await audit(user, teamId, 'team.updated', { changes, administrative: true }, session);
    return { revision: team.revision };
  }, { teamId, hierarchy: 'parentId' in data });
}

export function lifecycle(identity, teamId, { revision, action, confirm, name }) {
  return atomic(identity, async ({ user, session, context }) => {
    permit(context, 'govern');
    const { team } = context;
    expectRevision(team, revision);
    if (team.deletedAt && action !== 'recover') fail(409, 'Recover this team from the trash first');
    const before = { status: team.status, deletedAt: team.deletedAt };
    if (action === 'archive' || action === 'trash') {
      if (await Team.exists({
        ...tenantTeams(user), parentId: teamId, deletedAt: null, ...(action === 'archive' && { status: { $ne: 'archived' } }),
      }).session(session)) fail(409, 'Move or archive child teams before continuing. Trashing requires moving or trashing all children.');
      if (action === 'archive') {
        if (team.status === 'archived') fail(409, 'The team is already archived');
        const openTasks = await TeamTask.countDocuments({ ...scope(user, teamId), deletedAt: null, status: { $ne: 'completed' } }).session(session);
        const projectLinks = await TeamLink.find({ ...scope(user, teamId), kind: 'project' }).distinct('targetId').session(session);
        const activeProjects = await Project.countDocuments({
          ...tenantTeams(user), _id: { $in: projectLinks }, deleted: false, status: 'active', completedAt: null,
        }).session(session);
        if ((openTasks || activeProjects) && !confirm) fail(409, 'Confirm archiving a team with unfinished work', { openTasks, activeProjects });
        team.previousStatus = team.status;
        team.status = 'archived';
      } else {
        if (team.status !== 'archived') fail(409, 'Archive this team before moving it to trash');
        team.deletedAt = new Date();
      }
    } else if (action === 'recover') {
      if (!team.deletedAt) fail(409, 'This team is already in the directory');
      team.deletedAt = null;
      if (name) team.set({ name, nameKey: nameKey(name) });
      if (team.parentId && !await Team.exists({ ...tenantTeams(user), _id: team.parentId, deletedAt: null }).session(session)) team.parentId = null;
    } else if (action === 'restore') {
      if (team.status !== 'archived') fail(409, 'Only archived teams can be restored');
      await validateParent(user, team.parentId, team._id, session, team.parentId);
      team.status = team.previousStatus === 'inactive' ? 'inactive' : 'active';
    } else {
      if (team.status === 'archived') fail(409, 'Restore this team before changing its status');
      team.status = action;
    }
    team.revision += 1;
    await team.save({ session });
    await audit(user, teamId, `team.${action}`, {
      administrative: true, changes: { before, after: { status: team.status, deletedAt: team.deletedAt } },
    }, session);
    return { revision: team.revision, status: team.status };
  }, { teamId, hierarchy: ['archive', 'trash', 'restore', 'recover'].includes(action) });
}

export async function updatePreferences(identity, teamId, values) {
  const user = await loadActor(identity);
  const context = await teamContext(user, teamId);
  permit(context, 'view');
  if (context.team.deletedAt) fail(404, 'Team not found');
  if (Object.keys(values).some((key) => !['favorite', 'pinned'].includes(key))) permit(context, 'internal');

  const filter = { ...scope(user, teamId), userId: user.userId };
  // Each account's settings live in one document, so this write also works on standalone MongoDB.
  const save = (upsert) => TeamPreference.findOneAndUpdate(filter, { $set: values }, { upsert, new: true })
    .select(preferenceFields).lean();
  try {
    return { prefs: { ...defaultPrefs, ...await save(true) } };
  } catch (error) {
    if (error.code !== 11000) throw error;
    const prefs = await save(false);
    if (!prefs) throw error;
    return { prefs: { ...defaultPrefs, ...prefs } };
  }
}

export async function lookupOrganizations(user, { q, purpose }) {
  const filter = await visibleDirectory(user);
  const base = {
    ...filter, status: { $ne: 'archived' },
    ...(q && { name: { $regex: escapeRegex(q), $options: 'i' } }),
  };
  if (!purpose || workspaceAdmin(user)) return Team.find(base).select('name kind parentId').sort({ nameKey: 1 }).limit(25).lean();
  const memberships = await TeamMember.find({ ...tenantTeams(user), userId: user.userId, ...currentMember() })
    .select('teamId role kind allow deny').lean();
  const byTeam = new Map(memberships.map((member) => [String(member.teamId), member]));
  const cursor = Team.find({
    ...base, $and: [{ $or: [{ ownerId: user.userId }, { _id: { $in: memberships.map((member) => member.teamId) } }] }],
  }).select('name kind parentId ownerId status roles allow deny').sort({ nameKey: 1 }).lean().cursor();
  const choices = [];
  for await (const team of cursor) {
    if (capabilities(user, team, byTeam.get(String(team._id)))[purpose]) {
      choices.push({ _id: team._id, name: team.name, kind: team.kind });
    }
    if (choices.length === 25) break;
  }
  return choices;
}

export async function activityPage(user, teamId, input) {
  const context = await teamContext(user, teamId);
  permit(context, input.audit ? 'auditRead' : 'internal');
  const prefixes = ['team'];
  const access = context.access;
  if (access.viewMembers) prefixes.push('membership');
  if (access.viewWork) prefixes.push('task', 'goal');
  if (access.viewCollaboration) prefixes.push('post');
  if (access.viewResources) prefixes.push('resource', 'meeting');
  return pageOf(TeamActivity, {
    ...scope(user, teamId),
    ...(!input.audit && { administrative: false, action: { $regex: `^(?:${prefixes.join('|')})\\.` } }),
  }, input, undefined, input.audit ? null : '-changes -administrative');
}
