import User from '../../models/User.model.js';
import { Team, TeamAdmission, TeamGoal, TeamLink, TeamMember, TeamTask } from '../../models/Team.model.js';
import { currentMember, defaultTeamRoles, expectRevision, fail, permit, sameId, scope, teamContext, teamPermissions, workspaceAdmin } from './access.js';
import { atomic, audit, difference, escapeRegex, insert, pageOf } from './core.js';

const lowRoles = ['member', 'guest'];
const fullRoles = (team) => [...defaultTeamRoles, ...team.roles];
const peopleFields = 'name email isActive';
const timeLimit = (days) => new Date(Date.now() + days * 86_400_000);

async function activePerson(user, userId, session) {
  const account = await User.findOne({ tenantId: user.tenantId, _id: userId, isActive: true }).select(peopleFields).session(session);
  if (!account) fail(422, 'Choose an active account in this workspace');
  return account;
}

export async function eligibleMember(user, teamId, userId, session) {
  await activePerson(user, userId, session);
  const member = await TeamMember.findOne({ ...scope(user, teamId), userId, ...currentMember() }).session(session);
  if (!member) fail(422, 'Choose a current member of this team');
  return member;
}

function checkRole(context, data) {
  if (!fullRoles(context.team).some((role) => role.key === data.role)) fail(422, 'Choose a current team role');
  if (!context.access.govern && !lowRoles.includes(data.role)) fail(403, 'Only team owners or workspace administrators assign privileged roles');
  if (['guest', 'external'].includes(data.kind) && !lowRoles.includes(data.role)) fail(422, 'Guest and external members require the Member or Guest role');
  if (data.kind === 'temporary' && !data.expiresAt) fail(422, 'Temporary membership requires an expiration date');
  if (data.expiresAt && data.expiresAt <= new Date()) fail(422, 'Membership expiration must be in the future');
}

async function upsertMember(user, context, userId, values, session) {
  const filter = { ...scope(user, context.team._id), userId };
  const old = await TeamMember.findOne(filter).session(session);
  if (old && !old.leftAt && (!old.expiresAt || old.expiresAt > new Date())) fail(409, 'This person already belongs to the team');
  const data = { ...values, allow: [], deny: [], availability: 'available', joinedAt: new Date(), leftAt: null };
  if (old) {
    old.set({ ...data, revision: old.revision + 1 });
    return old.save({ session });
  }
  return insert(TeamMember, { ...filter, ...data }, session);
}

async function resolvePending(user, teamId, userIds, status, session) {
  await TeamAdmission.updateMany({ ...scope(user, teamId), userId: { $in: userIds }, status: 'pending' }, {
    $set: { status, resolvedBy: user.userId },
  }, { session });
}

export async function members(user, teamId, input) {
  const context = await teamContext(user, teamId);
  permit(context, 'viewMembers');
  if (context.team.deletedAt) permit(context, 'govern');
  const filter = { ...scope(user, teamId), ...(!input.history && currentMember()), ...(input.role && { role: input.role }) };
  if (input.q) {
    const re = { $regex: escapeRegex(input.q), $options: 'i' };
    filter.userId = { $in: await User.find({ tenantId: user.tenantId, $or: [{ name: re }, { email: re }] }).distinct('_id') };
  }
  const result = await pageOf(TeamMember, filter, input, { joinedAt: 1, _id: 1 });
  const accounts = await User.find({ tenantId: user.tenantId, _id: { $in: result.items.map((m) => m.userId) } }).select(peopleFields).lean();
  const profiles = new Map(accounts.map((u) => [String(u._id), u]));
  return {
    ...result,
    items: result.items.map(({ allow, deny, ...member }) => ({
      ...member, profile: profiles.get(String(member.userId)) || null,
      ...(context.access.govern && { allow, deny }),
      canManage: context.access.members && canManageMember(context, { ...member, allow }),
    })),
  };
}

export async function lookupPeople(user, teamId, q) {
  const context = await teamContext(user, teamId);
  permit(context, 'members');
  const re = { $regex: escapeRegex(q), $options: 'i' };
  return User.find({ tenantId: user.tenantId, isActive: true, $or: [{ name: re }, { email: re }] })
    .select(peopleFields).sort({ name: 1, _id: 1 }).limit(25).lean();
}

