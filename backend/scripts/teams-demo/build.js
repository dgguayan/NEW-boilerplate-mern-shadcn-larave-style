import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Project from '../../models/Project.model.js';
import {
  Team, TeamActivity, TeamGoal, TeamLink, TeamMember, TeamPreference, TeamTask,
} from '../../models/Team.model.js';
import { people, departments, streams, streamSettings, pickupHardening } from './scenario.js';
import { addCollaboration, addInbox } from './collaboration.js';

export const seedTag = 'teams-showcase';
export const keyFor = (tenantId, model, key) => new mongoose.Types.ObjectId(
  crypto.createHash('sha256').update(`${seedTag}:${tenantId}:${model}:${key}`).digest('hex').slice(0, 24),
);
const DAY = 86_400_000;

function fixture(anchor, tenantId) {
  const details = new Map();
  const blobs = new Map();
  const at = (day, hour = 9, minute = 0) => new Date(+anchor + day * DAY + hour * 3_600_000 + minute * 60_000);
  const id = (model, key) => keyFor(tenantId, model.modelName, key);
  function put(model, key, values, day, hour, minute) {
    const name = model.collection.name;
    if (!details.has(name)) details.set(name, { model, rows: new Map() });
    const rows = details.get(name).rows;
    if (rows.has(key)) throw new Error(`Duplicate fixture key ${name}/${key}`);
    const timestamp = at(day, hour, minute);
    const record = {
      _id: id(model, key), tenantId,
      ...(model.schema.path('createdAt') && { createdAt: timestamp }),
      ...(model.schema.path('updatedAt') && { updatedAt: timestamp }),
      ...values,
    };
    rows.set(key, record);
    return record;
  }
  const data = (model, key) => {
    const record = details.get(model.collection.name)?.rows.get(key);
    if (!record) throw new Error(`Unknown fixture key ${model.modelName}/${key}`);
    return record;
  };
  const addBlob = (key, blob) => {
    if (blobs.has(key)) throw new Error(`Duplicate document file ${key}`);
    const fileId = keyFor(tenantId, 'documents.files', key);
    blobs.set(key, { ...blob, fileId, chunkId: keyFor(tenantId, 'documents.chunks', key) });
    return fileId;
  };
  return { tenantId, details, blobs, at, put, data, id, addBlob };
}

function statusFor(settings) {
  if (settings.archived) return 'archived';
  return settings.inactive ? 'inactive' : 'active';
}

function assignExistingUsers(accounts) {
  const managers = accounts.filter(({ role }) => role === 'manager');
  const members = accounts.filter(({ role }) => role === 'user');
  const admin = accounts.find(({ role }) => role === 'admin') || accounts.find(({ role }) => role === 'superadmin') || accounts[0];
  const supervisor = accounts.find(({ role }) => role === 'superadmin') || admin;
  const manager = managers[0] || admin;
  const deputy = managers[1] || manager;
  const member = members[0] || accounts[0];
  const collaborator = members[1] || member;
  const cast = { nia: admin, elena: manager, priya: deputy, noemi: deputy, mateo: member, ren: collaborator,
    tessa: collaborator, quinn: collaborator, iris: collaborator, samira: member, rhea: admin, ava: admin,
    maren: manager, amina: deputy, imani: admin, nolan: supervisor, hazel: admin, cedric: supervisor,
    enzo: manager, sofia: admin, noah: admin, bea: manager, leon: supervisor, rui: admin, mika: deputy, jules: manager,
    remy: manager, lia: member, rowan: collaborator, faye: collaborator, inez: member, lina: member,
  };
  return Object.fromEntries(people.map((key, index) => [key, cast[key] || accounts[index % accounts.length]]));
}

