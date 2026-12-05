import mongoose from 'mongoose';
import User from '../../models/User.model.js';
import Tenant from '../../models/Tenant.model.js';
import { Team, TeamMember } from '../../models/Team.model.js';

const readPermissions = ['viewMembers', 'viewWork', 'viewCollaboration', 'viewResources'];
export const teamPermissions = [...readPermissions, 'profile', 'members', 'approve', 'collaborate', 'announce', 'moderate', 'work', 'assign', 'resources', 'reports', 'audit'];
const full = teamPermissions;
export const defaultTeamRoles = [
  { key: 'manager', name: 'Team manager', permissions: full.filter((p) => p !== 'audit') },
  { key: 'leader', name: 'Team leader', permissions: [...readPermissions, 'members', 'approve', 'collaborate', 'announce', 'moderate', 'work', 'assign', 'resources', 'reports'] },
  { key: 'assistant', name: 'Assistant leader', permissions: [...readPermissions, 'collaborate', 'announce', 'work', 'assign', 'resources', 'reports'] },
  { key: 'member', name: 'Member', permissions: [...readPermissions, 'collaborate'] },
  { key: 'guest', name: 'Guest', permissions: ['viewCollaboration', 'viewResources'] },
];
export const sameId = (a, b) => a != null && b != null && String(a) === String(b);
export const fail = (status, message, details) => { throw Object.assign(new Error(message), { status, details }); };
export const oid = (value) => new mongoose.Types.ObjectId(value);
export const workspaceAdmin = (user) => ['superadmin', 'admin'].includes(user.role);
export const canCreate = (user) => workspaceAdmin(user) || user.role === 'manager';
export const scope = (user, teamId) => ({ tenantId: user.tenantId, teamId });
export const currentMember = (now = new Date()) => ({
  leftAt: null,
  $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
});
export const directoryVisibility = ['public', 'restricted'];

export async function loadActor(identity, session) {
  if (![identity.userId, identity.tenantId].every((value) => mongoose.isObjectIdOrHexString(value))) {
    fail(401, 'Invalid workspace account');
  }
  const user = await User.findOne({ _id: identity.userId, tenantId: identity.tenantId, isActive: true })
    .select('name role tenantId').session(session).lean();
  if (!user || !await Tenant.exists({ _id: identity.tenantId, isActive: true }).session(session)) {
    fail(401, 'Workspace account is inactive');
  }
  return { ...user, userId: user._id };
}

export function capabilities(user, team, member) {
  const owner = sameId(user.userId, team.ownerId);
  const admin = workspaceAdmin(user);
  const govern = owner || admin;
  const joined = Boolean(member);
  const internal = govern || joined;
  const writable = internal && !team.deletedAt && team.status !== 'archived';
  const role = [...defaultTeamRoles, ...team.roles].find((r) => r.key === member?.role);
  const granted = new Set([...(role?.permissions || []), ...(team.allow || []), ...(member?.allow || [])]);
  const denied = new Set([...(team.deny || []), ...(member?.deny || [])]);
  const has = (permission) => govern || (granted.has(permission) && !denied.has(permission));
  const capabilities = Object.fromEntries(full.map((permission) => [
    permission, (readPermissions.includes(permission) ? internal : writable) && has(permission),
  ]));
  const dependsOn = {
    members: 'viewMembers', approve: 'viewMembers', work: 'viewWork', assign: 'viewWork',
    collaborate: 'viewCollaboration', announce: 'viewCollaboration', moderate: 'viewCollaboration', resources: 'viewResources',
  };
  for (const [action, read] of Object.entries(dependsOn)) capabilities[action] &&= capabilities[read];
  capabilities.assign &&= capabilities.viewMembers;
  // External and guest membership can participate, but cannot administer a team.
  if (!govern && ['guest', 'external'].includes(member?.kind)) {
    for (const key of ['profile', 'members', 'approve', 'moderate', 'work', 'assign', 'resources', 'audit']) capabilities[key] = false;
  }
  return {
    ...capabilities,
    internal,
    joined,
    govern,
    owner,
    view: team.deletedAt ? govern : (internal || directoryVisibility.includes(team.visibility)),
    reportRead: capabilities.viewWork && has('reports'),
    auditRead: internal && (govern || (has('audit') && !['guest', 'external'].includes(member?.kind))),
    request: !internal && !team.deletedAt && team.status === 'active' && team.visibility === 'restricted',
    join: !internal && !team.deletedAt && team.status === 'active' && team.visibility === 'public',
  };
}

export async function teamContext(user, teamId, session, teamDocument) {
  const team = teamDocument || await Team.findOne({ _id: teamId, tenantId: user.tenantId }).session(session);
  if (!team) fail(404, 'Team not found');
  const member = await TeamMember.findOne({ ...scope(user, teamId), userId: user.userId, ...currentMember() }).session(session).lean();
  return { team, member, access: capabilities(user, team, member) };
}

export async function allowedTeamRecipients(tenantId, teamId, ids, permission) {
  if (!ids.length) return new Set();
  const [team, accounts, members] = await Promise.all([
    Team.findOne({ tenantId, _id: teamId, deletedAt: null }).lean(),
    User.find({ tenantId, _id: { $in: ids }, isActive: true }).select('role').lean(),
    TeamMember.find({ tenantId, teamId, userId: { $in: ids }, ...currentMember() }).lean(),
  ]);
  if (!team) return new Set();
  const byId = new Map(members.map((member) => [String(member.userId), member]));
  return new Set(accounts.filter((account) => capabilities({ role: account.role, userId: account._id }, team, byId.get(String(account._id)))[permission])
    .map((account) => String(account._id)));
}

/** Native modules use current account state and never extend access from a stale JWT role. */
export async function resourceScopes(user, { administrative = true } = {}) {
  const filter = { tenantId: user.tenantId };
  const account = await User.findOne({ ...filter, _id: user.userId, isActive: true }).select('role').lean();
  if (!account) return { read: [], edit: [], admin: false };
  const current = { ...user, role: administrative ? account.role : 'user' };
  const admin = workspaceAdmin(current);
  const memberships = admin ? [] : await TeamMember.find({ ...filter, userId: user.userId, ...currentMember() })
    .select('teamId role kind allow deny').lean();
  const byTeam = new Map(memberships.map((member) => [String(member.teamId), member]));
  const teams = await Team.find({
    ...filter, deletedAt: null, ...(!admin && { $or: [
      { ownerId: user.userId }, { _id: { $in: memberships.map((member) => member.teamId) } },
    ] }),
  }).select('ownerId status roles allow deny').lean();
  const read = [];
  const edit = [];
  for (const team of teams) {
    const access = capabilities(current, team, byTeam.get(String(team._id)));
    if (access.viewResources) read.push(team._id);
    if (access.resources) edit.push(team._id);
  }
  return { read, edit, admin };
}

export function permit(context, permission) {
  if (!context.access.view) fail(404, 'Team not found');
  if (!context.access[permission]) fail(403, 'You do not have permission for this team action');
}

export function expectRevision(record, revision) {
  if (record.revision !== revision) fail(409, 'This record changed. Refresh it and try again.');
}
