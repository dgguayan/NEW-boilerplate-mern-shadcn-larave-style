import Joi from 'joi';
import { IANAZone } from 'luxon';
import { calendarDay, INTERVALS, PRESETS } from '../services/reports/range.js';
import { viewFits } from '../services/reports/views.js';

// A calendar day, handed on as the ten characters people chose and never turned into an instant (that moved it by a day in
// some time zones). The long form an older record or client may still hold is cut to its day.
const day = Joi.string().custom((value, helpers) => calendarDay(value) || helpers.error('string.isoDate'));
const range = Joi.alternatives().try(
  Joi.object({ preset: Joi.string().valid(...PRESETS.filter((p) => p !== 'custom')).required() }),
  Joi.object({ from: day.required(), to: day.required() }),
).default({ preset: 'last90' });

const zone = Joi.string().max(60).custom((value, helpers) => (IANAZone.isValidZone(value) ? value : helpers.error('any.invalid'))).messages({ 'any.invalid': 'Unknown time zone.' });
const filterMap = Joi.object().pattern(Joi.string().max(40), Joi.alternatives().try(Joi.string().max(100).allow(''), Joi.boolean(), Joi.number())).custom((value, helpers) => (Object.keys(value).some((k) => k.startsWith('_')) ? helpers.message('Fields starting with an underscore are reserved.') : value));
const filters = filterMap.default({});
const queryKeys = {
  dataset: Joi.string().max(60).required(),
  measure: Joi.string().max(60).required(),
  groupBy: Joi.array().items(Joi.string().max(60)).max(2).default([]),
  dateField: Joi.string().max(60),
  interval: Joi.string().valid(...INTERVALS),
  range,
  compare: Joi.string().valid('previous', 'year'),
  filters,
  sort: Joi.string().valid('value', 'label'),
  limit: Joi.number().integer().min(1).max(50),
  // How the report is drawn (see services/reports/views.js). Only a known view that belongs to the dataset.
  view: Joi.string().max(60),
};

// Fields starting with an underscore are hidden and built-in only (the overview's "right now" snapshots).
const reserved = (q) => [q.measure, q.dateField, ...(q.groupBy || []), ...Object.keys(q.filters || {})].filter((v) => typeof v === 'string' && v.startsWith('_'));
// The one exception for POST /query: the Overview and Projects tabs ask for the projects dataset "right now" with `_asOf`.
const isNowSnapshot = (q) => q.dataset === 'projects' && q.dateField === '_asOf' && q.range?.preset === 'today';
const noReserved = (allowSnapshot) => (q, helpers) => {
  const hidden = reserved(allowSnapshot && isNowSnapshot(q) ? { ...q, dateField: undefined } : q);
  return hidden.length ? helpers.message('Fields starting with an underscore are reserved.') : q;
};

const fitsView = (q, helpers) => (viewFits(q) ? q : helpers.message('That view doesn’t belong to this report.'));

export const querySchema = Joi.object({ ...queryKeys, zone: zone.default('UTC') }).custom(noReserved(true)).custom(fitsView);

// A saved report's config: the query without a zone (the viewer's zone applies), and no snapshot exception.
// A view is checked against the report it belongs to by the service that stores the config, which also lets a view the
// report already stored through even when it has since been removed.
export const configSchema = Joi.object(queryKeys).custom(noReserved(false));

// GET /reports/overview: the Reports URL params, flat.
export const overviewSchema = Joi.object({
  range: Joi.string().valid(...PRESETS),
  from: day,
  to: day,
  compare: Joi.string().valid('previous', 'year'),
  zone: zone.default('UTC'),
  currency: Joi.string().trim().uppercase().pattern(/^[A-Z]{3}$/),
});

const visibility = Joi.string().valid('private', 'team', 'tenant');
const objectId = Joi.string().hex().length(24);
const chart = Joi.string().valid('bar', 'stackedBar', 'line', 'area', 'donut', 'funnel', 'table', 'kpi');
const name = Joi.string().trim().min(1).max(80);

const dashRange = Joi.alternatives().try(
  Joi.object({ preset: Joi.string().valid(...PRESETS.filter((p) => p !== 'custom')).required() }),
  Joi.object({ from: day.required(), to: day.required() }),
);

export const savedSchema = Joi.object({
  name: name.required(),
  description: Joi.string().trim().max(300).allow('').default(''),
  config: configSchema.required(),
  chart: chart.default('bar'),
  visibility: visibility.default('private'),
  teamId: objectId.allow(null),
});
export const savedUpdateSchema = Joi.object({
  name,
  description: Joi.string().trim().max(300).allow(''),
  config: configSchema,
  chart,
  visibility,
  teamId: objectId.allow(null),
}).min(1);
export const savedListSchema = Joi.object({
  scope: Joi.string().valid('mine', 'shared', 'favorites').default('mine'),
  q: Joi.string().trim().max(80).allow(''),
});
export const favoriteSchema = Joi.object({ favorite: Joi.boolean().required() });
export const runSchema = Joi.object({
  range: dashRange,
  // `null` runs the report without the comparison it was saved with.
  compare: Joi.string().valid('previous', 'year').allow(null),
  filters: filterMap,
  // Saved filters the reader switched off for this run (the saved report itself is not changed).
  omit: Joi.array().items(Joi.string().pattern(/^[A-Za-z][A-Za-z0-9]{0,29}$/)).max(20),
  zone: zone.default('UTC'),
}).custom((q, helpers) => (Object.keys(q.filters || {}).some((k) => k.startsWith('_')) ? helpers.message('Fields starting with an underscore are reserved.') : q));

