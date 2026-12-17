import Joi from 'joi';
import { CLIENT_SOURCES, CLIENT_STATUSES, CLIENT_TIERS, SENTIMENTS } from '../models/Client.model.js';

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
