import { Router } from 'express';
import Joi from 'joi';
import auth from '../middlewares/auth.middleware.js';
import tenant from '../middlewares/tenant.middleware.js';
import { error as failure, success } from '../utils/apiResponse.js';
import { loadActor } from '../services/teams/access.js';
import * as core from '../services/teams/core.js';
import * as people from '../services/teams/membership.js';
import * as work from '../services/teams/work.js';
import * as share from '../services/teams/collaboration.js';
import {
  object, id, requiredId, revision, text, name, search, short, date, boolean, sequence, permissions, paging, url, visibility, status, kind, role, memberKind, availability, taskStatus, postKinds, linkKind, day, profile, membership, task, post, goal, boundedLookup, timeZone,
} from '../validators/teams.validators.js';

// One edge of a range of days, in the zone the reader chose.
const instant = Joi.date().iso();

const router = Router();
router.use(auth, tenant);

// A malformed id names nothing, so it is "not found", as in the other routers.
for (const [param, message] of [['teamId', 'Team not found'], ['id', 'Not found']]) {
  router.param(param, (req, res, next, value) => {
    if (!/^[0-9a-fA-F]{24}$/.test(value)) return res.status(404).json({ success: false, message });
    req.params[param] = value.toLowerCase();
    next();
  });
}