export function buildDemo({ anchor, tenantId, accounts }) {
  const f = fixture(anchor, tenantId);
  const { at, put, data } = f;
  const assignedUsers = assignExistingUsers(accounts);
  const user = (key) => assignedUsers[key];
  const team = (key) => data(Team, key);
  const roster = new Map();
  const membership = (key, accountId) => roster.get(`${key}:${accountId}`);
  const reserved = { bridge: 'ren', search: 'mateo', lifecycle: 'mateo' };
  let activityCount = 0;
  const audit = (teamKey, actor, action, targetId, changes, day, hour = 10, administrative = false) => put(
    TeamActivity, `${teamKey}:${++activityCount}`, {
      teamId: team(teamKey)._id, actorId: user(actor)._id, actorName: user(actor).name,
      action, targetId, changes, administrative,
    }, day, hour,
  );
  const addTeam = (key, { name, department, owner, description, kind, parent, settings = {}, since = -145 }) => {
    const color = departments.find(([id]) => id === department)?.[3];
    const entry = put(Team, key, {
      name, nameKey: name.toLowerCase(), description, color, imageUrl: `/teams-demo/${department}.svg`,
      category: departments.find(([id]) => id === department)?.[1], kind,
      parentId: parent ? team(parent)._id : null, ownerId: user(owner)._id,
      visibility: settings.private ? 'private' : settings.public ? 'public' : 'restricted',
      status: statusFor(settings), previousStatus: settings.archived ? 'active' : undefined,
      deletedAt: settings.trashed ? at(-8) : null,
      roles: key === 'system' ? [{
        key: 'accessibility-reviewer', name: 'Accessibility reviewer',
        permissions: ['viewMembers', 'viewResources', 'viewCollaboration', 'viewWork', 'collaborate', 'reports'],
      }] : [],
      ...(key === 'system' && { deny: ['announce'] }),
    }, since, 8);
    audit(key, key === 'platform' ? 'elena' : owner, 'team.created', entry._id, { name, visibility: entry.visibility, parentId: entry.parentId }, since, 8);
    if (settings.archived) {
      audit(key, owner, 'team.archive', entry._id, { before: { status: 'active' }, after: { status: 'archived' } },
        settings.trashed ? -12 : -32, 9, true);
    }
    if (settings.inactive) audit(key, owner, 'team.inactive', entry._id, { before: { status: 'active' }, after: { status: 'inactive' } }, -16, 9, true);
    if (settings.trashed) audit(key, owner, 'team.trash', entry._id, { deletedAt: at(-8) }, -8, 9, true);
    return entry;
  };
  const addMember = (key, person, role, options = {}) => {
    const { since = -135, kind = 'regular', availability = 'available', expires, left, allow, deny, remit } = options;
    const account = user(person);
    if (role === 'member' && !left && reserved[key] && String(account._id) === String(user(reserved[key])._id)) return;
    const identity = `${key}:${account._id}`;
    const existing = roster.get(identity);
    if (existing) {
      if (role === 'leader' && existing.role === 'manager') existing.role = 'leader';
      if (existing.role === 'member' && options.allow?.length) {
        Object.assign(existing, { role, allow, deny, responsibilities: remit });
      }
      if (existing.role === 'member' && kind === 'external') {
        Object.assign(existing, { role, kind, responsibilities: 'Reviews specialist deliverables within the agreed scope.' });
      }
      return existing;
    }
    const record = put(TeamMember, identity, {
      teamId: team(key)._id, userId: account._id, role, kind, availability, expiresAt: expires ? at(expires) : null,
      leftAt: left ? at(left) : null, joinedAt: at(since), allow, deny,
      responsibilities: remit || (role === 'leader'
        ? 'Owns delivery decisions, work reviews, and escalations for this team.'
        : role === 'assistant' ? 'Coordinates coverage, decision notes, and stakeholder follow-up.'
          : kind === 'external' ? 'Reviews specialist deliverables within the agreed scope.'
            : kind === 'guest' ? 'Observes pilot readiness and reads approved materials.'
              : 'Contributes subject-matter expertise and records handoff evidence.'),
    }, since);
    audit(key, person === 'inez' ? 'elena' : person, 'membership.joined', account._id,
      { role: role === 'accessibility-reviewer' ? 'member' : role, kind }, since, 10);
    roster.set(identity, record);
    return record;
  };

  for (const [key, name, owner, , description, roster] of departments) {
    addTeam(key, { name, department: key, owner, description, kind: 'department', since: -160,
      settings: { private: ['finance', 'people'].includes(key), public: ['engineering', 'design', 'marketing', 'content', 'operations'].includes(key) } });
    addMember(key, owner, 'leader');
    roster.forEach((person, index) => addMember(key, person, index === 0 ? 'manager' : index === 1 ? 'assistant' : 'member', { since: -139 + index }));
  }

  for (const [key, name, dept, owner, lead, assistant, roster, title, description, topics] of streams) {
    const settings = streamSettings[key] || {};
    addTeam(key, { name, department: dept, owner, description, kind: 'team', parent: dept, settings });
    const assignees = [...new Set([lead, assistant, owner])];
    addMember(key, owner, 'manager', { since: -144 });
    addMember(key, lead, settings.noLeader ? 'member' : 'leader', { since: -143,
      ...(key === 'platform' && { availability: 'limited', remit: `Covers incident review mornings. Escalate after-hours pages to ${user('owen').name}.` }) });
    addMember(key, assistant, 'assistant', { since: -142,
      ...(key === 'storefront' && { availability: 'unavailable', remit: `On scheduled leave. ${user('mateo').name} covers checkout sign-off this week.` }),
      ...(key === 'support' && { left: -4, remit: `Transferred to Partner Enablement. ${user('rhea').name} accepted the open support tasks.` }),
    });
    for (const [index, person] of roster.entries()) {
      if (key === 'enablement' && person === 'quinn') {
        addMember(key, person, 'member', { since: -4, remit: 'Transferred from Support Readiness to run pilot readiness evidence.' });
      } else if (key === 'bridge' && person === 'mateo') {
        addMember(key, person, 'member', { since: -127, deny: ['collaborate'], allow: ['reports'],
          remit: 'Reads pilot work and performance. Discussion posts are handled by named council delegates.' });
      } else if (key === 'testing' && person === 'rowan') addMember(key, person, 'guest', { kind: 'guest', since: -15 });
      else if (person === 'iris') addMember(key, person, 'guest', { kind: 'external', since: -45 });
      else if (person === 'faye') addMember(key, person, 'member', { kind: 'temporary',
        since: key === 'help' ? -35 : -115, expires: key === 'help' ? 24 : -48 });
      else if (person === 'inez') addMember(key, person, 'member', { since: -131, left: -37,
        availability: 'unavailable', remit: 'Handed off retirement evidence before leaving Meridian Works.' });
      else addMember(key, person, 'member', { since: -139 + index });
    }
    if (key === 'system') addMember(key, 'samira', 'accessibility-reviewer', { since: -70, allow: ['announce'],
      remit: 'Can review reports and contribute notes. The team-level announcement restriction takes precedence.' });
    if (['storefront', 'platform', 'bridge'].includes(key)) addMember(key, 'nia', 'member', {
      since: -22, remit: 'Reviews demo governance and access behavior alongside delivery leads.',
    });
    const historicalTitle = `${title} pilot`;
    buildProject(f, audit, user, { key, dept, owner, lead, assigned: [lead, assistant, owner], title: historicalTitle,
      description, topics: topics.slice(0, 5), historical: true, settings });
    buildProject(f, audit, user, { key, dept, owner, lead, assigned: key === 'support' ? ['rhea', 'kai', 'noemi'] : assignees,
      title, description, topics, settings });
    addGoals(f, audit, user, { key, owner, lead, topics, settings });
  }

  addTeam('new-pod', { name: 'North Region Rollout Pod', department: 'operations', owner: 'noemi', parent: 'operations', since: -1,
    description: 'New setup space for a future regional pilot. Staffing, deliverables, and project intake are awaiting approval.' });
  addTeam('event-archive', { name: 'Spring Partner Roadshow', department: 'marketing', owner: 'maren', parent: 'marketing', since: -107,
    settings: { archived: true, trashed: true }, description: 'A completed event crew moved to trash after handoff. Recover it to review its retained notes.' });
  addMember('event-archive', 'maren', 'manager', { since: -106 });
  addMember('event-archive', 'rui', 'leader', { since: -105 });

  audit('support', 'noemi', 'membership.transferred', user('quinn')._id,
    { userIds: [user('quinn')._id], destinationId: team('enablement')._id, workload: 'reassign', replacementId: user('rhea')._id,
      openTasks: 2, note: 'The incoming coordinator joined retailer readiness. The existing support lead kept the open work.' }, -4, 11, true);
  audit('enablement', 'noemi', 'membership.transferred_in', user('quinn')._id,
    { userIds: [user('quinn')._id], sourceId: team('support')._id }, -4, 11, true);
  audit('system', 'ava', 'membership.updated', user('samira')._id,
    { role: { before: 'member', after: 'accessibility-reviewer' }, allow: { before: [], after: ['announce'] } }, -7, 13, true);
  audit('system', 'ava', 'team.permissions_updated', team('system')._id,
    { deny: { before: [], after: ['announce'] } }, -6, 13, true);
  audit('platform', 'elena', 'team.ownership_transferred', team('platform')._id,
    { before: user('elena')._id, after: user('priya')._id }, -18, 11, true);
  audit('storefront', 'tessa', 'membership.availability', user('tessa')._id,
    { availability: { before: 'available', after: 'unavailable' } }, -3);

  const bridgeProject = data(Project, 'bridge:current');
  for (const [key, owner, lead] of [['storefront', 'elena', 'mateo'], ['testing', 'nolan', 'remy'], ['launch', 'maren', 'sofia']]) {
    const link = put(TeamLink, `${key}:cross-project`, {
      teamId: team(key)._id, kind: 'project', targetId: bridgeProject._id, leadId: user(lead)._id,
      pinned: key === 'storefront', createdBy: user(owner)._id,
    }, -28);
    audit(key, owner, 'resource.linked', link._id, { kind: 'project', projectId: bridgeProject._id, leadId: user(lead)._id }, -28, 10, true);
  }

  addPickupHardening(f, audit, user);

  for (const [person, pin, stars] of [
    ['nia', ['storefront', 'platform', 'bridge'], ['system', 'new-pod', 'close']],
    ['elena', ['storefront', 'engineering'], ['platform', 'integrations']],
    ['mateo', ['storefront', 'bridge'], ['system', 'testing']],
    ['iris', ['system'], ['system']],
  ]) {
    for (const key of new Set([...pin, ...stars])) {
      const preferenceKey = `${user(person)._id}:${key}`;
      if (f.details.get(TeamPreference.collection.name)?.rows.has(preferenceKey)) continue;
      put(TeamPreference, preferenceKey, { teamId: team(key)._id, userId: user(person)._id,
        favorite: stars.includes(key), pinned: pin.includes(key),
        ...(person === 'iris' && { announcements: false, assignments: false }),
        ...(person === 'mateo' && key === 'bridge' && { meetings: false }),
      }, -10);
    }
  }

  const helpers = { ...f, user, team, audit, membership };
  addCollaboration(helpers);
  addInbox(helpers);
  return f;
}