export function addMembers(identity, teamId, { userIds, invite, note, days, ...values }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    permit(context, 'members');
    checkRole(context, values);
    const now = new Date();
    const results = [];
    for (const userId of userIds) {
      await activePerson(user, userId, session);
      if (invite) {
        if (await TeamMember.exists({ ...scope(user, teamId), userId, ...currentMember(now) }).session(session)) {
          fail(409, 'One or more selected people already belong to the team');
        }
        await TeamAdmission.updateMany({ ...scope(user, teamId), userId, status: 'pending', expiresAt: { $lte: now } },
          { $set: { status: 'expired' } }, { session });
        if (await TeamAdmission.exists({ ...scope(user, teamId), userId, status: 'pending' }).session(session)) {
          fail(409, 'One or more selected people already have a pending invitation or request');
        }
        const admission = await insert(TeamAdmission, {
          ...scope(user, teamId), userId, kind: 'invitation', authorId: user.userId,
          proposedMember: values, note, expiresAt: timeLimit(days),
        }, session);
        results.push(admission._id);
      } else {
        await upsertMember(user, context, userId, values, session);
        await resolvePending(user, teamId, [userId], 'accepted', session);
        results.push(userId);
      }
    }
    const entry = await audit(user, teamId, invite ? 'membership.invited' : 'membership.added', {
      changes: { userIds, ...values }, administrative: true,
    }, session);
    effects.push({
      teamId, recipients: userIds, key: entry._id, type: invite ? 'team_invitation' : 'team_membership',
      title: invite ? `Invitation to join ${context.team.name}` : `You joined ${context.team.name}`,
      ...(invite && { link: '/teams/invitations' }),
    });
    return { ids: results };
  }, { teamId });
}

export function enroll(identity, teamId, { note }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    if (!context.access.join && !context.access.request) {
      if (context.access.internal) fail(409, 'You already have team access');
      permit(context, 'join');
    }
    const pending = { ...scope(user, teamId), userId: user.userId, status: 'pending' };
    await TeamAdmission.updateMany({ ...pending, expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' } }, { session });
    if (await TeamAdmission.exists(pending).session(session)) fail(409, 'You already have a pending request or invitation');
    if (context.access.join) {
      await upsertMember(user, context, user.userId, { role: 'member', kind: 'regular' }, session);
      await audit(user, teamId, 'membership.joined', { targetId: user.userId }, session);
      return { joined: true };
    }
    const request = await insert(TeamAdmission, {
      ...scope(user, teamId), userId: user.userId, authorId: user.userId, kind: 'request', note, expiresAt: timeLimit(30),
    }, session);
    await audit(user, teamId, 'membership.requested', { targetId: request._id, administrative: true, changes: { userId: user.userId } }, session);
    effects.push({
      teamId, audience: 'approvers', type: 'team_invitation', key: request._id,
      title: `A new membership request for ${context.team.name}`, link: `/teams/${teamId}?tab=members`,
    });
    return { joined: false };
  }, { teamId });
}

const explicitAdmission = (item) => ({
  ...item, status: item.status === 'pending' && item.expiresAt <= new Date() ? 'expired' : item.status,
});

export async function admissions(user, teamId, input) {
  const context = await teamContext(user, teamId);
  permit(context, 'internal');
  if (!(context.access.govern || context.access.members || context.access.approve)) fail(403, 'You cannot view team admissions');
  const result = await pageOf(TeamAdmission, scope(user, teamId), input);
  const people = await User.find({ tenantId: user.tenantId, _id: { $in: result.items.map((item) => item.userId) } })
    .select(peopleFields).lean();
  const lookup = new Map(people.map((p) => [String(p._id), p]));
  return { ...result, items: result.items.map((item) => ({ ...explicitAdmission(item), profile: lookup.get(String(item.userId)) })) };
}

export async function inbox(user, input) {
  const result = await pageOf(TeamAdmission, { tenantId: user.tenantId, userId: user.userId }, input);
  const teams = await Team.find({ tenantId: user.tenantId, _id: { $in: result.items.map((i) => i.teamId) } })
    .select('name status deletedAt').lean();
  const lookup = new Map(teams.map((t) => [String(t._id), t]));
  return { ...result, items: result.items.map((item) => {
    const team = lookup.get(String(item.teamId));
    return { ...explicitAdmission(item), teamName: team?.name, available: !!team && !team.deletedAt,
      open: !!team && !team.deletedAt && team.status !== 'archived' };
  }) };
}

