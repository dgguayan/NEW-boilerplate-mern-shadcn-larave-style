import mongoose from 'mongoose';
import { SavedReport, ReportFavorite, ReportDashboard, ReportPref, ReportNote } from '../../models/Report.model.js';
import { Team, TeamMember } from '../../models/Team.model.js';
import User from '../../models/User.model.js';
import { isAdmin } from '../clients/access.js';
import { currentMember } from '../teams/access.js';
import { assertAccess, runQuery } from './engine.js';
import { knownView, viewFits } from './views.js';

const fail = (message, status) => Object.assign(new Error(message), { status });
const notFound = () => fail('Not found', 404);
const same = (a, b) => a != null && b != null && String(a) === String(b);
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const oid = (value) => new mongoose.Types.ObjectId(String(value));

// ---------------------------------------------------------------- visibility

/** Ids of the teams this user currently belongs to (not left, not expired) in a live team. */
export async function memberTeamIds(user) {
  const rows = await TeamMember.find({ tenantId: user.tenantId, userId: user.userId, ...currentMember() }).select('teamId').lean();
  if (!rows.length) return [];
  const live = await Team.find({ tenantId: user.tenantId, deletedAt: null, _id: { $in: rows.map((r) => r.teamId) } }).select('_id').lean();
  return live.map((t) => t._id);
}

/** Owner, workspace-wide, or a team the user is currently a member of. Same workspace only. */
export async function canSeeShared(user, item) {
  if (!item || !same(item.tenantId, user.tenantId)) return false;
  if (same(item.ownerId, user.userId)) return true;
  if (item.visibility === 'tenant') return true;
  if (item.visibility !== 'team' || !item.teamId) return false;
  return (await memberTeamIds(user)).some((id) => same(id, item.teamId));
}

/** The same rule as a query filter, for lists. */
export async function visibleFilter(user) {
  const teams = await memberTeamIds(user);
  return {
    tenantId: oid(user.tenantId),
    deletedAt: null,
    $or: [{ ownerId: oid(user.userId) }, { visibility: 'tenant' }, ...(teams.length ? [{ visibility: 'team', teamId: { $in: teams } }] : [])],
  };
}

export const canManage = (user, item) => isAdmin(user) || same(item.ownerId, user.userId);

/** Normalise visibility + teamId: `team` needs a team the caller belongs to (admins: any live team in the workspace). */
export async function resolveSharing(user, visibility, teamId) {
  if (visibility !== 'team') return { visibility, teamId: null };
  if (!teamId || !mongoose.isValidObjectId(teamId)) throw fail('Pick a team to share with.', 422);
  const team = await Team.findOne({ _id: teamId, tenantId: user.tenantId, deletedAt: null }).select('_id').lean();
  const member = isAdmin(user) || (await memberTeamIds(user)).some((id) => same(id, teamId));
  if (!team || !member) throw fail('You can only share with a team you belong to.', 422);
  return { visibility, teamId: team._id };
}

// ---------------------------------------------------------------- configs

/** A config the caller may save: the engine's own access gate (403), then the dataset's measures and fields (422). */
export function checkConfig(user, config) {
  const entry = assertAccess(user, config);
  if (entry.kind === 'special') return;
  if (!entry.measures?.[config.measure]) throw fail('Unknown measure.', 422);
  for (const key of config.groupBy || []) if (!entry.dimensions?.[key]) throw fail(`“${key}” isn’t something this dataset can be grouped by.`, 422);
  if (config.dateField && !(entry.dateFields || []).includes(config.dateField)) throw fail('Unknown date field.', 422);
  // What the engine would reject when it runs, rejected here so nothing is saved that can never be measured.
  for (const [key, value] of Object.entries(config.filters || {})) {
    const dim = entry.dimensions?.[key];
    if (dim?.kind === 'ref' && (entry.filters || []).includes(key) && value != null && value !== '' && !mongoose.isValidObjectId(value)) throw fail(`The “${key}” filter isn’t valid.`, 422);
  }
}

