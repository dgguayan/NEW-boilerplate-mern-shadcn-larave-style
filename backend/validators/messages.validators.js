import Joi from 'joi';
import { REPORT_REASONS } from '../models/MessageReport.model.js';

const id = Joi.string().hex().length(24);
const clientId = Joi.string().pattern(/^[A-Za-z0-9_-]{8,48}$/).message('clientId must be 8–48 letters, digits, - or _');

export const conversationSchema = Joi.alternatives().try(
  Joi.object({ type: Joi.string().valid('direct').required(), userId: id.required() }),
  Joi.object({
    type: Joi.string().valid('group').required(),
    name: Joi.string().trim().min(1).max(80).required(),
    memberIds: Joi.array().items(id).min(1).max(255).required(),
  })
);

export const renameSchema = Joi.object({ name: Joi.string().trim().min(1).max(80).required() });

export const settingsSchema = Joi.object({
  pinned: Joi.boolean(),
  archived: Joi.boolean(),
  mute: Joi.string().valid('off', '1h', '8h', '1w', 'always'),
}).or('pinned', 'archived', 'mute');

export const membersSchema = Joi.object({ userIds: Joi.array().items(id).min(1).max(255).required() });
export const roleSchema = Joi.object({ role: Joi.string().valid('admin', 'member').required() });

export const sendSchema = Joi.object({
  clientId: clientId.required(),
  // Length is checked after clean-up in the service; this only stops oversized bodies early.
  text: Joi.string().allow('').max(8000).default(''),
  replyToId: id,
  uploadIds: Joi.array().items(id).max(10).default([]),
});

export const editSchema = Joi.object({ text: Joi.string().allow('').max(8000).required() });
export const readSchema = Joi.object({ seq: Joi.number().integer().min(0).required() });
export const reactionSchema = Joi.object({ emoji: Joi.string().max(32).required() });
export const forwardSchema = Joi.object({
  clientId: clientId.required(),
  conversationIds: Joi.array().items(id).min(1).max(10).required(),
});
export const linksSchema = Joi.object({ fileIds: Joi.array().items(id).min(1).max(100).required() });

export const prefsSchema = Joi.object({
  sounds: Joi.boolean(),
  inApp: Joi.boolean(),
  browser: Joi.boolean(),
  previews: Joi.boolean(),
  showOnline: Joi.boolean(),
}).min(1);

export const reportSchema = Joi.object({
  reason: Joi.string().valid(...REPORT_REASONS).required(),
  note: Joi.string().trim().allow('').max(1000),
});
export const resolveSchema = Joi.object({ action: Joi.string().valid('dismiss', 'remove').required() });

export const listQuery = Joi.object({
  before: Joi.number().integer().min(0),
  after: Joi.number().integer().min(0),
  around: Joi.number().integer().min(0),
  limit: Joi.number().integer().min(1).max(100),
}).oxor('before', 'after', 'around');

export const searchQuery = Joi.object({ q: Joi.string().trim().max(100).allow(''), conversationId: id });