export function resolveAdmission(identity, teamId, id, { action }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    if (context.team.deletedAt) fail(404, 'Team not found');
    const item = await TeamAdmission.findOne({ ...scope(user, teamId), _id: id }).session(session);
    if (!item) fail(404, 'Invitation or request not found');
    const subject = sameId(item.userId, user.userId);
    if (item.kind === 'invitation' && action !== 'revoke') {
      if (!subject) fail(404, 'Invitation not found');
    } else if (!(item.kind === 'request' && subject && action === 'revoke')) {
      permit(context, item.kind === 'request' ? 'approve' : 'members');
    }
    if (item.status !== 'pending' || item.expiresAt <= new Date()) fail(409, 'This invitation or request is no longer pending');
    const status = { accept: 'accepted', decline: 'declined', revoke: 'revoked' }[action];
    if (status === 'accepted') {
      if (context.team.status === 'archived') fail(409, 'Restore the team before accepting this invitation');
      await activePerson(user, item.userId, session);
      const data = item.kind === 'invitation' ? item.proposedMember.toObject() : { role: 'member', kind: 'regular' };
      checkRole({ ...context, access: { govern: item.kind === 'invitation' || context.access.govern } }, data);
      // A pending privileged invitation must still come from the current team owner or a current workspace admin.
      if (item.kind === 'invitation' && !lowRoles.includes(data.role)) {
        const issuer = await User.findOne({ tenantId: user.tenantId, _id: item.authorId, isActive: true }).select('role').session(session);
        if (!issuer || (!sameId(item.authorId, context.team.ownerId) && !workspaceAdmin(issuer))) {
          fail(409, 'Ask the team owner to issue a new invitation');
        }
      }
      await upsertMember(user, context, item.userId, data, session);
    }
    item.set({ status, resolvedBy: user.userId });
    await item.save({ session });
    const entry = await audit(user, teamId, `membership.${item.kind}.${status}`, {
      targetId: id, changes: { userId: item.userId }, administrative: true,
    }, session);
    effects.push({
      teamId, recipients: [subject ? item.authorId : item.userId], type: 'team_membership', key: entry._id,
      title: `Your team ${item.kind} was ${status}`, link: '/teams/invitations',
    });
    return { status };
  }, { teamId });
}

const permissionsConflict = ({ allow = [], deny = [] }) => allow.some((permission) => deny.includes(permission));
const canManageMember = (context, member) => !sameId(member.userId, context.team.ownerId)
  && (context.access.govern || (lowRoles.includes(member.role) && !member.allow.length));

export function editMember(identity, teamId, userId, { revision, ...values }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    const self = sameId(userId, user.userId);
    const selfAvailability = self && Object.keys(values).every((key) => key === 'availability');
    if (selfAvailability) {
      permit(context, 'joined');
      if (context.team.status === 'archived' || context.team.deletedAt) fail(409, 'Restore the team before changing availability');
    } else permit(context, 'members');
    const member = await TeamMember.findOne({ ...scope(user, teamId), userId, leftAt: null }).session(session);
    if (!member) fail(404, 'Membership not found');
    expectRevision(member, revision);
    if (!selfAvailability) {
      if (sameId(context.team.ownerId, userId)) fail(422, 'Use ownership transfer to change the owner');
      if (!context.access.govern && (!lowRoles.includes(member.role) || member.allow.length || 'allow' in values || 'deny' in values)) {
        fail(403, 'Only an owner or workspace administrator can change this membership');
      }
      const next = { ...member.toObject(), ...values };
      checkRole(context, next);
      if (permissionsConflict(next)) fail(422, 'A permission cannot be both allowed and denied');
    }
    const changes = difference(member, values);
    member.set({ ...values, revision: member.revision + 1 });
    await member.save({ session });
    const entry = await audit(user, teamId, selfAvailability ? 'membership.availability' : 'membership.updated', {
      targetId: member.userId, changes, administrative: !selfAvailability,
    }, session);
    if (['role', 'allow', 'deny', 'expiresAt'].some((key) => key in changes)) {
      effects.push({ teamId, recipients: [userId], key: entry._id,
        type: 'team_membership', title: `Your team access changed in ${context.team.name}` });
    }
    return { revision: member.revision };
  }, { teamId });
}