const categories = {
  engineering: 'development', design: 'design', marketing: 'marketing', seo: 'marketing', content: 'marketing',
  qa: 'infrastructure', people: 'research', finance: 'infrastructure', operations: 'infrastructure',
};
const phaseNames = {
  todo: 'Queued for the next review.',
  in_progress: 'Work is underway. Post review evidence in the team discussion.',
  blocked: 'On hold until the named review or upstream evidence is available.',
  completed: 'Review evidence was recorded and the handoff accepted.',
};

function addPickupHardening({ at, put, data }, audit, user) {
  const team = data(Team, 'storefront');
  const project = put(Project, 'storefront:hardening', {
    title: 'Peak-season pickup reliability', code: 'MDW-PUP-HARDENING', client: 'Tamarind Retail Cooperative',
    description: 'Reduce checkout errors and confirm morning-shift coverage before enabling pickup at the remaining pilot stores.',
    category: 'development', status: 'active', priority: 'high', budget: 39_500, spent: 24_600,
    createdBy: user('elena')._id, updatedBy: user('elena')._id, startDate: at(-45), dueDate: at(19, 17), updatedAt: at(-1, 15),
  }, -46);
  const link = put(TeamLink, 'storefront:hardening', {
    teamId: team._id, kind: 'project', targetId: project._id, leadId: user('mateo')._id, createdBy: user('elena')._id,
  }, -46, 10);
  audit('storefront', 'elena', 'resource.linked', link._id, { kind: 'project', projectId: project._id }, -46, 10, true);
  pickupHardening.forEach(([title, person, status, priority, description], index) => {
    const created = -42 + index;
    const done = status === 'completed' ? -32 + index * 4 : null;
    const task = put(TeamTask, `storefront:hardening:${index}`, {
      teamId: team._id, projectId: project._id, title, description, status, priority, createdBy: user('elena')._id,
      assigneeId: person ? user(person)._id : null, dueAt: at(done === null ? index % 3 === 0 ? -3 : index + 2 : done + 2, 17),
      completedAt: done === null ? null : at(done, 14), completedBy: done === null ? null : user(person)._id,
      updatedAt: at(done ?? -1, 14),
    }, created, 11);
    audit('storefront', 'elena', 'task.created', task._id, { title, projectId: project._id, assigneeId: task.assigneeId }, created);
    if (done !== null) audit('storefront', person, 'task.completed', task._id, { status: { before: 'in_progress', after: 'completed' } }, done, 14);
    else if (status !== 'todo') audit('storefront', person || 'elena', 'task.updated', task._id,
      { status: { before: 'todo', after: status } }, -1, 14);
  });
}

