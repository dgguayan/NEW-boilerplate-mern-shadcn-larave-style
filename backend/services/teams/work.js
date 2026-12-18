import Project from '../../models/Project.model.js';
import User from '../../models/User.model.js';
import { Team, TeamActivity, TeamGoal, TeamLink, TeamMember, TeamTask } from '../../models/Team.model.js';
import { allowedTeamRecipients, capabilities, currentMember, expectRevision, fail, oid, permit, sameId, scope, teamContext, workspaceAdmin } from './access.js';
import { atomic, audit, difference, escapeRegex, insert, pageOf } from './core.js';
import { teamNotice } from './delivery.js';
import { eligibleMember } from './membership.js';

export const projectFilter = (user) => ({
  tenantId: user.tenantId, deleted: false, ...(user.role === 'user' && { createdBy: user.userId }),
});

/** Ids of the live teams whose work this viewer may see: every team for admins, else owned or joined teams that grant `viewWork`. */
export async function visibleWorkTeamIds(user, now = new Date()) {
  const filter = { tenantId: user.tenantId };
  const admin = workspaceAdmin(user);
  const memberships = admin ? [] : await TeamMember.find({ ...filter, userId: user.userId, ...currentMember(now) }).select('teamId role kind allow deny').lean();
  const byTeam = new Map(memberships.map((member) => [String(member.teamId), member]));
  const teams = await Team.find({
    ...filter, deletedAt: null,
    ...(!admin && { $or: [{ ownerId: user.userId }, { _id: { $in: memberships.map((member) => member.teamId) } }] }),
  }).select('ownerId status roles allow deny').lean();
  return teams.filter((team) => capabilities(user, team, byTeam.get(String(team._id))).viewWork).map((team) => team._id);
}

export async function linkedProjectOptions(user, teamId, { q }) {
  const context = await teamContext(user, teamId);
  permit(context, 'viewWork');
  return TeamLink.aggregate([
    { $match: { ...scope(user, oid(teamId)), kind: 'project' } },
    { $lookup: {
      from: Project.collection.name, localField: 'targetId', foreignField: '_id', as: 'project',
      pipeline: [
        { $match: { ...projectFilter(user), title: { $regex: escapeRegex(q), $options: 'i' } } },
        { $project: { title: 1 } },
      ],
    } },
    { $unwind: '$project' }, { $replaceWith: '$project' }, { $sort: { title: 1, _id: 1 } }, { $limit: 25 },
  ]);
}

// The conditions only a link from Reports asks for, counted as `teamTasks` counts them (see reports/datasets/work.js).
function reportFilter({ priority, open, overdue, unassigned, status, ...input }) {
  const out = [];
  if (priority) out.push({ priority });
  if (open) out.push({ status: { $ne: 'completed' } });
  if (unassigned) out.push({ assigneeId: null });
  const late = { status: { $ne: 'completed' }, dueAt: { $ne: null, $lt: new Date() } };
  // The page's own Overdue choice replaces its status; a figure can be both (blocked and overdue).
  if (overdue !== undefined) out.push(overdue ? late : { $nor: [late] }, ...(status ? [{ status }] : []));
  for (const [name, field] of [['created', 'createdAt'], ['due', 'dueAt'], ['completed', 'completedAt']]) {
    const from = input[`${name}From`];
    const before = input[`${name}Before`];
    if (from || before) out.push({ [field]: { $ne: null, ...(from && { $gte: from }), ...(before && { $lt: before }) } });
    // A reopened task keeps the day it was once completed.
    if (field === 'completedAt' && (from || before)) out.push({ status: 'completed' });
  }
  return out;
}