const widget = Joi.object({
  id: Joi.string().trim().min(1).max(40).required(),
  savedReportId: objectId,
  config: configSchema,
  chart: chart.default('bar'),
  title: Joi.string().trim().max(80).allow(''),
  x: Joi.number().integer().min(0).max(11).required(),
  y: Joi.number().integer().min(0).max(1000).required(),
  w: Joi.number().integer().min(1).max(12).required(),
  h: Joi.number().integer().min(1).max(8).required(),
  // A widget the viewer couldn't use, sent back as it was read: only its id and position count.
  unavailable: Joi.boolean().valid(true),
  reason: Joi.any().strip(),
}).xor('savedReportId', 'config', 'unavailable').custom((w, helpers) => (w.x + w.w > 12 ? helpers.message('A widget can’t extend past the right edge of the grid.') : w));
const widgets = Joi.array().items(widget).max(24).unique('id');
export const dashboardSchema = Joi.object({
  name: name.required(),
  visibility: visibility.default('private'),
  teamId: objectId.allow(null),
  widgets: widgets.default([]),
  range: dashRange,
  filters: filterMap,
});
export const dashboardUpdateSchema = Joi.object({
  name,
  visibility,
  teamId: objectId.allow(null),
  widgets,
  range: dashRange.allow(null),
  filters: filterMap,
  // The `updatedAt` of the version this change was made from: a newer stored version refuses it with 409.
  expectedUpdatedAt: Joi.date().iso(),
}).min(1);
export const defaultSchema = Joi.object({ default: Joi.boolean().default(true) });

export const noteSchema = Joi.object({
  date: day.required(),
  text: Joi.string().trim().min(1).max(200).required(),
});

const timeZone = zone.default('UTC');
const people = Joi.array().items(objectId).min(1).max(50);

export const goalSchema = Joi.object({
  name: name.required(),
  config: configSchema.required(),
  target: Joi.number().greater(0).max(1e15).required(),
  period: Joi.string().valid('month', 'quarter', 'year').required(),
  timeZone,
  visibility: visibility.default('private'),
  teamId: objectId.allow(null),
});
export const goalUpdateSchema = Joi.object({
  name,
  config: configSchema,
  target: Joi.number().greater(0).max(1e15),
  period: Joi.string().valid('month', 'quarter', 'year'),
  timeZone: zone,
  visibility,
  teamId: objectId.allow(null),
}).min(1);

const hour = Joi.number().integer().min(0).max(23);
export const scheduleSchema = Joi.object({
  savedReportId: objectId,
  dashboardId: objectId,
  frequency: Joi.string().valid('daily', 'weekly', 'monthly').required(),
  weekday: Joi.number().integer().min(1).max(7).when('frequency', { is: 'weekly', then: Joi.required(), otherwise: Joi.any().strip() }),
  monthDay: Joi.number().integer().min(1).max(28).when('frequency', { is: 'monthly', then: Joi.required(), otherwise: Joi.any().strip() }),
  hour: hour.default(8),
  timeZone,
  recipients: people,
  active: Joi.boolean().default(true),
}).xor('savedReportId', 'dashboardId');
export const scheduleUpdateSchema = Joi.object({
  savedReportId: objectId,
  dashboardId: objectId,
  frequency: Joi.string().valid('daily', 'weekly', 'monthly'),
  weekday: Joi.number().integer().min(1).max(7),
  monthDay: Joi.number().integer().min(1).max(28),
  hour,
  timeZone: zone,
  recipients: people,
  active: Joi.boolean(),
}).min(1).oxor('savedReportId', 'dashboardId');

export const alertSchema = Joi.object({
  name: name.required(),
  config: configSchema.required(),
  condition: Joi.string().valid('above', 'below', 'changeBy').required(),
  threshold: Joi.number().min(-1e15).max(1e15).required(),
  timeZone,
  checkEvery: Joi.string().valid('hour', 'day').default('day'),
  recipients: people,
  cooldownHours: Joi.number().min(0).max(720).default(24),
  active: Joi.boolean().default(true),
});
export const alertUpdateSchema = Joi.object({
  name,
  config: configSchema,
  condition: Joi.string().valid('above', 'below', 'changeBy'),
  threshold: Joi.number().min(-1e15).max(1e15),
  timeZone: zone,
  checkEvery: Joi.string().valid('hour', 'day'),
  recipients: people,
  cooldownHours: Joi.number().min(0).max(720),
  active: Joi.boolean(),
}).min(1);

// A share link: exactly one of a saved report or a dashboard, lasting 1, 7 or 30 days.
export const shareLinkSchema = Joi.object({
  savedReportId: objectId,
  dashboardId: objectId,
  days: Joi.number().valid(1, 7, 30).strict().required().messages({ 'any.only': 'Choose 1, 7 or 30 days.' }),
  timeZone: zone.default('UTC'),
}).xor('savedReportId', 'dashboardId').messages({ 'object.missing': 'Choose a report or a dashboard.', 'object.xor': 'Choose a report or a dashboard, not both.' });