class ValidationFailed extends Error {
  constructor(details) {
    super('Validation failed');
    this.errors = details.map((detail) => detail.message.replace(/"/g, "'"));
  }
}

function validate(schema, source) {
  const { value, error } = schema.validate(source ?? {}, { abortEarly: false });
  if (error) throw new ValidationFailed(error.details);
  return value;
}

function endpoint(operation, { schema = object({}), write = false, created = false } = {}) {
  return async (req, res, next) => {
    try {
      const params = req.params;
      const data = validate(schema, write ? req.body : req.query);
      const user = write ? req.user : await loadActor(req.user);
      return success(res, await operation(user, params.teamId, data, params.id), 'OK', created ? 201 : 200);
    } catch (error) {
      // Same 422 body as the shared validate middleware: { success, message, errors }.
      if (error instanceof ValidationFailed) return failure(res, error.message, 422, error.errors);
      next(error);
    }
  };
}

const read = (operation, schema) => endpoint(operation, { schema });
const write = (operation, schema, created = false) => endpoint(operation, { schema, write: true, created });
const query = (operation, schema) => read((user, _team, input) => operation(user, input), schema);
const item = (operation) => (user, team, data, id) => operation(user, team, id, data);

router.get('/', query(core.directory, object({
  ...paging, status, kind, category: text(80), q: search, sort: Joi.string().valid('name', 'reverse', 'updated'), trash: boolean, favorites: boolean, pinned: boolean,
})));
router.get('/organization', query(core.organization, object(paging)));
router.get('/organization/options', query(core.lookupOrganizations, object({ q: search, purpose: Joi.string().valid('profile', 'members') })));
router.get('/invitations', query(people.inbox, object(paging)));
router.post('/', write((identity, _team, data) => core.createTeam(identity, data), object({
  ...profile, name: profile.name.required(), visibility: visibility.default('restricted'), color: profile.color.default('#6366f1'),
}), true));
router.get('/:teamId', read(core.detail));
router.patch('/:teamId', write(core.editTeam, object({ ...profile, revision }).min(2)));
router.post('/:teamId/duplicate', write((user, team, data) => core.createTeam(user, data, team), object({
  name: profile.name.required(), parentId: profile.parentId,
}), true));
router.post('/:teamId/lifecycle', write(core.lifecycle, object({
  revision, action: Joi.string().valid('active', 'inactive', 'archive', 'restore', 'trash', 'recover').required(), confirm: boolean,
  name: Joi.when('action', { is: 'recover', then: profile.name, otherwise: Joi.forbidden() }),
})));
router.patch('/:teamId/preferences', write(core.updatePreferences, object({
  favorite: boolean, pinned: boolean, announcements: boolean, mentions: boolean, assignments: boolean, reminders: boolean, meetings: boolean,
}).min(1)));
router.get('/:teamId/activity', read(core.activityPage, object({ ...paging, audit: boolean })));
router.get('/:teamId/overview', read(work.overview, object({ from: day, to: day, snapshot: boolean })));

router.get('/:teamId/members', read(people.members, object({ ...paging, history: boolean, role, q: search })));
router.get('/:teamId/people', read((user, team, data) => people.lookupPeople(user, team, data.q), boundedLookup));
router.post('/:teamId/members', write(people.addMembers, object({
  ...membership, userIds: sequence(id).min(1).required(), note: short, invite: boolean.default(false), days: Joi.number().integer().min(1).max(30).default(7),
  role: role.default('member'), kind: memberKind.default('regular'),
}), true));
router.patch('/:teamId/members/:id', write(item(people.editMember), object({ ...membership, revision, availability, allow: permissions, deny: permissions }).min(2)));
router.put('/:teamId/member-roles', write(people.setMemberRoles, object({
  members: Joi.array().items(object({ userId: requiredId, revision })).unique('userId').min(1).max(25).required(),
  role: role.required(),
})));
router.post('/:teamId/departures', write(people.depart, object({
  userIds: sequence(id).min(1).required(), destinationId: id, replacementId: id, note: short,
  workload: Joi.string().valid('keep', 'unassign', 'reassign').default('keep'),
}).custom((data, helpers) => (data.workload === 'reassign') === Boolean(data.replacementId) ? data : helpers.message({
  custom: 'Provide a replacement only when reassigning open work',
}))));
router.post('/:teamId/ownership', write(people.transferOwnership, object({ userId: requiredId, revision })));
router.put('/:teamId/policy', write(people.editPolicy, object({
  revision, allow: permissions.required(), deny: permissions.required(),
  customRoles: Joi.array().max(25).items(object({ key: role.required(), name: name(60).required(), permissions: permissions.required() })).required(),
})));
router.get('/:teamId/admissions', read(people.admissions, object(paging)));
router.post('/:teamId/enroll', write(people.enroll, object({ note: short }), true));
router.post('/:teamId/admissions/:id', write(item(people.resolveAdmission), object({
  action: Joi.string().valid('accept', 'decline', 'revoke').required(),
})));

router.get('/:teamId/tasks', read(work.workPage, object({
  ...paging, status: taskStatus, mine: boolean, q: search, sort: Joi.string().valid('updated', 'due'),
  filter: Joi.string().valid('overdue', 'unassigned'), assignee: Joi.string().hex().length(24),
  // Sent only by a link from Reports, so the list holds the tasks a figure counted.
  priority: Joi.string().valid('low', 'medium', 'high', 'critical'), open: boolean, overdue: boolean, unassigned: boolean,
  createdFrom: instant, createdBefore: instant, dueFrom: instant, dueBefore: instant, completedFrom: instant, completedBefore: instant,
})));
router.get('/:teamId/project-options', read(work.linkedProjectOptions, boundedLookup));
router.post('/:teamId/tasks', write((user, team, data) => work.saveTask(user, team, null, data), object({ ...task, title: task.title.required() }), true));
router.patch('/:teamId/tasks/:id', write(item(work.saveTask), object({ ...task, revision }).min(2)));
router.delete('/:teamId/tasks/:id', write((user, team, data, id) => work.removeWork(user, team, id, 'task', data), object({ revision })));
router.get('/:teamId/goals', read(work.goalPage, object(paging)));
router.post('/:teamId/goals', write((user, team, data) => work.saveGoal(user, team, null, data), object({
  ...goal, title: goal.title.required(), kind: goal.kind.required(), target: goal.target.required(),
}), true));
router.patch('/:teamId/goals/:id', write(item(work.saveGoal), object({ ...goal, revision }).min(2)));
router.delete('/:teamId/goals/:id', write((user, team, data, id) => work.removeWork(user, team, id, 'goal', data), object({ revision })));

router.get('/:teamId/posts', read(share.posts, object({ ...paging, kind: postKinds, parentId: id })));
router.get('/:teamId/posts/:id', read((user, team, _data, id) => share.postDetail(user, team, id)));
router.post('/:teamId/posts', write((user, team, data) => share.savePost(user, team, null, data), object({
  ...post, kind: postKinds.allow('comment').required(), parentId: id, body: post.body.required(),
  title: Joi.when('kind', { is: 'comment', then: post.title, otherwise: name(160).required() }),
}), true));
router.patch('/:teamId/posts/:id', write(item(share.savePost), object({ ...post, title: name(160), revision }).min(2)));
router.delete('/:teamId/posts/:id', write(item(share.removePost), object({ revision })));
router.get('/:teamId/links', read(share.links, object({ ...paging, kind: linkKind.allow('resource') })));
router.get('/:teamId/link-options', read(share.linkOptions, object({ kind: linkKind.required(), q: search.min(2).required() })));
router.post('/:teamId/links', write((user, team, data) => share.saveLink(user, team, null, data), Joi.alternatives().try(
  object({ kind: linkKind.required(), targetId: requiredId, pinned: boolean,
    grantsDocumentView: Joi.when('kind', { is: 'document', then: boolean, otherwise: Joi.forbidden() }) }),
  object({ kind: Joi.valid('resource').required(), title: name(160).required(), url: url.required(), pinned: boolean }),
), true));
router.patch('/:teamId/links/:id', write(item(share.saveLink), object({ pinned: boolean, leadId: id.allow(null), grantsDocumentView: boolean, revision }).min(2)));
router.delete('/:teamId/links/:id', write(item(share.removeLink), object({ revision })));
router.post('/:teamId/meetings', write(share.scheduleMeeting, object({
  title: name(160).required(), summary: text(300), start: Joi.date().iso().required(),
  end: Joi.date().iso().greater(Joi.ref('start')).required(), virtualUrl: url.allow(''),
  timeZone: timeZone.default('UTC'),
}), true));

export default router;