export async function workPage(user, teamId, input) {
  const context = await teamContext(user, teamId);
  permit(context, 'viewWork');
  const filter = { ...scope(user, teamId), deletedAt: null, ...(input.status && { status: input.status }) };
  if (input.q) filter.title = { $regex: escapeRegex(input.q), $options: 'i' };
  if (input.mine) filter.assigneeId = user.userId;
  // A report link names one assignee. An account that isn’t in this workspace (or is gone) is not filtered on; the page says so.
  let assigneeUnknown = false;
  if (input.assignee) {
    if (await User.exists({ _id: input.assignee, tenantId: user.tenantId })) filter.assigneeId = input.assignee;
    else assigneeUnknown = true;
  }
  if (input.filter === 'overdue') {
    filter.status = { $ne: 'completed' };
    filter.dueAt = { $ne: null, $lt: new Date() };
  }
  if (input.filter === 'unassigned') filter.assigneeId = null;
  const also = reportFilter(input);
  if (also.length) filter.$and = also;
  const result = await pageOf(TeamTask, filter, input,
    input.sort === 'due' ? { dueAt: 1, _id: 1 } : { updatedAt: -1, _id: -1 });
  const [accounts, projects, assignments] = await Promise.all([
    User.find({ tenantId: user.tenantId, _id: { $in: result.items.map((t) => t.assigneeId).filter(Boolean) } })
      .select('name isActive').lean(),
    Project.find({ ...projectFilter(user), _id: { $in: result.items.map((t) => t.projectId).filter(Boolean) } }).select('title').lean(),
    TeamMember.find({ ...scope(user, teamId), ...currentMember(), userId: { $in: result.items.map((t) => t.assigneeId).filter(Boolean) } })
      .select('userId').lean(),
  ]);
  const people = new Map(accounts.map((p) => [String(p._id), p]));
  const projectNames = new Map(projects.map((p) => [String(p._id), p.title]));
  const assigned = new Set(assignments.map((m) => String(m.userId)));
  return { ...result, ...(assigneeUnknown && { assigneeUnknown }), items: result.items.map((task) => ({
    ...task,
    projectId: projectNames.has(String(task.projectId)) ? task.projectId : null,
    projectName: projectNames.get(String(task.projectId)),
    assigneeName: people.get(String(task.assigneeId))?.name,
    assigneeAvailable: Boolean(people.get(String(task.assigneeId))?.isActive && assigned.has(String(task.assigneeId))),
    canProgress: context.access.joined && sameId(user.userId, task.assigneeId) && context.team.status !== 'archived' && !context.team.deletedAt,
  })) };
}

export function saveTask(identity, teamId, id, { revision, ...values }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    const filter = scope(user, teamId);
    permit(context, 'viewWork');
    const old = id && await TeamTask.findOne({ ...filter, _id: id, deletedAt: null }).session(session);
    if (id && !old) fail(404, 'Task not found');
    const ownProgress = old && context.access.joined && sameId(old.assigneeId, user.userId)
      && Object.keys(values).every((key) => key === 'status') && Object.hasOwn(values, 'status')
      && !context.team.deletedAt && context.team.status !== 'archived';
    if (!ownProgress) permit(context, 'work');
    if (old) expectRevision(old, revision);
    const reassigning = 'assigneeId' in values && String(values.assigneeId ?? '') !== String(old?.assigneeId ?? '');
    if (reassigning) {
      permit(context, 'assign');
      if (values.assigneeId) await eligibleMember(user, teamId, values.assigneeId, session);
    }
    if (values.projectId && !sameId(old?.projectId, values.projectId)) {
      if (!await TeamLink.exists({ ...filter, kind: 'project', targetId: values.projectId }).session(session)
        || !await Project.exists({ ...projectFilter(user), _id: values.projectId }).session(session)) fail(422, 'Choose a project linked to this team that you can view');
    }
    if ('status' in values && values.status !== old?.status) {
      values.completedAt = values.status === 'completed' ? new Date() : null;
      values.completedBy = values.completedAt ? user.userId : null;
    }
    const { projectId, ...logValues } = values;
    const changes = old ? difference(old, logValues) : logValues;
    const task = old
      ? await old.set({ ...values, revision: old.revision + 1 }).save({ session })
      : await insert(TeamTask, { ...values, ...filter, createdBy: user.userId }, session);
    const transition = values.completedAt ? 'task.completed' : old && changes.status?.before === 'completed' ? 'task.reopened' : null;
    const entry = await audit(user, teamId, transition || (old ? 'task.updated' : 'task.created'), { targetId: task._id, changes }, session);
    if (task.assigneeId && (reassigning || values.dueAt)) {
      effects.push({ teamId, recipients: [task.assigneeId], key: entry._id,
        type: 'team_assignment', preference: 'assignments', title: reassigning ? 'A team task was assigned to you' : 'A team task deadline changed',
        link: `/teams/${teamId}?tab=work` });
    }
    return { id: task._id, revision: task.revision };
  }, { teamId });
}

export async function goalPage(user, teamId, input) {
  const context = await teamContext(user, teamId);
  permit(context, 'viewWork');
  const result = await pageOf(TeamGoal, scope(user, teamId), input, { dueAt: 1, _id: 1 });
  const people = await User.find({ tenantId: user.tenantId, _id: { $in: result.items.map((g) => g.ownerId).filter(Boolean) } })
    .select('name').lean();
  const lookup = new Map(people.map((p) => [String(p._id), p.name]));
  return { ...result, items: result.items.map((g) => ({ ...g, ownerName: lookup.get(String(g.ownerId)) })) };
}

