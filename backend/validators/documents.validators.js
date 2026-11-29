import Joi from 'joi';
import { DOC_VISIBILITY } from '../models/DocItem.model.js';
import { LINK_DAYS } from '../models/DocShareLink.model.js';

const objectId = Joi.string().hex().length(24);
const name = Joi.string().trim().min(1).max(200).pattern(/^[^\\/]+$/).messages({ 'string.pattern.base': 'Names can’t contain / or \\.' });
const tags = Joi.array().items(Joi.string().trim().max(40)).max(20);

export const folderSchema = Joi.object({
  name: name.required(),
  description: Joi.string().trim().max(1000).allow(''),
  parentId: objectId.allow(null),
  visibility: Joi.string().valid(...DOC_VISIBILITY),
  tags,
});

export const updateSchema = Joi.object({
  name,
  description: Joi.string().trim().max(1000).allow(''),
  parentId: objectId.allow(null),
  visibility: Joi.string().valid(...DOC_VISIBILITY),
  tags,
}).min(1);

export const derivedSchema = Joi.object({
  version: Joi.number().integer().min(1),
  pages: Joi.number().integer().min(0).max(100000),
  text: Joi.string().max(200000).allow(''),
  thumbnail: Joi.string().max(300000).allow(null),
}).min(1);

export const copySchema = Joi.object({ parentId: objectId.allow(null) });

/** Upload details travel in the query string; the body is the file itself. */
export const uploadQuery = Joi.object({
  fileName: Joi.string().trim().min(1).max(255).required(),
  name: name,
  parentId: objectId.allow('', null),
  visibility: Joi.string().valid(...DOC_VISIBILITY),
  note: Joi.string().trim().max(300).allow(''),
  tags: Joi.string().max(900).allow(''), // comma-separated
});

export const accessSchema = Joi.object({
  entries: Joi.array()
    .items(Joi.object({ userId: objectId.required(), role: Joi.string().valid('viewer', 'editor').required() }))
    .unique('userId')
    .max(200)
    .required(),
});

export const linkSchema = Joi.object({
  days: Joi.number().valid(...LINK_DAYS).required(),
  password: Joi.string().min(6).max(100).allow('', null),
});

export const linkPasswordSchema = Joi.object({ password: Joi.string().max(100).allow('', null) });
