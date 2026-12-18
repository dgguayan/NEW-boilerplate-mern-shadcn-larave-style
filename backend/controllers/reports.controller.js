import { catalogFor, tabsFor } from '../services/reports/catalog.js';
import { runQuery } from '../services/reports/engine.js';
import '../services/reports/datasets/clients.js';
import '../services/reports/datasets/sales.js';
import '../services/reports/datasets/work.js';
import '../services/reports/datasets/content.js';
import { overview as buildOverview } from '../services/reports/overview.js';
import { seesMoney } from '../services/clients/access.js';
import * as library from '../services/reports/library.js';
import { audit } from '../utils/audit.js';
import * as apiResponse from '../utils/apiResponse.js';

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    next(err);
  }
};

export const catalog = handle(async (req, res) => {
  apiResponse.success(res, { datasets: catalogFor(req.user), seesMoney: seesMoney(req.user), tabs: tabsFor(req.user) });
});

export const query = handle(async (req, res) => {
  apiResponse.success(res, await runQuery(req.user, req.body));
});

export const overview = handle(async (req, res) => {
  apiResponse.success(res, await buildOverview(req.user, req.query));
});

const log = (req, action, kind, item, summary) => audit(req, {
  action, category: 'reports', target: { type: kind, id: item.id || item._id, label: item.name }, summary,
});

export const listSaved = handle(async (req, res) => apiResponse.success(res, await library.listSaved(req.user, req.query)));
export const createSaved = handle(async (req, res) => {
  const item = await library.createSaved(req.user, req.body);
  log(req, 'report.saved', 'report', item, `Saved report “${item.name}”`);
  apiResponse.created(res, item);
});
export const getSaved = handle(async (req, res) => apiResponse.success(res, await library.getSaved(req.user, req.params.id)));
export const updateSaved = handle(async (req, res) => {
  const { item } = await library.updateSaved(req.user, req.params.id, req.body);
  log(req, 'report.updated', 'report', item, `Updated report “${item.name}”`);
  apiResponse.success(res, item);
});
export const deleteSaved = handle(async (req, res) => {
  const item = await library.deleteSaved(req.user, req.params.id);
  log(req, 'report.deleted', 'report', item, `Deleted report “${item.name}”`);
  apiResponse.success(res, {});
});
export const duplicateSaved = handle(async (req, res) => {
  const item = await library.duplicateSaved(req.user, req.params.id);
  log(req, 'report.saved', 'report', item, `Saved report “${item.name}” (copy)`);
  apiResponse.created(res, item);
});
export const favoriteSaved = handle(async (req, res) => apiResponse.success(res, await library.setFavorite(req.user, req.params.id, req.body.favorite)));
export const runSaved = handle(async (req, res) => apiResponse.success(res, await library.runSaved(req.user, req.params.id, req.body)));

export const listDashboards = handle(async (req, res) => apiResponse.success(res, await library.listDashboards(req.user)));
export const createDashboard = handle(async (req, res) => {
  const item = await library.createDashboard(req.user, req.body);
  log(req, 'dashboard.saved', 'dashboard', item, `Saved dashboard “${item.name}”`);
  apiResponse.created(res, item);
});
export const getDashboard = handle(async (req, res) => apiResponse.success(res, await library.getDashboard(req.user, req.params.id)));
export const updateDashboard = handle(async (req, res) => {
  const item = await library.updateDashboard(req.user, req.params.id, req.body);
  log(req, 'dashboard.updated', 'dashboard', item, `Updated dashboard “${item.name}”`);
  apiResponse.success(res, item);
});
export const deleteDashboard = handle(async (req, res) => {
  const item = await library.deleteDashboard(req.user, req.params.id);
  log(req, 'dashboard.deleted', 'dashboard', item, `Deleted dashboard “${item.name}”`);
  apiResponse.success(res, {});
});
export const defaultDashboard = handle(async (req, res) => apiResponse.success(res, await library.setDefaultDashboard(req.user, req.params.id, req.body.default)));

export const listNotes = handle(async (req, res) => apiResponse.success(res, await library.listNotes(req.user, req.params.id)));
export const createNote = handle(async (req, res) => apiResponse.created(res, await library.createNote(req.user, req.params.id, req.body)));
export const deleteNote = handle(async (req, res) => {
  await library.deleteNote(req.user, req.params.noteId);
  apiResponse.success(res, {});
});
