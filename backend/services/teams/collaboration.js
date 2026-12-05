import CalendarEvent from '../../models/CalendarEvent.model.js';
import Conversation from '../../models/Conversation.model.js';
import ConversationMember from '../../models/ConversationMember.model.js';
import DocItem from '../../models/DocItem.model.js';
import Project from '../../models/Project.model.js';
import User from '../../models/User.model.js';
import { TeamLink, TeamPost, TeamTask } from '../../models/Team.model.js';
import { accessFilter as eventFilter, createEvent } from '../calendar.service.js';
import { findVisible, findLinkableItems, viewDocumentLinks } from '../documents.service.js';
import { access as conversationAccess } from '../messaging.service.js';
import { expectRevision, fail, permit, sameId, scope, teamContext } from './access.js';
import { atomic, audit, difference, escapeRegex, insert, pageOf } from './core.js';
import { eligibleMember } from './membership.js';
import { projectFilter } from './work.js';

export async function posts(user, teamId, { parentId, kind, ...input }) {
  const context = await teamContext(user, teamId);
  permit(context, 'viewCollaboration');
  const filter = { ...scope(user, teamId), deletedAt: null };
  if (parentId && !await TeamPost.exists({ ...filter, _id: parentId, kind: 'discussion' })) fail(404, 'Discussion not found');
  return pageOf(TeamPost, { ...filter, parentId: parentId || null, ...(kind && { kind }) }, input,
    parentId ? { createdAt: 1, _id: 1 } : { pinned: -1, createdAt: -1, _id: -1 });
}

export async function postDetail(user, teamId, id) {
  const context = await teamContext(user, teamId);
  permit(context, 'viewCollaboration');
  const post = await TeamPost.findOne({ ...scope(user, teamId), _id: id, deletedAt: null, parentId: null }).lean();
  if (!post) fail(404, 'Post not found');
  return post;
}

export function savePost(identity, teamId, id, { revision, ...data }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    permit(context, 'viewCollaboration');
    const filter = { ...scope(user, teamId), deletedAt: null };
    const old = id && await TeamPost.findOne({ ...filter, _id: id }).session(session);
    if (id && !old) fail(404, 'Post not found');
    if (old) {
      expectRevision(old, revision);
      if (!sameId(old.createdBy, user.userId)) permit(context, 'moderate');
    }
    const kind = old?.kind || data.kind;
    if (!old || !context.access.moderate) permit(context, kind === 'announcement' ? 'announce' : 'collaborate');
    if (data.pinned && !context.access.moderate) permit(context, kind === 'announcement' ? 'announce' : 'moderate');
    if (kind === 'comment' && !old) {
      if (!data.parentId || !await TeamPost.exists({ ...filter, _id: data.parentId, kind: 'discussion' }).session(session)) {
        fail(422, 'Choose a discussion to reply to');
      }
    } else if (data.parentId) fail(422, 'Only replies can have a parent discussion');
    for (const mention of data.mentions || []) await eligibleMember(user, teamId, mention, session);
    const changes = old ? difference(old, data) : data;
    const newMentions = (data.mentions || []).filter((id) => !old?.mentions.some((older) => sameId(older, id)));
    const post = old
      ? await old.set({ ...data, revision: old.revision + 1 }).save({ session })
      : await insert(TeamPost, { ...data, ...scope(user, teamId), createdBy: user.userId, authorName: user.name }, session);
    const entry = await audit(user, teamId, `post.${old ? 'updated' : 'created'}`, {
      targetId: post._id, changes: { kind, fields: Object.keys(changes) },
    }, session);
    const link = `/teams/${teamId}?tab=collaboration&post=${post.parentId || post._id}`;
    if (newMentions.length) effects.push({
      teamId, recipients: newMentions, type: 'team_mention', key: `mention:${entry._id}`,
      preference: 'mentions', permission: 'viewCollaboration', title: `You were mentioned in ${context.team.name}`, link,
    });
    if (!old && kind === 'announcement') effects.push({
      teamId, audience: 'members', exclude: newMentions, type: 'team_announcement', key: `announcement:${entry._id}`,
      preference: 'announcements', title: `New announcement in ${context.team.name}`, link,
    });
    return { id: post._id, revision: post.revision };
  }, { teamId });
}

