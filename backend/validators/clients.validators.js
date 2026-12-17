import Joi from 'joi';
import {
  ACTIVITY_KINDS, CLIENT_SOURCES, CLIENT_STATUSES, CLIENT_TIERS, CONTACT_ROLES, DEAL_STAGE_LIST, FIELD_TYPES, INVOICE_STATUSES, PAYMENT_METHODS, SENTIMENTS,
} from '../models/Client.model.js';

const id = Joi.string().hex().length(24);
const text = (max) => Joi.string().trim().max(max).allow('', null);
const url = Joi.string().trim().max(300).uri({ scheme: ['http', 'https'] }).allow('', null);

const address = Joi.object({
  line1: text(120), line2: text(120), city: text(80), region: text(80), postalCode: text(20), country: text(80),
});

const fields = {
  legalName: text(160),
  status: Joi.string().valid(...CLIENT_STATUSES),
  tier: Joi.string().valid(...CLIENT_TIERS),
  industry: text(80),
  source: Joi.string().valid(...CLIENT_SOURCES),
  website: url,
  email: Joi.string().trim().email().max(160).allow('', null),
  phone: text(40),
  address,
  color: Joi.string().pattern(/^#[0-9a-fA-F]{6}$/).allow('', null),
  logoUrl: url,
  tags: Joi.array().items(Joi.string().trim().min(1).max(30)).max(20).unique(),
  description: text(2000),
  ownerId: id.allow(null),
  teamId: id.allow(null),
  currency: Joi.string().trim().uppercase().length(3),
  paymentTermsDays: Joi.number().integer().min(0).max(120),
  taxId: text(40),
  custom: Joi.object().max(50),
  sentiment: Joi.string().valid(...SENTIMENTS),
  lastContactAt: Joi.date().iso().allow(null),
};

export const createSchema = Joi.object({
  name: Joi.string().trim().min(1).max(120).required(),
  ...fields,
  ownerId: id,
  teamId: id,
  force: Joi.boolean().default(false),
});

export const updateSchema = Joi.object({ name: Joi.string().trim().min(1).max(120), ...fields }).min(1);

export const prefsSchema = Joi.object({ starred: Joi.boolean(), pinned: Joi.boolean() }).or('starred', 'pinned');

export const viewSchema = Joi.object({
  name: Joi.string().trim().min(1).max(60).required(),
  query: Joi.string().allow('').max(1000).default(''),
});

export const bulkSchema = Joi.object({
  ids: Joi.array().items(id).min(1).max(200).unique().required(),
  ownerId: id,
  status: Joi.string().valid(...CLIENT_STATUSES),
  addTag: Joi.string().trim().min(1).max(30),
  trash: Joi.boolean().valid(true),
}).or('ownerId', 'status', 'addTag', 'trash');

export const listQuery = Joi.object({
  trash: Joi.boolean().default(false),
  q: Joi.string().trim().max(100),
  status: Joi.string().valid(...CLIENT_STATUSES),
  tier: Joi.string().valid(...CLIENT_TIERS),
  ownerId: id,
  tag: Joi.string().trim().max(30),
});

const ACTIVITY_INPUT_KINDS = ['note', 'call', 'email', 'meeting'];
const contactFields = {
  name: Joi.string().trim().min(1).max(120),
  jobTitle: text(120),
  email: Joi.string().trim().email().max(160).allow('', null),
  phone: text(40),
  role: Joi.string().valid(...CONTACT_ROLES),
  isPrimary: Joi.boolean(),
  notes: text(1000),
};
export const contactSchema = Joi.object({ ...contactFields, name: contactFields.name.required() });
export const contactUpdateSchema = Joi.object({ ...contactFields, archived: Joi.boolean() }).min(1);
export const contactQuery = Joi.object({ archived: Joi.boolean().default(false) });

export const activitySchema = Joi.object({
  kind: Joi.string().valid(...ACTIVITY_INPUT_KINDS).default('note'),
  body: Joi.string().trim().min(1).max(5000).required(),
  contactIds: Joi.array().items(id).max(20).unique(),
  mentions: Joi.array().items(id).max(20).unique(),
  occurredAt: Joi.date().iso(),
  pinned: Joi.boolean(),
});
export const activityUpdateSchema = Joi.object({
  kind: Joi.string().valid(...ACTIVITY_INPUT_KINDS),
  body: Joi.string().trim().min(1).max(5000),
  contactIds: Joi.array().items(id).max(20).unique(),
  mentions: Joi.array().items(id).max(20).unique(),
  occurredAt: Joi.date().iso(),
  pinned: Joi.boolean(),
}).min(1);
export const activityQuery = Joi.object({
  page: Joi.number().integer().min(1).max(10000).default(1),
  kind: Joi.string().valid(...ACTIVITY_KINDS),
});

const taskFields = {
  title: Joi.string().trim().min(1).max(200),
  dueAt: Joi.date().iso().allow(null),
  assigneeId: id.allow(null),
  priority: Joi.string().valid('low', 'medium', 'high'),
};
export const taskSchema = Joi.object({ ...taskFields, title: taskFields.title.required() });
export const taskUpdateSchema = Joi.object({ ...taskFields, done: Joi.boolean() }).min(1);
export const taskQuery = Joi.object({ status: Joi.string().valid('open', 'done') });

// ---- Deals and invoices ----
const dealFields = {
  title: Joi.string().trim().min(1).max(200),
  value: Joi.number().min(0).max(1e10),
  currency: Joi.string().trim().uppercase().length(3),
  stage: Joi.string().valid(...DEAL_STAGE_LIST),
  probability: Joi.number().min(0).max(100),
  expectedCloseAt: Joi.date().iso().allow(null),
  ownerId: id.allow(null),
  lostReason: text(300),
  order: Joi.number().min(0).max(1e9),
};
export const dealSchema = Joi.object({ ...dealFields, title: dealFields.title.required() });
export const dealUpdateSchema = Joi.object(dealFields).min(1);
export const dealQuery = Joi.object({ ownerId: id, stage: Joi.string().valid(...DEAL_STAGE_LIST) });

const invoiceItem = Joi.object({
  description: Joi.string().trim().min(1).max(300).required(),
  quantity: Joi.number().greater(0).max(1e7).required(),
  unitPrice: Joi.number().min(0).max(1e9).required(),
  taxRate: Joi.number().min(0).max(100).default(0),
});
const invoiceFields = {
  items: Joi.array().items(invoiceItem).min(1).max(100),
  discount: Joi.number().min(0).max(1e10),
  issueDate: Joi.date().iso(),
  dueDate: Joi.date().iso(),
  currency: Joi.string().trim().uppercase().length(3),
  notes: text(2000),
  projectId: id.allow(null),
};
export const invoiceSchema = Joi.object({ ...invoiceFields, items: invoiceFields.items.required() });
export const invoiceUpdateSchema = Joi.object(invoiceFields).min(1);
export const invoiceQuery = Joi.object({ status: Joi.string().valid(...INVOICE_STATUSES, 'overdue'), clientId: id });
export const paymentSchema = Joi.object({
  amount: Joi.number().greater(0).max(1e10).required(),
  paidAt: Joi.date().iso().default(() => new Date()),
  method: Joi.string().valid(...PAYMENT_METHODS),
  reference: text(120),
});

// ---- Custom fields, import, merge ----
const fieldDefinition = Joi.object({
  key: Joi.string().pattern(/^[a-z][a-z0-9_]{0,39}$/).required().messages({ 'string.pattern.base': "'key' must be lowercase letters, digits and underscores, starting with a letter" }),
  label: Joi.string().trim().min(1).max(60).required(),
  type: Joi.string().valid(...FIELD_TYPES).default('text'),
  options: Joi.array().items(Joi.string().trim().min(1).max(60)).max(50).unique().default([]),
}).custom((value, helpers) => (value.type === 'select' && !value.options.length ? helpers.message('Choose at least one option for a select field') : value));
export const fieldsSchema = Joi.object({ fields: Joi.array().items(fieldDefinition).max(30).unique('key').required() });

// One CSV row: a client without the people ids, plus the owner's email.
export const importRowSchema = Joi.object({
  name: Joi.string().trim().min(1).max(120).required(),
  ...fields,
  owner: Joi.string().trim().max(160),
}).fork(['ownerId', 'teamId', 'lastContactAt'], (s) => s.forbidden());
export const importSchema = Joi.object({
  rows: Joi.array().items(Joi.object().unknown(true)).min(1).max(1000).required(),
  dryRun: Joi.boolean().default(false),
});
export const mergeSchema = Joi.object({ intoId: id.required() });