/**
 * A view that comes in with a request must be one this server knows, and belong to the report. A view a report
 * already stores (even one that has since been removed) is not checked again: it is drawn plain, and the report keeps
 * duplicating, sharing, scheduling and saving. `stored` is the configs the request replaces: only an unknown view kept on
 * the same dataset is excused (a known view moved to another dataset is not).
 */
export function checkView(config, ...stored) {
  if (viewFits(config) || stored.some((was) => was?.view !== undefined && was.view === config.view && !knownView(was.view) && was.dataset === config.dataset)) return;
  throw fail('That view doesn’t belong to this report.', 422);
}

/** `null` when the viewer may run this config, else 'money' or 'access'. */
export function unavailableReason(user, config) {
  try {
    assertAccess(user, config);
    return null;
  } catch (err) {
    if (err.status === 403) return err.code === 'money' ? 'money' : 'access';
    return null; // 404 and the like surface when it runs
  }
}

// ---------------------------------------------------------------- saved reports

export async function names(ids) {
  const users = await User.find({ _id: { $in: ids } }).select('name').lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}

// What a saved report asks for, and its description: only for someone who may run it. The rest see its name and why it won't open.
function content(user, item) {
  const reason = unavailableReason(user, item.config);
  return reason ? { unavailable: true, reason } : { description: item.description, config: item.config };
}

async function presentSaved(user, items) {
  const [favorites, owners] = await Promise.all([
    ReportFavorite.find({ tenantId: user.tenantId, userId: user.userId, savedReportId: { $in: items.map((i) => i._id) } }).select('savedReportId').lean(),
    names([...new Set(items.map((i) => String(i.ownerId)))]),
  ]);
  const starred = new Set(favorites.map((f) => String(f.savedReportId)));
  return items.map((i) => ({
    id: String(i._id),
    name: i.name,
    ...content(user, i),
    chart: i.chart,
    visibility: i.visibility,
    teamId: i.teamId ? String(i.teamId) : null,
    ownerId: String(i.ownerId),
    ownerName: owners.get(String(i.ownerId)) || null,
    mine: same(i.ownerId, user.userId),
    canEdit: canManage(user, i),
    favorite: starred.has(String(i._id)),
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
  }));
}

/** A saved report the caller can see, else 404 (admins included). `write` also needs the owner or an administrator (403). */
async function loadSaved(user, id, { write = false } = {}) {
  const item = await SavedReport.findOne({ _id: id, tenantId: user.tenantId, deletedAt: null }).lean();
  if (!item) throw notFound();
  if (!(await canSeeShared(user, item))) throw notFound();
  if (write && !canManage(user, item)) throw fail('Only the owner or an administrator can change this report.', 403);
  return item;
}

export async function listSaved(user, { scope = 'mine', q } = {}) {
  const filter = await visibleFilter(user);
  if (scope === 'mine') filter.$or = [{ ownerId: oid(user.userId) }];
  if (scope === 'shared') filter.ownerId = { $ne: oid(user.userId) };
  if (scope === 'favorites') {
    const stars = await ReportFavorite.find({ tenantId: user.tenantId, userId: user.userId }).select('savedReportId').lean();
    filter._id = { $in: stars.map((s) => s.savedReportId) };
  }
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$and = [{ $or: [{ name: rx }, { description: rx }] }];
  }
  const found = await SavedReport.find(filter).sort({ updatedAt: -1, _id: -1 }).limit(200).lean();
  // A search must not tell someone what is in a description they aren't shown.
  const told = q ? found.filter((i) => i.name.toLowerCase().includes(q.toLowerCase()) || !unavailableReason(user, i.config)) : found;
  return presentSaved(user, told);
}

export async function createSaved(user, body) {
  checkConfig(user, body.config);
  checkView(body.config);
  const share = await resolveSharing(user, body.visibility, body.teamId);
  const item = await SavedReport.create({ tenantId: user.tenantId, ownerId: user.userId, name: body.name, description: body.description, config: body.config, chart: body.chart, ...share });
  return (await presentSaved(user, [item.toObject()]))[0];
}

export async function getSaved(user, id) {
  return (await presentSaved(user, [await loadSaved(user, id)]))[0];
}