export function saveGoal(identity, teamId, id, { revision, ...values }) {
  return atomic(identity, async ({ user, context, session }) => {
    permit(context, 'work');
    const filter = scope(user, teamId);
    const old = id && await TeamGoal.findOne({ ...filter, _id: id }).session(session);
    if (id && !old) fail(404, 'Goal not found');
    if (old) expectRevision(old, revision);
    if (String(values.ownerId ?? '') !== String(old?.ownerId ?? '') && 'ownerId' in values) {
      permit(context, 'assign');
      if (values.ownerId) await eligibleMember(user, teamId, values.ownerId, session);
    }
    const changes = old ? difference(old, values) : values;
    const goal = old
      ? await old.set({ ...values, revision: old.revision + 1 }).save({ session })
      : await insert(TeamGoal, { ...values, ...filter }, session);
    await audit(user, teamId, old ? 'goal.updated' : 'goal.created', { targetId: goal._id, changes }, session);
    return { id: goal._id, revision: goal.revision };
  }, { teamId });
}

export function removeWork(identity, teamId, id, kind, { revision }) {
  return atomic(identity, async ({ user, context, session }) => {
    permit(context, 'work');
    const Model = kind === 'task' ? TeamTask : TeamGoal;
    const item = await Model.findOne({ ...scope(user, teamId), _id: id, ...(kind === 'task' && { deletedAt: null }) }).session(session);
    if (!item) fail(404, 'Work item not found');
    expectRevision(item, revision);
    if (kind === 'task') await item.set({ deletedAt: new Date(), revision: item.revision + 1 }).save({ session });
    else await item.deleteOne({ session });
    await audit(user, teamId, `${kind}.deleted`, {
      targetId: item._id, changes: { title: item.title, status: item.status, ...(item.completedAt && { completedAt: item.completedAt }) },
    }, session);
    return {};
  }, { teamId });
}

const DAY = 86_400_000;
const dateOnly = (date) => date.toISOString().slice(0, 10);