function buildProject({ at, put, data }, audit, account, { key, dept, owner, lead, assigned, title, description, topics, historical, settings }) {
  const team = data(Team, key);
  const id = `${key}:${historical ? 'pilot' : 'current'}`;
  const wave = settings.wave || 'steady';
  const complete = historical || wave === 'completed';
  const old = historical || settings.archived;
  const created = historical ? -126 : old ? -77 : -56;
  const due = historical ? -81 : old ? -35 : wave === 'delayed' ? -6 : complete ? -8 : 25;
  const finished = historical ? -83 : old ? -35 : complete ? -11 : null;
  const budget = 18_000 + (parseInt(String(team._id).slice(-4), 16) % 17) * 2150;
  const project = put(Project, id, {
    title, code: `MDW-${key.toUpperCase()}-${historical ? 'PILOT' : 'DELIVERY'}`, description,
    category: categories[dept], client: ['people', 'finance'].includes(dept) ? 'Meridian Works' : 'Tamarind Retail Cooperative',
    status: old ? 'archived' : settings.inactive ? 'inactive' : 'active',
    priority: wave === 'delayed' || key === 'bridge' ? 'high' : 'medium',
    budget, spent: Math.round(budget * (complete ? 0.94 : wave === 'delayed' ? 1.05 : 0.62)),
    startDate: at(created + 1), dueDate: at(due, 17),
    completedAt: finished === null ? null : at(finished, 16),
    createdBy: account(owner)._id, updatedBy: account(lead)._id,
    updatedAt: at(finished ?? -2, 16),
  }, created, 9);
  const link = put(TeamLink, `${id}:link`, {
    teamId: team._id, kind: 'project', targetId: project._id, leadId: account(lead)._id, createdBy: account(owner)._id,
    pinned: !historical && ['storefront', 'bridge', 'platform'].includes(key),
  }, created, 10);
  audit(key, owner, 'resource.linked', link._id, { kind: 'project', projectId: project._id, leadId: account(lead)._id }, created, 10, true);

  for (const [index, topic] of topics.entries()) {
    const statuses = wave === 'delayed'
      ? ['completed', 'blocked', 'in_progress', 'blocked', 'todo', 'in_progress', 'blocked', 'todo']
      : ['completed', 'completed', 'completed', 'in_progress', 'blocked', 'todo', 'in_progress', 'todo'];
    const status = complete ? 'completed' : statuses[index];
    const cancelled = key === 'launch' && !historical && index === 7;
    const unassigned = !complete && index === 7 && !cancelled;
    const overloaded = wave === 'load' && status !== 'completed';
    const assignee = unassigned ? null : overloaded ? (key === 'bridge' ? 'enzo' : 'mateo') : assigned[index % assigned.length];
    const start = historical ? -122 + index * 5 : old ? -73 + index * 3 : -49 + index * 3;
    const delivered = status === 'completed'
      ? historical ? -114 + index * 6 : old ? -70 + index * 4 : wave === 'growing' ? -16 + index * 2 : -35 + index * 4
      : null;
    const deadline = complete ? delivered + 3 : index % 3 === 1 ? -8 + index : 4 + index;
    const traffic = key === 'platform' && index === 3 ? 'Waiting for the carrier’s sandbox maintenance to end.'
      : key === 'storefront' && index === 4 ? 'Blocked on contrast token approval from Design Systems.'
        : cancelled ? 'Canceled when the launch briefing absorbed the standalone check-in.' : phaseNames[status];
    const task = put(TeamTask, `${id}:${index}`, {
      teamId: team._id, projectId: project._id, title: historical ? `Pilot · ${topic}` : topic,
      description: `${description} ${traffic}`, createdBy: account(lead)._id,
      assigneeId: assignee ? account(assignee)._id : null, dueAt: at(deadline, 17),
      status, priority: ['high', 'critical', 'medium', 'high', 'medium', 'low', 'medium', 'low'][index],
      completedAt: delivered === null ? null : at(delivered, 15), completedBy: delivered === null ? null : account(assignee || lead)._id,
      deletedAt: cancelled ? at(-3, 12) : null,
      updatedAt: at(delivered ?? (cancelled ? -3 : -2), 15),
    }, start, 11);
    const transferred = !historical && ((key === 'support' && [3, 6].includes(index)) || (key === 'storefront' && index === 3));
    if (transferred && key === 'support') task.assigneeId = account('rhea')._id;
    const previous = transferred ? account(key === 'support' ? 'quinn' : 'tessa')._id : task.assigneeId;
    audit(key, lead, 'task.created', task._id, { title: task.title, projectId: project._id, assigneeId: previous, status: 'todo' }, start, 11);
    if (delivered !== null) {
      audit(key, assignee || lead, 'task.completed', task._id, { status: { before: 'in_progress', after: 'completed' }, completedBy: task.completedBy }, delivered, 15);
    } else if (transferred) {
      audit(key, owner, 'task.updated', task._id, { assigneeId: { before: previous, after: task.assigneeId },
        reason: key === 'support' ? 'Membership transfer handoff' : 'Temporary leave coverage' }, key === 'support' ? -4 : -3, 12);
    } else if (cancelled) {
      audit(key, owner, 'task.deleted', task._id, { title: task.title, reason: traffic }, -3, 12);
    } else if (status !== 'todo') {
      audit(key, assignee || lead, 'task.updated', task._id, { status: { before: 'todo', after: status }, note: traffic }, -2, 15);
    }
  }
  if (finished !== null) audit(key, owner, 'project.completed', project._id,
    { title, completedAt: project.completedAt, spent: project.spent }, finished, 16);
}