export async function updateSaved(user, id, body) {
  const item = await loadSaved(user, id, { write: true });
  const patch = {};
  for (const key of ['name', 'description', 'chart']) if (body[key] !== undefined) patch[key] = body[key];
  if (body.config) {
    checkConfig(user, body.config);
    checkView(body.config, item.config);
    patch.config = body.config;
  }
  if (body.visibility !== undefined || body.teamId !== undefined) {
    const visibility = body.visibility ?? item.visibility;
    Object.assign(patch, await resolveSharing(user, visibility, body.teamId ?? item.teamId));
  }
  const updated = await SavedReport.findOneAndUpdate({ _id: id, tenantId: user.tenantId, deletedAt: null }, { $set: patch }, { new: true }).lean();
  if (!updated) throw notFound();
  return { item: (await presentSaved(user, [updated]))[0], before: item };
}

export async function deleteSaved(user, id) {
  const item = await loadSaved(user, id, { write: true });
  await SavedReport.updateOne({ _id: id, tenantId: user.tenantId }, { $set: { deletedAt: new Date() } });
  return item;
}

/** A private copy owned by the caller (who must be allowed to run its config). */
export async function duplicateSaved(user, id) {
  const item = await loadSaved(user, id);
  checkConfig(user, item.config);
  const copy = await SavedReport.create({
    tenantId: user.tenantId, ownerId: user.userId, name: `Copy of ${item.name}`.slice(0, 80), description: item.description,
    config: item.config, chart: item.chart, visibility: 'private', teamId: null,
  });
  return (await presentSaved(user, [copy.toObject()]))[0];
}

export async function setFavorite(user, id, favorite) {
  await loadSaved(user, id);
  const key = { tenantId: user.tenantId, userId: user.userId, savedReportId: id };
  if (favorite) await ReportFavorite.updateOne(key, { $setOnInsert: key }, { upsert: true });
  else await ReportFavorite.deleteOne(key);
  return { favorite };
}

/** Run as the viewer. No access gives `{ unavailable, reason }` with no figures, so dashboards can show a placeholder. */
export async function runSaved(user, id, { range, compare, filters, omit = [], zone } = {}) {
  const item = await loadSaved(user, id);
  const query = { ...item.config, ...(range && { range }), ...(compare !== undefined && { compare: compare || undefined }), filters: { ...Object.fromEntries(Object.entries(item.config.filters || {}).filter(([key]) => !omit.includes(key))), ...filters }, zone: zone || 'UTC' };
  const reason = unavailableReason(user, query);
  if (reason) return { unavailable: true, reason };
  try {
    return await runQuery(user, query);
  } catch (err) {
    if (err.status === 403) return { unavailable: true, reason: err.code === 'money' ? 'money' : 'access' };
    throw err;
  }
}

// ---------------------------------------------------------------- dashboards

async function loadDashboard(user, id, { write = false } = {}) {
  const item = await ReportDashboard.findOne({ _id: id, tenantId: user.tenantId, deletedAt: null }).lean();
  if (!item) throw notFound();
  if (!(await canSeeShared(user, item))) throw notFound();
  if (write && !canManage(user, item)) throw fail('Only the owner or an administrator can change this dashboard.', 403);
  return item;
}

/** Every widget's saved report must be one the caller can see; inline configs must be ones the caller may run. */
async function checkWidgets(user, widgets = [], before = []) {
  widgets = widgets.filter((w) => !w.unavailable);
  const ids = [...new Set(widgets.filter((w) => w.savedReportId).map((w) => String(w.savedReportId)))];
  if (ids.length) {
    const visible = new Set((await SavedReport.find({ ...(await visibleFilter(user)), _id: { $in: ids } }).select('_id').lean()).map((r) => String(r._id)));
    if (ids.some((x) => !visible.has(x))) throw fail('A widget uses a saved report you can’t see.', 422);
  }
  const was = before.map((w) => w.config).filter(Boolean);
  for (const w of widgets) if (w.config) { checkConfig(user, w.config); checkView(w.config, ...was); }
}

