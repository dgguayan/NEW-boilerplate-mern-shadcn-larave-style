import Joi from 'joi';
import { IANAZone } from 'luxon';
import { INTERVALS, PRESETS } from '../services/reports/range.js';

const day = Joi.string().isoDate();
const range = Joi.alternatives().try(
  Joi.object({ preset: Joi.string().valid(...PRESETS.filter((p) => p !== 'custom')).required() }),
  Joi.object({ from: day.required(), to: day.required() }),
).default({ preset: 'last90' });

export const querySchema = Joi.object({
  dataset: Joi.string().max(60).required(),
  measure: Joi.string().max(60).required(),
  groupBy: Joi.array().items(Joi.string().max(60)).max(2).default([]),
  dateField: Joi.string().max(60),
  interval: Joi.string().valid(...INTERVALS),
  range,
  compare: Joi.string().valid('previous', 'year'),
  filters: Joi.object().pattern(Joi.string().max(40), Joi.alternatives().try(Joi.string().max(100).allow(''), Joi.boolean(), Joi.number())).default({}),
  sort: Joi.string().valid('value', 'label'),
  limit: Joi.number().integer().min(1).max(50),
  zone: Joi.string().max(60).custom((value, helpers) => (IANAZone.isValidZone(value) ? value : helpers.error('any.invalid'))).messages({ 'any.invalid': 'Unknown time zone.' }).default('UTC'),
});

// GET /reports/overview: the Reports URL params, flat.
export const overviewSchema = Joi.object({
  range: Joi.string().valid(...PRESETS),
  from: day,
  to: day,
  compare: Joi.string().valid('previous', 'year'),
  zone: Joi.string().max(60).custom((value, helpers) => (IANAZone.isValidZone(value) ? value : helpers.error('any.invalid'))).messages({ 'any.invalid': 'Unknown time zone.' }).default('UTC'),
  currency: Joi.string().trim().uppercase().pattern(/^[A-Z]{3}$/),
});
