import * as directory from '../services/clients/directory.js';
import { listQuery } from '../validators/clients.validators.js';
import * as apiResponse from '../utils/apiResponse.js';

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    next(err);
  }
};

const query = (schema, req, res) => {
  const { value, error } = schema.validate(req.query, { stripUnknown: true, abortEarly: false });
  if (error) {
    apiResponse.error(res, 'Validation failed', 422, error.details.map((d) => d.message.replace(/"/g, "'")));
    return null;
  }
  return value;
};

const ok = (res, data) => apiResponse.success(res, data);

export const list = handle(async (req, res) => {
  const q = query(listQuery, req, res);
  if (q) ok(res, await directory.listClients({ user: req.user, query: q }));
});
export const create = handle(async (req, res) => apiResponse.created(res, await directory.createClient({ req, user: req.user, data: req.body })));
export const get = handle(async (req, res) => ok(res, await directory.getClient({ user: req.user, id: req.params.id })));
export const update = handle(async (req, res) => ok(res, await directory.updateClient({ req, user: req.user, id: req.params.id, data: req.body })));
export const trash = handle(async (req, res) => ok(res, await directory.trashClient({ req, user: req.user, id: req.params.id })));
export const restore = handle(async (req, res) => ok(res, await directory.restoreClient({ req, user: req.user, id: req.params.id })));
export const purge = handle(async (req, res) => ok(res, await directory.purgeClient({ req, user: req.user, id: req.params.id })));
export const prefs = handle(async (req, res) => ok(res, await directory.setPrefs({ user: req.user, id: req.params.id, data: req.body })));
export const views = handle(async (req, res) => ok(res, await directory.listViews({ user: req.user })));
export const createView = handle(async (req, res) => apiResponse.created(res, await directory.createView({ user: req.user, data: req.body })));
export const deleteView = handle(async (req, res) => ok(res, await directory.deleteView({ user: req.user, viewId: req.params.viewId })));
export const bulk = handle(async (req, res) => ok(res, await directory.bulkUpdate({ req, user: req.user, data: req.body })));