export async function listDashboards(user) {
  const [items, pref] = await Promise.all([
    ReportDashboard.find(await visibleFilter(user)).sort({ updatedAt: -1, _id: -1 }).limit(200).lean(),
    ReportPref.findOne({ tenantId: user.tenantId, userId: user.userId }).lean(),
  ]);
  const owners = await names([...new Set(items.map((i) => String(i.ownerId)))]);
  return items.map((i) => ({
    id: String(i._id), name: i.name, visibility: i.visibility, teamId: i.teamId ? String(i.teamId) : null,
    ownerId: String(i.ownerId), ownerName: owners.get(String(i.ownerId)) || null, mine: same(i.ownerId, user.userId),
    canEdit: canManage(user, i), isDefault: same(pref?.defaultDashboardId, i._id), widgetCount: i.widgets.length, updatedAt: i.updatedAt,
  }));
}

/** The dashboard as this viewer may see it: a widget they can't use carries no name, config or report id. */
async function presentDashboard(user, item) {
  const ids = item.widgets.filter((w) => w.savedReportId).map((w) => w.savedReportId);
  const [reports, pref, owners] = await Promise.all([
    ids.length ? SavedReport.find({ ...(await visibleFilter(user)), _id: { $in: ids } }).lean() : [],
    ReportPref.findOne({ tenantId: user.tenantId, userId: user.userId }).lean(),
    names([String(item.ownerId)]),
  ]);
  const byId = new Map(reports.map((r) => [String(r._id), r]));
  const widgets = item.widgets.map((w) => {
    const layout = { id: w.id, x: w.x, y: w.y, w: w.w, h: w.h };
    if (w.savedReportId) {
      const report = byId.get(String(w.savedReportId));
      if (!report) return { ...layout, unavailable: true, reason: 'access' };
      // A report the viewer may see but not run is as anonymous as one they can't see: no name, config or id.
      const denied = unavailableReason(user, report.config);
      if (denied) return { ...layout, unavailable: true, reason: denied };
      return { ...layout, chart: w.chart, title: w.title, savedReportId: String(report._id), report: { id: String(report._id), name: report.name, config: report.config, chart: report.chart } };
    }
    const reason = unavailableReason(user, w.config);
    if (reason) return { ...layout, unavailable: true, reason };
    return { ...layout, chart: w.chart, title: w.title, config: w.config };
  });
  return {
    id: String(item._id), name: item.name, visibility: item.visibility, teamId: item.teamId ? String(item.teamId) : null,
    ownerId: String(item.ownerId), ownerName: owners.get(String(item.ownerId)) || null, mine: same(item.ownerId, user.userId),
    canEdit: canManage(user, item), isDefault: same(pref?.defaultDashboardId, item._id), widgets, range: item.range, filters: item.filters, updatedAt: item.updatedAt,
  };
}

/** An unavailable widget echoed back by id keeps the stored reference and takes the new position. */
function mergeEchoed(widgets, stored) {
  return widgets.map((w) => {
    if (!w.unavailable) return w;
    const old = stored.find((s) => s.id === w.id);
    if (!old) throw fail('A widget that isn’t available can’t be added.', 422);
    return { ...old, x: w.x, y: w.y, w: w.w, h: w.h };
  });
}

export async function createDashboard(user, body) {
  mergeEchoed(body.widgets, []);
  await checkWidgets(user, body.widgets);
  const share = await resolveSharing(user, body.visibility, body.teamId);
  const item = await ReportDashboard.create({ tenantId: user.tenantId, ownerId: user.userId, name: body.name, widgets: body.widgets, range: body.range ?? null, filters: body.filters ?? {}, ...share });
  return presentDashboard(user, item.toObject());
}

export async function getDashboard(user, id) {
  return presentDashboard(user, await loadDashboard(user, id));
}