export async function overview(user, teamId, { from, to, snapshot } = {}) {
  const context = await teamContext(user, teamId);
  permit(context, from || to ? 'reportRead' : 'internal');
  const now = new Date();
  const today = new Date(dateOnly(now));
  const end = to ? new Date(+to + DAY) : new Date(+today + DAY);
  const start = from || new Date(+end - 30 * DAY);
  if (!(end > start) || end - start > 366 * DAY) fail(422, 'Choose a range of up to 366 days with the start on or before the end');
  const previousStart = new Date(+start - (end - start));
  const filter = scope(user, oid(teamId));
  const pending = { $ne: 'completed' };
  const liveTasks = { ...filter, deletedAt: null };
  const reporting = context.access.reportRead && !snapshot;
  const [totals, memberTotals, overdue, projectLinks, goals, stats, historic, roster] = await Promise.all([
    context.access.viewWork ? TeamTask.aggregate([{ $match: liveTasks }, { $group: { _id: '$status', count: { $sum: 1 } } }]) : [],
    context.access.viewMembers ? TeamMember.aggregate([
      { $match: { ...filter, ...currentMember(now) } },
      { $lookup: { from: User.collection.name, localField: 'userId', foreignField: '_id', as: 'account', pipeline: [
        { $match: { tenantId: user.tenantId, isActive: true } }, { $project: { _id: 1 } },
      ] } }, { $match: { 'account.0': { $exists: true } } },
      { $group: { _id: { role: '$role', availability: '$availability' }, count: { $sum: 1 } } },
    ]) : [],
    context.access.viewWork ? TeamTask.countDocuments({ ...liveTasks, status: pending, dueAt: { $ne: null, $lt: now } }) : null,
    context.access.viewResources ? TeamLink.find({ ...filter, kind: 'project' }).distinct('targetId') : [],
    context.access.viewWork ? TeamGoal.aggregate([{ $match: filter }, { $group: { _id: '$kind', total: { $sum: 1 },
      reached: { $sum: { $cond: [{ $gte: ['$current', '$target'] }, 1, 0] } } } }]) : [],
    reporting ? TeamTask.aggregate([
      { $match: filter },
      { $facet: {
        workload: [
          { $match: { deletedAt: null, status: pending } },
          { $group: { _id: '$assigneeId', open: { $sum: 1 },
            blocked: { $sum: { $cond: [{ $eq: ['$status', 'blocked'] }, 1, 0] } },
            overdue: { $sum: { $cond: [{ $and: [{ $ne: ['$status', 'completed'] }, { $ne: ['$dueAt', null] }, { $lt: ['$dueAt', now] }] }, 1, 0] } },
          } },
          { $sort: { open: -1, _id: 1 } },
        ],
        cohort: [
          { $match: { createdAt: { $gte: start, $lt: end } } },
          { $lookup: { from: TeamActivity.collection.name, localField: '_id', foreignField: 'targetId', as: 'statusHistory', pipeline: [
            { $match: { ...filter, action: { $in: ['task.completed', 'task.reopened'] }, createdAt: { $lt: end } } },
            { $sort: { createdAt: -1, _id: -1 } }, { $limit: 1 }, { $project: { action: 1 } },
          ] } },
          { $group: { _id: null, total: { $sum: 1 }, completed: { $sum: { $cond: [
            { $eq: [{ $arrayElemAt: ['$statusHistory.action', 0] }, 'task.completed'] }, 1, 0,
          ] } } } },
        ],
      } },
    ]) : [],
    reporting ? TeamActivity.aggregate([
      { $match: { ...filter, action: 'task.completed', createdAt: { $gte: previousStart, $lt: end } } },
      { $facet: {
        daily: [
          { $match: { createdAt: { $gte: start } } },
          { $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d' } }, count: { $sum: 1 } } },
        ],
        previous: [{ $match: { createdAt: { $lt: start } } }, { $count: 'count' }],
        members: [
          { $match: { createdAt: { $gte: start } } },
          { $group: { _id: '$actorId', count: { $sum: 1 } } },
        ],
      } },
    ]) : [],
    reporting ? TeamMember.find({ ...filter, ...currentMember(now) }).select('userId availability').lean() : [],
  ]);
  const projects = await Project.aggregate([
    { $match: { ...projectFilter(user), _id: { $in: projectLinks } } },
    { $group: { _id: { status: '$status', completed: { $ne: [{ $ifNull: ['$completedAt', null] }, null] } }, count: { $sum: 1 } } },
  ]);
  const tasks = Object.fromEntries(totals.map((t) => [t._id, t.count]));
  const report = stats[0];
  if (report) {
    const history = historic[0];
    const workload = new Map(report.workload.map((w) => [String(w._id), { ...w, completed: 0 }]));
    for (const row of history.members) {
      const key = String(row._id);
      const entry = workload.get(key) || { _id: row._id, open: 0, overdue: 0, blocked: 0 };
      workload.set(key, { ...entry, completed: row.count });
    }
    const memberIds = [...new Set([...roster.map((m) => String(m.userId)), ...[...workload.values()].flatMap((w) => w._id ? [String(w._id)] : [])])];
    const people = await User.find({ tenantId: user.tenantId, _id: { $in: memberIds } }).select('name isActive').lean();
    const accounts = new Map(people.map((p) => [String(p._id), p]));
    const availability = new Map(roster.map((m) => [String(m.userId), m.availability]));
    for (const id of memberIds) if (!workload.has(id) && accounts.get(id)?.isActive) workload.set(id, { _id: id, open: 0, completed: 0, overdue: 0, blocked: 0 });
    report.workload = [...workload.values()].map((w) => ({
      ...w, name: w._id ? accounts.get(String(w._id))?.name || 'Former account' : 'Unassigned',
      availability: accounts.get(String(w._id))?.isActive ? availability.get(String(w._id)) : undefined,
    }));
    const counts = new Map(history.daily.map((day) => [day._id, day.count]));
    report.daily = Array.from({ length: (end - start) / DAY }, (_, index) => {
      const date = dateOnly(new Date(+start + index * DAY));
      return { date, completed: counts.get(date) || 0 };
    });
    report.previous = history.previous[0]?.count || 0;
    report.cohort = report.cohort[0] || { total: 0, completed: 0 };
    report.from = dateOnly(start);
    report.to = dateOnly(new Date(+end - DAY));
  }
  return {
    tasks, overdue, memberTotals, goals, projects, report,
    people: memberTotals.reduce((sum, row) => sum + row.count, 0),
    leaders: memberTotals.filter((row) => row._id.role === 'leader').reduce((sum, row) => sum + row.count, 0),
  };
}

export async function sendTeamReminders(now = new Date()) {
  const horizon = new Date(+now + DAY);
  const cursor = TeamTask.find({ deletedAt: null, status: { $in: ['todo', 'in_progress', 'blocked'] }, dueAt: { $gt: now, $lte: horizon }, assigneeId: { $ne: null } })
    .select('tenantId teamId assigneeId dueAt').lean().cursor({ batchSize: 100 });
  for await (const task of cursor) {
    const user = { tenantId: task.tenantId };
    const [team, allowed] = await Promise.all([
      Team.exists({ _id: task.teamId, tenantId: task.tenantId, deletedAt: null, status: 'active' }),
      allowedTeamRecipients(task.tenantId, task.teamId, [task.assigneeId], 'viewWork'),
    ]);
    if (team && allowed.has(String(task.assigneeId))) await teamNotice({
      user, teamId: task.teamId, recipients: [task.assigneeId], type: 'team_reminder', preference: 'reminders',
      key: `deadline:${task._id}:${task.dueAt.toISOString()}`, title: 'A team task is due within 24 hours', link: `/teams/${task.teamId}?tab=work`,
    });
  }
}