export function removePost(identity, teamId, id, { revision }) {
  return atomic(identity, async ({ user, context, session }) => {
    permit(context, 'viewCollaboration');
    const post = await TeamPost.findOne({ ...scope(user, teamId), _id: id, deletedAt: null }).session(session);
    if (!post) fail(404, 'Post not found');
    expectRevision(post, revision);
    if (!context.access.moderate) {
      if (!sameId(post.createdBy, user.userId)) permit(context, 'moderate');
      permit(context, post.kind === 'announcement' ? 'announce' : 'collaborate');
    }
    post.set({ deletedAt: new Date(), revision: post.revision + 1 });
    await post.save({ session });
    await audit(user, teamId, 'post.removed', { targetId: id, changes: { kind: post.kind } }, session);
    return {};
  }, { teamId });
}

async function linkedTarget(user, kind, id) {
  try {
    if (kind === 'project') {
      const record = await Project.findOne({ ...projectFilter(user), _id: id }).select('title status dueDate completedAt').lean();
      return record && { ...record, href: `/projects?project=${id}` };
    }
    if (kind === 'event') {
      const record = await CalendarEvent.findOne({ ...(await eventFilter(user)), _id: id }).select('title status start end').lean();
      return record && { ...record, href: `/calendar?event=${id}` };
    }
    if (kind === 'document') {
      const doc = await findVisible(user, id);
      return { title: doc.name, href: doc.kind === 'folder' ? `/documents?folder=${id}` : `/documents?doc=${id}` };
    }
    const { conversation, member } = await conversationAccess(user, id);
    return conversation.type === 'group' && member.leftSeq == null
      ? { title: conversation.name, href: `/messages/${id}` }
      : null;
  } catch (err) {
    if ([403, 404, 410].includes(err.status)) return null;
    throw err;
  }
}

export async function links(user, teamId, input) {
  const context = await teamContext(user, teamId);
  permit(context, input.kind === 'project' && context.access.viewWork ? 'viewWork' : 'viewResources');
  const result = await pageOf(TeamLink, { ...scope(user, teamId), ...(input.kind && { kind: input.kind }) }, input,
    { pinned: -1, createdAt: -1, _id: -1 });
  const ids = (kind) => result.items.filter((link) => link.kind === kind).map((link) => link.targetId);
  const projectIds = ids('project');
  const eventIds = ids('event');
  const groupIds = ids('conversation');
  const [leads, documents, projects, events, groupMemberships] = await Promise.all([
    User.find({ tenantId: user.tenantId, _id: { $in: result.items.map((link) => link.leadId).filter(Boolean) } }).select('name').lean(),
    viewDocumentLinks(user, ids('document')),
    projectIds.length ? Project.find({ ...projectFilter(user), _id: { $in: projectIds } }).select('title status dueDate completedAt').lean() : [],
    eventIds.length ? CalendarEvent.find({ ...(await eventFilter(user)), _id: { $in: eventIds } }).select('title status start end').lean() : [],
    groupIds.length ? ConversationMember.find({
      tenantId: user.tenantId, userId: user.userId, leftSeq: null, conversationId: { $in: groupIds },
    }).distinct('conversationId') : [],
  ]);
  const groups = groupMemberships.length ? await Conversation.find({
    tenantId: user.tenantId, type: 'group', _id: { $in: groupMemberships },
  }).select('name').lean() : [];
  const index = (items, format) => new Map(items.map((item) => [String(item._id), format(item)]));
  const targets = {
    document: index(documents, (doc) => ({ title: doc.name,
      href: doc.kind === 'folder' ? `/documents?folder=${doc._id}` : `/documents?doc=${doc._id}` })),
    project: index(projects, (project) => ({ ...project, href: `/projects?project=${project._id}` })),
    event: index(events, (event) => ({ ...event, href: `/calendar?event=${event._id}` })),
    conversation: index(groups, (group) => ({ title: group.name, href: `/messages/${group._id}` })),
  };
  const leadNames = new Map(leads.map((lead) => [String(lead._id), lead.name]));
  return { ...result, items: result.items.map((link) => {
    if (link.kind === 'resource') return { ...link, href: link.url };
    const target = targets[link.kind]?.get(String(link.targetId));
    if (target) {
      const { documentGrantOwner, ...visibleLink } = link;
      return { ...visibleLink, ...target, _id: link._id, leadName: leadNames.get(String(link.leadId)) };
    }
    return context.access.resources ? {
      _id: link._id, revision: link.revision, kind: link.kind, pinned: link.pinned, unavailable: true,
    } : null;
  }).filter(Boolean) };
}