export async function updateDashboard(user, id, body, attempt = 0) {
  const item = await loadDashboard(user, id, { write: true });
  const patch = {};
  for (const key of ['name', 'range', 'filters']) if (body[key] !== undefined) patch[key] = body[key];
  if (body.widgets) {
    await checkWidgets(user, body.widgets, item.widgets);
    patch.widgets = mergeEchoed(body.widgets, item.widgets);
  }
  if (body.visibility !== undefined || body.teamId !== undefined) {
    Object.assign(patch, await resolveSharing(user, body.visibility ?? item.visibility, body.teamId ?? item.teamId));
  }
  const expected = body.expectedUpdatedAt ? new Date(body.expectedUpdatedAt) : null;
  // Every write moves the version on by at least a millisecond, so two saves can never share one.
  patch.updatedAt = new Date(Math.max(Date.now(), item.updatedAt.getTime() + 1));
  const stale = () => fail('This dashboard was changed in another tab or window.', 409);
  if (expected && item.updatedAt > expected) throw stale();
  // The version check is part of the write itself, so two saves of the same version cannot both go through.
  const updated = await ReportDashboard.findOneAndUpdate(
    { _id: id, tenantId: user.tenantId, deletedAt: null, updatedAt: expected || item.updatedAt },
    { $set: patch },
    { new: true },
  ).lean();
  if (!updated) {
    const still = await ReportDashboard.exists({ _id: id, tenantId: user.tenantId, deletedAt: null });
    if (!still) throw notFound();
    // A caller that named no version has no stale copy to protect: it simply goes again on top of the newer one.
    if (!expected && attempt < 5) return updateDashboard(user, id, body, attempt + 1);
    throw stale();
  }
  return presentDashboard(user, updated);
}

export async function deleteDashboard(user, id) {
  const item = await loadDashboard(user, id, { write: true });
  await ReportDashboard.updateOne({ _id: id, tenantId: user.tenantId }, { $set: { deletedAt: new Date() } });
  return item;
}

export async function setDefaultDashboard(user, id, on = true) {
  await loadDashboard(user, id);
  const key = { tenantId: user.tenantId, userId: user.userId };
  const pref = await ReportPref.findOne(key).lean();
  if (on) await ReportPref.updateOne(key, { $set: { defaultDashboardId: id } }, { upsert: true });
  else if (same(pref?.defaultDashboardId, id)) await ReportPref.updateOne(key, { $set: { defaultDashboardId: null } });
  const now = (await ReportPref.findOne(key).lean())?.defaultDashboardId;
  return { defaultDashboardId: now ? String(now) : null };
}

// ---------------------------------------------------------------- notes

export async function listNotes(user, savedReportId) {
  const report = await loadSaved(user, savedReportId);
  if (unavailableReason(user, report.config)) return []; // a note talks about the figures
  const notes = await ReportNote.find({ tenantId: user.tenantId, savedReportId }).sort({ date: 1, _id: 1 }).limit(500).lean();
  const authors = await names([...new Set(notes.map((n) => String(n.createdBy)))]);
  return notes.map((n) => ({
    id: String(n._id), savedReportId: String(n.savedReportId), date: n.date, text: n.text, createdBy: String(n.createdBy),
    createdByName: authors.get(String(n.createdBy)) || null,
    canDelete: same(n.createdBy, user.userId) || same(report.ownerId, user.userId) || isAdmin(user),
  }));
}

export async function createNote(user, savedReportId, { date, text }) {
  const report = await loadSaved(user, savedReportId);
  assertAccess(user, report.config); // the engine's own 403
  const note = await ReportNote.create({ tenantId: user.tenantId, savedReportId, date: new Date(date), text, createdBy: user.userId });
  return { id: String(note._id), savedReportId: String(savedReportId), date: note.date, text: note.text, createdBy: String(user.userId), createdByName: user.name || null, canDelete: true };
}

/** The note's author, the report's owner, or an administrator. */
export async function deleteNote(user, noteId) {
  const note = await ReportNote.findOne({ _id: noteId, tenantId: user.tenantId }).lean();
  if (!note) throw notFound();
  const report = await loadSaved(user, note.savedReportId);
  if (!(same(note.createdBy, user.userId) || same(report.ownerId, user.userId) || isAdmin(user))) throw fail('Only the author, the report’s owner or an administrator can delete this note.', 403);
  await ReportNote.deleteOne({ _id: noteId, tenantId: user.tenantId });
  return { note, report };
}