export function setMemberRoles(identity, teamId, { members, role }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    permit(context, 'members');
    const changes = [];
    for (const input of members) {
      const member = await TeamMember.findOne({ ...scope(user, teamId), userId: input.userId, ...currentMember() }).session(session);
      if (!member) fail(409, 'One or more selected memberships ended');
      if (!canManageMember(context, member)) fail(403, 'You cannot change one or more of these members');
      expectRevision(member, input.revision);
      checkRole(context, { ...member.toObject(), role });
      if (member.role !== role) {
        changes.push({ userId: member.userId, before: member.role, after: role });
        await member.set({ role, revision: member.revision + 1 }).save({ session });
      }
    }
    if (changes.length) {
      const entry = await audit(user, teamId, 'membership.roles_updated', { changes, administrative: true }, session);
      effects.push({ teamId, recipients: changes.map((change) => change.userId), key: entry._id,
        type: 'team_membership', title: `Your team role changed in ${context.team.name}` });
    }
    return { changed: changes.length };
  }, { teamId });
}

export function depart(identity, teamId, { userIds, destinationId, workload, replacementId, note }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    const self = userIds.length === 1 && sameId(userIds[0], user.userId);
    if (self) {
      permit(context, 'joined');
      if (context.team.deletedAt) fail(404, 'Team not found');
    } else permit(context, 'members');
    if (userIds.some((id) => sameId(id, context.team.ownerId))) fail(409, 'Transfer ownership before removing the owner');
    const source = scope(user, teamId);
    const roster = await TeamMember.find({ ...source, userId: { $in: userIds }, leftAt: null }).session(session);
    if (roster.length !== userIds.length) fail(409, 'One or more selected memberships already ended');
    if (!self && !context.access.govern && roster.some((m) => !lowRoles.includes(m.role) || m.allow.length)) {
      fail(403, 'Only a team owner or workspace administrator can remove privileged members');
    }
    if (replacementId) {
      if (userIds.some((id) => sameId(id, replacementId))) fail(422, 'Choose a replacement who is staying on the team');
      await eligibleMember(user, teamId, replacementId, session);
    }
    const work = { ...source, deletedAt: null, assigneeId: { $in: userIds }, status: { $ne: 'completed' } };
    const goals = { ...source, ownerId: { $in: userIds }, $expr: { $lt: ['$current', '$target'] } };
    const projects = { ...source, kind: 'project', leadId: { $in: userIds } };
    const openTasks = await TeamTask.countDocuments(work).session(session);
    const openGoals = await TeamGoal.countDocuments(goals).session(session);
    const projectLeads = await TeamLink.countDocuments(projects).session(session);
    const hasWork = openTasks || openGoals || projectLeads;
    if (hasWork && workload === 'keep') fail(409, 'Choose how to hand off open work', { openTasks, openGoals, projectLeads });
    if (hasWork && !self && !context.access.assign && !context.access.govern) permit(context, 'assign');
    if (self && replacementId && !context.access.assign) permit(context, 'assign');
    if (openTasks) await TeamTask.updateMany(work, { $set: { assigneeId: replacementId || null }, $inc: { revision: 1 } }, { session });
    if (openGoals) await TeamGoal.updateMany(goals, { $set: { ownerId: replacementId || null }, $inc: { revision: 1 } }, { session });
    if (projectLeads) await TeamLink.updateMany(projects, { $set: { leadId: replacementId || null }, $inc: { revision: 1 } }, { session });
    if (destinationId) {
      if (sameId(destinationId, teamId)) fail(422, 'Choose a different destination team');
      const destination = await Team.findOneAndUpdate({ _id: destinationId, tenantId: user.tenantId },
        { $inc: { mutationSerial: 1 } }, { session, timestamps: false });
      const next = await teamContext(user, destinationId, session, destination);
      permit(next, 'members');
      for (const member of roster) {
        await activePerson(user, member.userId, session);
        if (await TeamMember.exists({ ...scope(user, destinationId), userId: member.userId, ...currentMember() }).session(session)) continue;
        const data = { role: member.kind === 'guest' || member.kind === 'external' ? 'guest' : 'member', kind: member.kind, expiresAt: member.expiresAt };
        checkRole(next, data);
        await upsertMember(user, next, member.userId, data, session);
      }
      await resolvePending(user, destinationId, userIds, 'accepted', session);
      await audit(user, destinationId, 'membership.transferred_in', { changes: { userIds, sourceId: teamId }, administrative: true }, session);
    }
    await TeamMember.updateMany({ ...source, userId: { $in: userIds } }, { $set: { leftAt: new Date() }, $inc: { revision: 1 } }, { session });
    await resolvePending(user, teamId, userIds, 'revoked', session);
    const entry = await audit(user, teamId, self ? 'membership.resigned' : destinationId ? 'membership.transferred' : 'membership.removed', {
      changes: { userIds, destinationId, workload, replacementId, openTasks, openGoals, projectLeads, note }, administrative: true,
    }, session);
    effects.push({ teamId, recipients: userIds, key: entry._id,
      type: 'team_membership', title: destinationId ? 'Your team membership was transferred' : `Your membership in ${context.team.name} ended`,
      link: destinationId ? `/teams/${destinationId}` : '/teams' });
    if (replacementId && hasWork) {
      effects.push({ teamId, recipients: [replacementId], key: entry._id,
        type: 'team_assignment', preference: 'assignments', title: `Open work was handed off to you in ${context.team.name}`, link: `/teams/${teamId}?tab=work` });
    }
    return { removed: roster.length, openTasks, openGoals, projectLeads };
  }, { teamId });
}

