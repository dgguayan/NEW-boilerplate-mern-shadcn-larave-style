import Joi from 'joi';
import { IANAZone } from 'luxon';
import { teamPermissions } from '../services/teams/access.js';

// Building blocks for the team routes' request schemas; the routes compose them per endpoint.
export const object = (shape) => Joi.object(shape);
export const id = Joi.string().hex().length(24).lowercase();
export const requiredId = id.required();
export const revision = Joi.number().integer().min(0).required();
export const text = (max) => Joi.string().trim().max(max).allow('');
export const name = (max) => Joi.string().trim().min(1).max(max);
export const search = text(120);
export const short = text(500);
export const date = Joi.date().iso().allow(null);
export const boolean = Joi.boolean();
export const sequence = (schema, max = 25) => Joi.array().items(schema).unique().max(max);
export const permissions = sequence(Joi.string().valid(...teamPermissions));
export const paging = { page: Joi.number().integer().min(1).max(100000).default(1), limit: Joi.number().integer().min(1).max(100).default(24) };
export const url = Joi.string().trim().max(2000).uri({ scheme: ['https', 'http'], allowRelative: false });
export const visibility = Joi.string().valid('public', 'private', 'restricted');
export const status = Joi.string().valid('active', 'inactive', 'archived');
export const kind = Joi.string().valid('department', 'team');
export const role = Joi.string().pattern(/^[a-z][a-z0-9_-]{0,39}$/);
export const memberKind = Joi.string().valid('regular', 'temporary', 'guest', 'external');
export const availability = Joi.string().valid('available', 'limited', 'unavailable');
export const taskStatus = Joi.string().valid('todo', 'in_progress', 'blocked', 'completed');
export const postKinds = Joi.string().valid('announcement', 'discussion', 'note');
export const linkKind = Joi.string().valid('project', 'event', 'document', 'conversation');
export const day = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).custom((value, helpers) => {
  const parsed = new Date(value);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value ? parsed : helpers.error('date.format', { format: 'YYYY-MM-DD' });
});
export const profile = {
  name: name(100), description: text(1600), category: text(80), imageUrl: url.allow(''),
  color: Joi.string().pattern(/^#[0-9a-fA-F]{6}$/), visibility, kind, parentId: id.allow(null),
};
export const membership = { role, kind: memberKind, expiresAt: date, responsibilities: short };
export const task = {
  title: name(160), description: text(1800), status: taskStatus, priority: Joi.string().valid('low', 'medium', 'high', 'critical'),
  assigneeId: id.allow(null), projectId: id.allow(null), dueAt: date,
};
export const post = { title: text(160), body: name(2000), pinned: boolean, mentions: sequence(id) };
export const goal = {
  title: name(160), description: text(1600), kind: Joi.string().valid('goal', 'milestone', 'kpi'),
  current: Joi.number().min(0).max(1e12), target: Joi.number().greater(0).max(1e12),
  unit: text(30), dueAt: date, ownerId: id.allow(null),
};
export const boundedLookup = object({ q: search.min(2).required() });

// Meeting times are checked against real IANA zones.
export const timeZone = Joi.string().max(80)
  .custom((value, helpers) => IANAZone.isValidZone(value) ? value : helpers.message({ custom: 'Choose a valid time zone' }));
