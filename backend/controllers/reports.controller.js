import { catalogFor, tabsFor } from '../services/reports/catalog.js';
import { runQuery } from '../services/reports/engine.js';
import '../services/reports/datasets/clients.js';
import '../services/reports/datasets/sales.js';
import '../services/reports/datasets/work.js';
import '../services/reports/datasets/content.js';
import { overview as buildOverview } from '../services/reports/overview.js';
import { seesMoney } from '../services/clients/access.js';
import * as library from '../services/reports/library.js';
import * as goals from '../services/reports/goals.js';
import * as jobs from '../services/reports/jobs.js';
import * as share from '../services/reports/share.js';
import logger from '../utils/logger.js';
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

export const listGoals = handle(async (req, res) => apiResponse.success(res, await goals.listGoals(req.user)));
export const createGoal = handle(async (req, res) => {
  const out = await goals.createGoal(req.user, req.body);
  log(req, 'goal.created', 'goal', out.goal, `Created goal “${out.goal.name}”`);
  apiResponse.created(res, out);
});
export const getGoal = handle(async (req, res) => apiResponse.success(res, await goals.getGoal(req.user, req.params.id)));
export const updateGoal = handle(async (req, res) => {
  const out = await goals.updateGoal(req.user, req.params.id, req.body);
  log(req, 'goal.updated', 'goal', out.goal, `Updated goal “${out.goal.name}”`);
  apiResponse.success(res, out);
});
export const deleteGoal = handle(async (req, res) => {
  const goal = await goals.deleteGoal(req.user, req.params.id);
  log(req, 'goal.deleted', 'goal', goal, `Deleted goal “${goal.name}”`);
  apiResponse.success(res, {});
});

const scheduleLabel = (item) => ({ id: item.id, name: `${item.target.type} schedule (${item.frequency})` });
export const listSchedules = handle(async (req, res) => apiResponse.success(res, await jobs.listSchedules(req.user)));
export const createSchedule = handle(async (req, res) => {
  const item = await jobs.createSchedule(req.user, req.body);
  log(req, 'schedule.created', 'schedule', scheduleLabel(item), `Scheduled a ${item.frequency} ${item.target.type}`);
  apiResponse.created(res, item);
});
export const getSchedule = handle(async (req, res) => apiResponse.success(res, await jobs.getSchedule(req.user, req.params.id)));
export const updateSchedule = handle(async (req, res) => {
  const { item } = await jobs.updateSchedule(req.user, req.params.id, req.body);
  log(req, 'schedule.updated', 'schedule', scheduleLabel(item), `Updated a ${item.frequency} ${item.target.type} schedule`);
  apiResponse.success(res, item);
});
export const deleteSchedule = handle(async (req, res) => {
  const old = await jobs.deleteSchedule(req.user, req.params.id);
  log(req, 'schedule.deleted', 'schedule', { id: old._id, name: `${old.frequency} schedule` }, `Deleted a ${old.frequency} schedule`);
  apiResponse.success(res, {});
});
export const runSchedule = handle(async (req, res) => {
  const out = await jobs.runScheduleNow(req.user, req.params.id);
  const why = { 'owner-inactive': 'its owner is inactive', 'report-unavailable': 'its report is unavailable' }[out.pausedReason] || 'it could not run';
  log(req, 'schedule.run', 'schedule', { id: req.params.id, name: 'schedule' }, out.paused
    ? `Tried to send a scheduled report now, but paused the schedule because ${why}`
    : `Sent a scheduled report now to ${out.sent} ${out.sent === 1 ? 'person' : 'people'}`);
  apiResponse.success(res, out);
});

export const listSnapshots = handle(async (req, res) => apiResponse.success(res, await jobs.listSnapshots(req.user)));
export const getSnapshot = handle(async (req, res) => apiResponse.success(res, await jobs.getSnapshot(req.user, req.params.id)));

export const listAlerts = handle(async (req, res) => apiResponse.success(res, await jobs.listAlerts(req.user)));
export const createAlert = handle(async (req, res) => {
  const item = await jobs.createAlert(req.user, req.body);
  log(req, 'alert.created', 'alert', item, `Created alert “${item.name}”`);
  apiResponse.created(res, item);
});
export const getAlert = handle(async (req, res) => apiResponse.success(res, await jobs.getAlert(req.user, req.params.id)));
export const updateAlert = handle(async (req, res) => {
  const { item } = await jobs.updateAlert(req.user, req.params.id, req.body);
  log(req, 'alert.updated', 'alert', item, `Updated alert “${item.name}”`);
  apiResponse.success(res, item);
});
export const deleteAlert = handle(async (req, res) => {
  const old = await jobs.deleteAlert(req.user, req.params.id);
  log(req, 'alert.deleted', 'alert', old, `Deleted alert “${old.name}”`);
  apiResponse.success(res, {});
});

const shareTarget = (link) => ({ type: 'share_link', id: link.id, label: link.title });
export const listShareLinks = handle(async (req, res) => apiResponse.success(res, await share.listLinks(req.user)));
export const createShareLink = handle(async (req, res) => {
  const link = await share.createLink(req.user, req.body);
  audit(req, { action: 'report.share_created', category: 'reports', target: shareTarget(link), summary: `Shared “${link.title}” with anyone who has the link, for ${req.body.days} ${req.body.days === 1 ? 'day' : 'days'}` });
  apiResponse.created(res, link);
});
export const revokeShareLink = handle(async (req, res) => {
  const { link, changed } = await share.revokeLink(req.user, req.params.id);
  if (changed) audit(req, { action: 'report.share_revoked', category: 'reports', target: shareTarget(link), summary: `Turned off the link to “${link.title}”` });
  apiResponse.success(res, link);
});

/**
 * GET /api/public/reports/:token, no sign-in. Every closed case answers with the same 404, and nothing here
 * logs or stores the token (an unexpected failure is logged without the request path, which holds it).
 */
export async function publicShare(req, res) {
  try {
    const opened = await share.openLink(req.params.token);
    if (!opened) return res.status(404).json({ success: false, message: share.CLOSED });
    if (opened.audit) share.auditView(req, opened.audit);
    return apiResponse.success(res, opened.payload);
  } catch (err) {
    logger.error({ message: 'Shared report failed', error: err.message });
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
}