function addGoals({ at, put, data }, audit, user, { key, owner, lead, topics, settings }) {
  const delayed = settings.wave === 'delayed';
  const date = settings.archived ? -57 : -36;
  const end = settings.archived ? -36 : delayed ? -5 : 20;
  const tasks = topics.map((_, index) => data(TeamTask, `${key}:current:${index}`)).filter((task) => !task.deletedAt);
  const done = tasks.filter((task) => task.status === 'completed').length;
  const metrics = [
    ['goal', 'Deliver the workstream acceptance checklist', 'checks', tasks.length, done],
    ['milestone', `Sign off ${topics[0].toLowerCase()}`, 'sign-offs', 1,
      delayed ? Number(tasks.filter((task) => task.status === 'blocked').length === 0) : Number(tasks[0].status === 'completed')],
    ['kpi', 'Review evidence coverage', '%', 95, Math.round(done / tasks.length * 100)],
  ];
  for (const [kind, title, unit, target, current] of metrics) {
    const entry = put(TeamGoal, `${key}:${kind}`, {
      teamId: data(Team, key)._id, ownerId: user(lead)._id,
      kind, title, target, current, unit, dueAt: at(end, 17),
      description: `Measure ${title.toLowerCase()} against completed work items and recorded reviewer decisions.`,
    }, date);
    audit(key, owner, 'goal.created', entry._id, { title, target, unit, current: 0 }, date, 9);
    audit(key, lead, 'goal.updated', entry._id, { current: { before: 0, after: current } }, settings.archived ? -36 : -3, 10);
  }
}
