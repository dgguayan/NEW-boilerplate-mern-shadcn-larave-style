import * as map from '../services/map.service.js';
import * as geo from '../services/geo.service.js';
import * as live from '../services/map-live.service.js';
import * as apiResponse from '../utils/apiResponse.js';
import { audit } from '../utils/audit.js';
import { pointQuery, searchQuery } from '../validators/map.validators.js';

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    next(err);
  }
};

const validQuery = (schema, query) => {
  const { value, error } = schema.validate(query, { stripUnknown: true });
  if (error) throw Object.assign(new Error(error.details[0].message.replace(/"/g, "'")), { status: 422 });
  return value;
};

const logMap = (req, action, summary, target) => audit(req, { action: `map.${action}`, category: 'map', summary, target });

/* Locations */

export const listLocations = handle(async (req, res) => {
  const bbox = typeof req.query.bbox === 'string' ? req.query.bbox.split(',').map(Number) : null;
  const valid = bbox && bbox.length === 4 && bbox.every(Number.isFinite) ? bbox : null;
  const locations = await map.listLocations({ user: req.user, bbox: valid });
  return apiResponse.success(res, { locations, canManage: map.canManageLocations(req.user) });
});

export const createLocation = handle(async (req, res) => {
  const location = await map.createLocation({ user: req.user, data: req.body });
  logMap(req, 'location_created', `Added map location “${location.name}”`, { type: 'location', id: location.id, label: location.name });
  return apiResponse.created(res, { location }, 'Location added');
});

export const importLocations = handle(async (req, res) => {
  const locations = await map.importLocations({ user: req.user, items: req.body.items });
  logMap(req, 'locations_imported', `Imported ${locations.length} map location${locations.length === 1 ? '' : 's'}`);
  return apiResponse.created(res, { locations }, `Imported ${locations.length} location${locations.length === 1 ? '' : 's'}`);
});

export const updateLocation = handle(async (req, res) => {
  const location = await map.updateLocation({ user: req.user, id: req.params.id, data: req.body });
  logMap(req, 'location_updated', `Updated map location “${location.name}”`, { type: 'location', id: location.id, label: location.name });
  return apiResponse.success(res, { location }, 'Location updated');
});

export const deleteLocation = handle(async (req, res) => {
  await map.deleteLocation({ user: req.user, id: req.params.id });
  logMap(req, 'location_deleted', 'Deleted a map location', { type: 'location', id: req.params.id });
  return apiResponse.success(res, {}, 'Location deleted');
});

/* Collections, routes, drawings */

const LABEL = { collection: 'Collection', route: 'Route', drawing: 'Drawing' };

export const listItems = (kind) => handle(async (req, res) => apiResponse.success(res, { items: await map.listItems({ user: req.user, kind }) }));
export const getItem = (kind) => handle(async (req, res) => apiResponse.success(res, { item: await map.getItem({ user: req.user, kind, id: req.params.id }) }));
export const createItem = (kind) =>
  handle(async (req, res) => apiResponse.created(res, { item: await map.createItem({ user: req.user, kind, data: req.body }) }, `${LABEL[kind]} saved`));
export const updateItem = (kind) =>
  handle(async (req, res) => apiResponse.success(res, { item: await map.updateItem({ user: req.user, kind, id: req.params.id, data: req.body }) }, `${LABEL[kind]} updated`));
export const deleteItem = (kind) =>
  handle(async (req, res) => {
    await map.deleteItem({ user: req.user, kind, id: req.params.id });
    return apiResponse.success(res, {}, `${LABEL[kind]} deleted`);
  });
export const copyItem = (kind) =>
  handle(async (req, res) => apiResponse.created(res, { item: await map.copyItem({ user: req.user, kind, id: req.params.id }) }, `Saved a copy`));

export const addPlace = handle(async (req, res) =>
  apiResponse.success(res, { item: await map.addPlace({ user: req.user, id: req.params.id, place: req.body }) }, 'Saved')
);
export const updatePlace = handle(async (req, res) =>
  apiResponse.success(res, { item: await map.updatePlace({ user: req.user, id: req.params.id, placeId: req.params.placeId, note: req.body.note }) }, 'Note saved')
);
export const removePlace = handle(async (req, res) =>
  apiResponse.success(res, { item: await map.removePlace({ user: req.user, id: req.params.id, placeId: req.params.placeId }) }, 'Removed')
);

/* Geo services */

export const search = handle(async (req, res) => {
  const { q, lat, lng, limit, bbox } = validQuery(searchQuery, req.query);
  return apiResponse.success(res, { results: await geo.search({ q, lat, lng, limit, bbox: bbox?.split(',').map(Number) }) });
});

export const reverse = handle(async (req, res) => {
  const { lat, lng } = validQuery(pointQuery, req.query);
  return apiResponse.success(res, { place: await geo.reverse({ lat, lng }) });
});

export const route = handle(async (req, res) => apiResponse.success(res, await geo.route(req.body)));

export const weather = handle(async (req, res) => {
  const { lat, lng } = validQuery(pointQuery, req.query);
  return apiResponse.success(res, await geo.weather({ lat, lng }));
});

export const isochrone = handle(async (req, res) => apiResponse.success(res, await geo.isochrone(req.body)));

/* Live sharing and boundary alerts */

export const getLive = handle(async (req, res) => apiResponse.success(res, await live.getLive({ user: req.user })));

export const share = handle(async (req, res) => {
  const result = await live.share({ user: req.user, data: req.body });
  if (result.started) logMap(req, 'live_share_started', `Started sharing live location (${req.body.minutes} min)`);
  else if (req.body.minutes) logMap(req, 'live_share_extended', `Extended live location sharing (${req.body.minutes} min from now)`);
  return apiResponse.success(res, result);
});

export const stopSharing = handle(async (req, res) => {
  if (await live.stopSharing({ user: req.user })) logMap(req, 'live_share_stopped', 'Stopped sharing live location');
  return apiResponse.success(res, null, 'Stopped sharing');
});

export const createAlert = handle(async (req, res) => {
  const alert = await live.createAlert({ user: req.user, data: req.body });
  logMap(req, 'alert_created', `Added a boundary alert for “${alert.areaName}”`, { type: 'map_alert', id: alert.id, label: alert.areaName });
  return apiResponse.created(res, { alert }, 'Alert added');
});

export const updateAlert = handle(async (req, res) => apiResponse.success(res, { alert: await live.updateAlert({ user: req.user, id: req.params.id, data: req.body }) }, 'Alert updated'));

export const deleteAlert = handle(async (req, res) => {
  await live.deleteAlert({ user: req.user, id: req.params.id });
  logMap(req, 'alert_deleted', 'Deleted a boundary alert', { type: 'map_alert', id: req.params.id });
  return apiResponse.success(res, null, 'Alert deleted');
});
