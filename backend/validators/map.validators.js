import Joi from 'joi';
import { MAP_CATEGORIES } from '../models/MapLocation.model.js';
import { DRAWING_SHAPES, ROUTE_MODES } from '../models/MapItem.model.js';
import { SHARE_MINUTES } from '../models/MapPresence.model.js';
import { ALERT_TRIGGERS } from '../models/MapAlert.model.js';

const objectId = Joi.string().hex().length(24);
const lng = Joi.number().min(-180).max(180);
const lat = Joi.number().min(-90).max(90);
const point = Joi.object({ lng: lng.required(), lat: lat.required() });
const link = Joi.string().trim().max(2048).pattern(/^(https?:\/\/|\/)[^\s]*$/).message('Use a web address (https://…) or a site path (/…)');
const color = Joi.string().pattern(/^#[0-9a-fA-F]{6}$/);

const locationFields = {
  name: Joi.string().trim().min(1).max(160),
  category: Joi.string().valid(...MAP_CATEGORIES),
  lng,
  lat,
  address: Joi.string().trim().max(300).allow(''),
  description: Joi.string().trim().max(4000).allow(''),
  imageUrl: link.allow('', null),
  website: link.allow('', null),
  tags: Joi.array().items(Joi.string().trim().lowercase().max(40)).max(20),
  details: Joi.array().items(Joi.object({ label: Joi.string().trim().min(1).max(60).required(), value: Joi.string().trim().max(300).allow('') })).max(20),
};

export const createLocationSchema = Joi.object({
  ...locationFields,
  name: locationFields.name.required(),
  lng: lng.required(),
  lat: lat.required(),
});
export const updateLocationSchema = Joi.object(locationFields).min(1);
export const importLocationsSchema = Joi.object({
  items: Joi.array().items(createLocationSchema).min(1).max(1000).required(),
});

/* GeoJSON geometry of a drawing: a point, a line or a single polygon, at most 5,000 vertices. */
const position = Joi.array().ordered(lng.required(), lat.required()).length(2);
const geometry = Joi.alternatives().try(
  Joi.object({ type: Joi.string().valid('Point').required(), coordinates: position.required() }),
  Joi.object({ type: Joi.string().valid('LineString').required(), coordinates: Joi.array().items(position).min(2).max(5000).required() }),
  Joi.object({
    type: Joi.string().valid('Polygon').required(),
    coordinates: Joi.array().items(Joi.array().items(position).min(4).max(5000)).min(1).max(20).required(),
  })
);

const common = {
  name: Joi.string().trim().min(1).max(120),
  description: Joi.string().trim().max(2000).allow(''),
  color,
  visibility: Joi.string().valid('private', 'workspace'),
};

const place = Joi.object({ locationId: objectId.allow(null), name: Joi.string().trim().min(1).max(160).required(), point: point.required(), note: Joi.string().trim().max(1000).allow('') });
const routeBody = Joi.object({
  mode: Joi.string().valid(...ROUTE_MODES).required(),
  roundTrip: Joi.boolean(),
  stops: Joi.array().items(Joi.object({ name: Joi.string().trim().max(160).allow(''), point: point.required(), locationId: objectId.allow(null) })).min(2).max(25).required(),
  distance: Joi.number().min(0),
  duration: Joi.number().min(0),
});
const drawingBody = Joi.object({
  shape: Joi.string().valid(...DRAWING_SHAPES).required(),
  geometry: geometry.required(),
  radius: Joi.number().min(0).max(20_000_000),
  fillOpacity: Joi.number().min(0).max(1),
  hidden: Joi.boolean(),
});

const kindBodies = {
  collection: { places: Joi.array().items(place).max(1000) },
  route: { route: routeBody },
  drawing: { drawing: drawingBody },
};

export const itemSchemas = Object.fromEntries(
  Object.entries(kindBodies).map(([kind, body]) => {
    const required = kind === 'collection' ? body : Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v.required()]));
    return [kind, { create: Joi.object({ ...common, name: common.name.required(), ...required }), update: Joi.object({ ...common, ...body }).min(1) }];
  })
);

export const placeSchema = Joi.object({ locationId: objectId.allow(null), name: Joi.string().trim().min(1).max(160).required(), lng: lng.required(), lat: lat.required(), note: Joi.string().trim().max(1000).allow('') });
export const placeNoteSchema = Joi.object({ note: Joi.string().trim().max(1000).allow('').required() });

/* Geo proxy queries */
export const searchQuery = Joi.object({
  q: Joi.string().trim().min(1).max(200).required(),
  lat,
  lng,
  limit: Joi.number().integer().min(1).max(20).default(8),
  bbox: Joi.string().pattern(/^-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+$/),
});
export const pointQuery = Joi.object({ lat: lat.required(), lng: lng.required() });
export const routeSchema = Joi.object({
  mode: Joi.string().valid(...ROUTE_MODES).required(),
  points: Joi.array().items(point).min(2).max(25).required(),
  alternatives: Joi.boolean().default(false),
  roundTrip: Joi.boolean().default(false),
  optimize: Joi.boolean().default(false),
});

/* Live sharing, boundary alerts and travel-time areas */
export const shareSchema = Joi.object({
  lng: lng.required(),
  lat: lat.required(),
  accuracy: Joi.number().min(0).max(100000).allow(null),
  minutes: Joi.number().valid(...SHARE_MINUTES), // only when starting or extending a share
  extend: Joi.boolean(), // add `minutes` to a running share; refused when it has stopped
});
export const alertCreateSchema = Joi.object({
  drawingId: objectId.required(),
  subjectId: objectId.allow(null),
  trigger: Joi.string().valid(...ALERT_TRIGGERS),
});
export const alertUpdateSchema = Joi.object({ trigger: Joi.string().valid(...ALERT_TRIGGERS), active: Joi.boolean() }).min(1);
export const isochroneSchema = Joi.object({
  mode: Joi.string().valid(...ROUTE_MODES).required(),
  lng: lng.required(),
  lat: lat.required(),
  minutes: Joi.array().items(Joi.number().integer().min(1).max(60)).min(1).max(3).unique().required(),
});