export function transferOwnership(identity, teamId, { userId, revision }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    permit(context, 'govern');
    if (context.team.deletedAt) fail(409, 'Recover the team before transferring ownership');
    const { team } = context;
    expectRevision(team, revision);
    if (sameId(team.ownerId, userId)) fail(422, 'Choose a new owner');
    const member = await eligibleMember(user, teamId, userId, session);
    if (member.kind !== 'regular' || member.expiresAt) fail(422, 'An owner must be a permanent regular member');
    const before = team.ownerId;
    team.set({ ownerId: userId, revision: team.revision + 1 });
    await team.save({ session });
    const entry = await audit(user, teamId, 'team.ownership_transferred', {
      changes: { before, after: userId }, administrative: true,
    }, session);
    effects.push({ teamId, recipients: [before, userId], key: entry._id,
      type: 'team_membership', title: `Ownership changed in ${team.name}` });
    return { revision: team.revision };
  }, { teamId });
}

export function editPolicy(identity, teamId, { revision, allow, deny, customRoles }) {
  return atomic(identity, async ({ user, context, session }) => {
    permit(context, 'govern');
    if (context.team.deletedAt || context.team.status === 'archived') fail(409, 'Restore the team before changing permissions');
    const { team } = context;
    expectRevision(team, revision);
    if (permissionsConflict({ allow, deny })) fail(422, 'A permission cannot be both allowed and denied');
    const keys = new Set(defaultTeamRoles.map((r) => r.key));
    const names = new Set(defaultTeamRoles.map((r) => r.name.toLowerCase()));
    for (const role of customRoles) {
      if (keys.has(role.key) || names.has(role.name.toLowerCase()) || !role.permissions.every((p) => teamPermissions.includes(p))) {
        fail(422, 'Custom roles must have unique keys and names');
      }
      keys.add(role.key);
      names.add(role.name.toLowerCase());
    }
    const deleted = team.roles.filter((r) => !keys.has(r.key)).map((r) => r.key);
    if (deleted.length && (await TeamMember.exists({ ...scope(user, teamId), leftAt: null, role: { $in: deleted } }).session(session)
      || await TeamAdmission.exists({ ...scope(user, teamId), status: 'pending', expiresAt: { $gt: new Date() }, 'proposedMember.role': { $in: deleted } }).session(session))) {
      fail(409, 'Reassign memberships and revoke pending invitations before removing an in-use role');
    }
    const data = { allow, deny, roles: customRoles };
    const changes = difference(team, data);
    team.set({ ...data, revision: team.revision + 1 });
    await team.save({ session });
    await audit(user, teamId, 'team.permissions_updated', { changes, administrative: true }, session);
    return { revision: team.revision };
  }, { teamId });
}