export async function linkOptions(user, teamId, { kind, q }) {
  const context = await teamContext(user, teamId);
  permit(context, 'resources');
  const search = { $regex: escapeRegex(q), $options: 'i' };
  if (kind === 'project') return Project.find({ ...projectFilter(user), title: search }).select('title').sort({ title: 1 }).limit(25).lean();
  if (kind === 'event') return CalendarEvent.find({ ...(await eventFilter(user)), title: search, seriesId: null }).select('title start')
    .sort({ start: -1 }).limit(25).lean();
  if (kind === 'document') return findLinkableItems({ user, name: search });
  const ids = await ConversationMember.find({ tenantId: user.tenantId, userId: user.userId, leftSeq: null }).distinct('conversationId');
  return (await Conversation.find({ tenantId: user.tenantId, _id: { $in: ids }, type: 'group', name: search }).select('name')
    .sort({ name: 1 }).limit(25).lean()).map((group) => ({ _id: group._id, title: group.name }));
}

export function saveLink(identity, teamId, id, { revision, ...data }) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    if (!id || 'pinned' in data || 'grantsDocumentView' in data) permit(context, 'resources');
    const filter = scope(user, teamId);
    if (data.targetId && !await linkedTarget(user, data.kind, data.targetId)) fail(422, 'Choose a record you can access in this workspace');
    const old = id && await TeamLink.findOne({ ...filter, _id: id }).session(session);
    if (id && !old) fail(404, 'Link not found');
    if (old) expectRevision(old, revision);
    if ('grantsDocumentView' in data) {
      const kind = old?.kind || data.kind;
      const targetId = old?.targetId || data.targetId;
      if (kind !== 'document') fail(422, 'Team sharing applies to linked documents');
      if (data.grantsDocumentView) {
        const mine = await DocItem.exists({ tenantId: user.tenantId, _id: targetId, ownerId: user.userId, kind: 'file', deleted: false }).session(session);
        if (!mine) fail(403, 'Only the owner of a file can share it with the team');
        data.documentGrantOwner = user.userId;
      } else data.documentGrantOwner = null;
    }
    if ('leadId' in data) {
      permit(context, 'assign');
      if ((old?.kind || data.kind) !== 'project') fail(422, 'Only project links can have a team lead');
      if (old && !await linkedTarget(user, old.kind, old.targetId)) fail(404, 'Project not found');
      if (data.leadId) await eligibleMember(user, teamId, data.leadId, session);
    }
    const link = old
      ? await old.set({ ...data, revision: old.revision + 1 }).save({ session })
      : await insert(TeamLink, { ...filter, ...data, createdBy: user.userId }, session);
    const entry = await audit(user, teamId, old ? 'resource.updated' : 'resource.linked', {
      targetId: link._id, changes: { kind: link.kind, fields: Object.keys(data), ...('leadId' in data && { leadId: data.leadId }) },
      administrative: link.kind !== 'resource',
    }, session);
    if (data.leadId) effects.push({
      teamId, recipients: [data.leadId], preference: 'assignments', key: entry._id, type: 'team_assignment',
      title: `You are a project lead in ${context.team.name}`, link: `/teams/${teamId}?tab=work`,
    });
    return { id: link._id, revision: link.revision };
  }, { teamId });
}

export function removeLink(identity, teamId, id, { revision }) {
  return atomic(identity, async ({ user, context, session }) => {
    permit(context, 'resources');
    const filter = scope(user, teamId);
    const link = await TeamLink.findOne({ ...filter, _id: id }).session(session);
    if (!link) fail(404, 'Link not found');
    expectRevision(link, revision);
    if (link.kind === 'project' && await TeamTask.exists({ ...filter, deletedAt: null, projectId: link.targetId }).session(session)) {
      fail(409, 'Clear this project from its team tasks before unlinking it');
    }
    await link.deleteOne({ session });
    await audit(user, teamId, 'resource.unlinked', { targetId: id, changes: { kind: link.kind }, administrative: true }, session);
    return {};
  }, { teamId });
}

export function scheduleMeeting(identity, teamId, data) {
  return atomic(identity, async ({ user, context, session, effects }) => {
    permit(context, 'resources');
    const { event } = await createEvent({ user, data, teamScope: { teamId: context.team._id, session } });
    const link = await insert(TeamLink, { ...scope(user, teamId), kind: 'event', targetId: event._id, createdBy: user.userId }, session);
    const entry = await audit(user, teamId, 'meeting.scheduled', { targetId: link._id, changes: { start: event.start, end: event.end } }, session);
    effects.push({ teamId, audience: 'members', preference: 'meetings', permission: 'viewResources', key: entry._id,
      type: 'team_meeting', link: `/calendar?event=${event._id}`, title: `A meeting was scheduled in ${context.team.name}` });
    return { id: link._id, eventId: event._id };
  }, { teamId });
}
