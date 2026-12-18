import crypto from 'node:crypto';
import { ReportDashboard, ReportShareLink, SavedReport } from '../../models/Report.model.js';
import Tenant from '../../models/Tenant.model.js';
import User from '../../models/User.model.js';
import { ROLE_RANK } from '../../config/permissions.js';
import { audit } from '../../utils/audit.js';
import { isAdmin } from '../clients/access.js';
import { assertAccess } from './engine.js';
import { checkTarget, computeFor, loadTarget } from './jobs.js';
import { canSeeShared, names } from './library.js';
import { fieldsOf, isAsOf, knownView } from './views.js';

const fail = (message, status) => Object.assign(new Error(message), { status });
const same = (a, b) => a != null && b != null && String(a) === String(b);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MAX_ACTIVE = 25; // live links one person can have at once, so snapshots can't pile up
export const CLOSED = 'This link has expired or was turned off.';
const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url

const canShare = (user) => (ROLE_RANK[user.role] || 0) >= ROLE_RANK.manager;
const noTick = async () => {};

// ---------------------------------------------------------------- what the public may see

// Text is kept only under these keys: labels the chart draws. Anything else that is a string is dropped. A view can add
// a few of its own (a person's name, their availability) for its card only.
const TEXT = new Set(['label', 'name', 'title', 'band', 'key', 'stage', 'bucket', 'status', 'month', 'week', 'date', 'reason', 'currency', 'currencies', 'chart', 'measure', 'format', 'interval', 'dims']);
const DENIED_KEY = /^(?:drills?|rowDrill|config|filters|token|_?id|ids)$|^(?:email|tenant|report|widget)|[a-z0-9]Ids?$/; // case-sensitive on purpose: `userId` goes, `paid` stays
// A record id, or an email address. `logo@2x.png` and `a@3x.jpg` are file names, not emails.
const INTERNAL_TEXT = /\b[a-f0-9]{24}\b|[^\s@]+@(?!\d+x\b)(?:[a-z0-9-]+\.)+(?!(?:png|jpe?g|gif|svg|webp|ico|bmp|tiff?|avif)\b)[a-z]{2,}\b/i;
const HIDDEN = 'Hidden';
const DEPTH = 6;
const ISO_BUCKET = /^\d{4}-\d{2}(?:-\d{2})?(?:[T ][\d:.]+Z?)?$|^\d{4}-W\d{2}$|^\d{4}$/; // a time bucket's key, e.g. 2026-03-01
const OPAQUE = /^~\d+$/;

/** A label the page may draw: itself, or "Hidden" when it looks like an id or an email. */
const label = (text) => (typeof text === 'string' ? (INTERNAL_TEXT.test(text) ? HIDDEN : text.slice(0, 200)) : null);

// A day a card shows (the last contact with a client, when status history starts), kept as `YYYY-MM-DD` without the
// time; no other date leaves.
const DAY_KEYS = new Set(['lastContactAt', 'historyStart']);
const NO_TEXT = new Set();
const ISO_DAY = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?$/;

function clean(value, key, depth = 0, seen = {}, extra = NO_TEXT) {
  if (depth > DEPTH) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (value instanceof Date && DAY_KEYS.has(key)) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value === 'string' && DAY_KEYS.has(key)) return ISO_DAY.test(value) ? value.slice(0, 10) : undefined;
  if (typeof value === 'string') return (TEXT.has(key) || extra.has(key)) && !INTERNAL_TEXT.test(value) ? value.slice(0, 200) : undefined;
  if (Array.isArray(value)) return value.map((v) => clean(v, key, depth + 1, seen, extra)).filter((v) => v !== undefined);
  if (!value || typeof value !== 'object' || value instanceof Date || value._bsontype) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DENIED_KEY.test(k)) continue;
    // A group's key is `{ value, label }`: the value can be a record id, so it is swapped for an opaque one.
    const next = key === 'keys' ? cleanKey(k, v, seen) : clean(v, k, depth + 1, seen, extra);
    if (next !== undefined) out[k] = next;
  }
  return out;
}

/**
 * The page tells groups apart by `value`, so it must stay distinct for distinct groups (two clients may share a
 * name) and stable across the whole result. The time bucket keeps its date; any other group becomes `~0`, `~1`...
 * in first-seen order per dimension. An already opaque value stays as it is, so a second pass changes nothing.
 */
function cleanKey(dim, entry, seen) {
  const raw = entry?.value;
  let value;
  if (dim === 'date' && typeof raw === 'string' && ISO_BUCKET.test(raw)) value = raw;
  else if (typeof raw === 'string' && OPAQUE.test(raw)) value = raw;
  else {
    const map = (seen[dim] ||= new Map());
    const id = JSON.stringify(raw ?? null);
    if (!map.has(id)) map.set(id, `~${map.size}`);
    value = map.get(id);
  }
  return { value, label: label(entry?.label) ?? HIDDEN };
}

// What the page reads of a result. With no view (a report built in the builder, or one stored before views): rows,
// totals, previousTotals, truncated, and meta.{measure, format, dims, interval, currency, currencies}; a special report's
// extra lists are not let through. With a known view: only the fields that view's card draws (see views.js), so a card
// that draws one list sends no rows or totals, and a list is sent only to the card that draws it.
// Dropped always: drill (internal links), ids, config, anything else a report happens to carry.
const PICK = ['rows', 'totals', 'previousTotals'];
const META = ['measure', 'format', 'dims', 'interval', 'currency', 'currencies'];
const FLAGS = ['truncated', 'rowsTruncated'];
const only = (value, fields) => (value && typeof value === 'object' ? Object.fromEntries(fields.filter((f) => f in value).map((f) => [f, value[f]])) : {});

function cleanResult(result, view) {
  if (!result || typeof result !== 'object') return null;
  const out = {};
  const seen = {};
  const spec = fieldsOf(view);
  const extra = spec ? new Set(spec.text) : NO_TEXT;
  if (spec) {
    out.rows = spec.rows.length && Array.isArray(result.rows) ? clean(result.rows.map((row) => only(row, spec.rows)), 'rows', 0, seen, extra) : [];
    out.totals = clean(only(result.totals, spec.totals), 'totals', 0, seen, extra);
  } else {
    for (const key of PICK) if (result[key] !== undefined) out[key] = clean(result[key], key, 0, seen);
  }
  for (const key of FLAGS) if (result[key] !== undefined) out[key] = clean(result[key], key, 0, seen);
  for (const key of spec?.lists || []) if (Array.isArray(result[key])) out[key] = clean(result[key], key, 0, seen, extra);
  const meta = {};
  for (const key of spec ? spec.meta : META) if (result.meta?.[key] !== undefined) meta[key] = clean(result.meta[key], key, 0, undefined, extra);
  out.meta = meta;
  return out;
}

const isoOf = (v) => (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);
function cleanRange(range) {
  if (!range) return null;
  return { start: isoOf(range.start), end: isoOf(range.end), label: typeof range.label === 'string' ? range.label.slice(0, 80) : null };
}

/**
 * The only shape that ever leaves through a share link. Built from an allow-list, so a new field in a report's
 * result stays private until it is added here. Safe to run twice on its own output.
 */
export function publicData(data) {
  if (data?.kind === 'dashboard') {
    const widgets = (data.widgets || []).filter((w) => w?.result).map((w) => {
      const view = knownView(w.view);
      return { x: w.x, y: w.y, w: w.w, h: w.h, chart: clean(w.chart, 'chart') ?? null, title: w.title == null ? null : label(w.title), ...(view && { view }), ...(isAsOf(view) && { asOf: true }), ...(!isAsOf(view) && w.range?.label && { range: cleanRange(w.range) }), result: cleanResult(w.result, view) };
    });
    return { kind: 'dashboard', widgets };
  }
  // A view the server doesn't know (a removed one) is dropped, and the report is drawn plain.
  const view = knownView(data?.view);
  return { kind: 'report', chart: clean(data?.chart, 'chart') ?? null, ...(view && { view }), ...(isAsOf(view) && { asOf: true }), result: cleanResult(data?.result, view) };
}

// ---------------------------------------------------------------- creating, listing, revoking

// `unavailable`: still within its dates, but it would not open now (its creator, report or workspace changed).
const statusOf = (link, closed = new Set(), now = new Date()) => {
  if (link.revokedAt) return 'revoked';
  if (link.expiresAt <= now) return 'expired';
  return closed.has(String(link._id)) ? 'unavailable' : 'active';
};

/** A link as its owner or an administrator sees it. The token (as `url`) only ever goes to the creator. */
function present(user, link, creators, closed) {
  const mine = same(link.createdBy, user.userId);
  return {
    id: String(link._id),
    kind: link.dashboardId ? 'dashboard' : 'report',
    savedReportId: link.savedReportId ? String(link.savedReportId) : null,
    dashboardId: link.dashboardId ? String(link.dashboardId) : null,
    title: link.snapshot?.title,
    createdBy: String(link.createdBy),
    creatorName: creators.get(String(link.createdBy)) || null,
    mine,
    createdAt: link.createdAt,
    expiresAt: link.expiresAt,
    takenAt: link.snapshot?.takenAt,
    views: link.views || 0,
    status: statusOf(link, closed),
    ...(mine && link.token ? { token: link.token, url: `/r/${link.token}` } : {}),
  };
}

export async function createLink(user, { savedReportId, dashboardId, days, timeZone = 'UTC' }) {
  if (!canShare(user)) throw fail('Only managers and administrators can share a report.', 403);
  const ids = { savedReportId, dashboardId };
  const target = await loadTarget(user, ids);
  if (!target) throw fail('Not found', 404);
  await checkTarget(user, ids); // the engine's 403 for money or a dataset this role can't use
  const live = await ReportShareLink.countDocuments({ tenantId: user.tenantId, createdBy: user.userId, revokedAt: null, expiresAt: { $gt: new Date() } });
  if (live >= MAX_ACTIVE) throw fail(`You can have ${MAX_ACTIVE} live links at once. Turn one off first.`, 422);

  const now = new Date();
  const computed = await computeFor(user, { timeZone }, target, now, noTick);
  if (!computed) throw fail('You don’t have access to this report.', 403);
  // A widget the creator may not use is left out. One that failed (a timeout, say) is not that: nothing is stored.
  if (computed.data.kind === 'dashboard' && computed.data.widgets.some((w) => w.unavailable && w.reason === 'error')) {
    throw fail('One of this dashboard’s reports couldn’t be loaded. Please try again in a moment.', 422);
  }
  const data = publicData(computed.data);
  if (data.kind === 'report' ? !data.result : !data.widgets.length) throw fail('You don’t have access to this report.', 403);
  const checks = [];
  if (computed.data.kind === 'dashboard') {
    const included = new Set(computed.data.widgets.filter((w) => w.result).map((w) => w.id));
    for (const entry of target.widgets.filter((e) => included.has(e.layout.id))) {
      if (entry.config) checks.push({ dataset: entry.config.dataset, measure: entry.config.measure });
      if (entry.widget.savedReportId) checks.push({ savedReportId: entry.widget.savedReportId });
    }
  } else checks.push({ dataset: computed.data.config.dataset, measure: computed.data.config.measure });

  const link = await ReportShareLink.create({
    tenantId: user.tenantId,
    ...(savedReportId ? { savedReportId } : { dashboardId }),
    token: crypto.randomBytes(32).toString('base64url'),
    createdBy: user.userId,
    expiresAt: new Date(now.getTime() + days * DAY),
    checks,
    snapshot: { title: target.title, range: cleanRange(computed.range), data, takenAt: now },
  });
  const fresh = link.toObject();
  // Only said here, to the creator, while choosing: how many widgets this link leaves out because they can't open them.
  const leftOut = computed.data.kind === 'dashboard' ? computed.data.widgets.filter((w) => w.unavailable).length : 0;
  return { ...present(user, fresh, new Map([[String(user.userId), user.name]])), leftOut };
}

export async function listLinks(user) {
  const filter = { tenantId: user.tenantId, ...(isAdmin(user) ? {} : { createdBy: user.userId }) };
  const links = await ReportShareLink.find(filter).select('+token +checks -snapshot.data -snapshot.range').sort({ createdAt: -1, _id: -1 }).limit(200).lean();
  const now = new Date();
  const [creators, closed] = await Promise.all([
    names([...new Set(links.map((l) => String(l.createdBy)))]),
    unusable(links.filter((l) => !l.revokedAt && l.expiresAt > now)),
  ]);
  return links.map((l) => present(user, l, creators, closed));
}

/** The creator or an administrator of the same workspace; anyone else gets 404. Twice is harmless. */
export async function revokeLink(user, id) {
  const link = await ReportShareLink.findOne({ _id: id, tenantId: user.tenantId }).select('+token -snapshot.data -snapshot.range').lean();
  if (!link || !(isAdmin(user) || same(link.createdBy, user.userId))) throw fail('Not found', 404);
  // Turned off for good: the figures go with it; the title and dates stay for the list.
  const done = await ReportShareLink.updateOne(
    { _id: id, tenantId: user.tenantId, revokedAt: null },
    { $set: { revokedAt: new Date(), 'snapshot.data': {}, 'snapshot.range': null, checks: [] } },
  );
  const after = { ...link, revokedAt: link.revokedAt || new Date() };
  return { link: present(user, after, await names([String(link.createdBy)])), changed: done.modifiedCount === 1 };
}

// ---------------------------------------------------------------- opening one, with no sign-in

const uniq = (list) => [...new Set(list.filter(Boolean).map(String))];

/**
 * The ids of the links (given as lean documents with `checks`) that would not open now. One batch of queries for
 * any number of links. For each: the workspace is active; the creator is active, in that workspace and still a
 * manager or admin (read from the database now); the report or dashboard is not deleted and still visible to them;
 * every saved report a dashboard widget came from (stored at creation) is still visible to them; and they can
 * still run every dataset and measure in the snapshot.
 */
async function unusable(links) {
  const closed = new Set();
  if (!links.length) return closed;
  const savedIds = uniq(links.flatMap((l) => [l.savedReportId, ...(l.checks || []).map((c) => c.savedReportId)]));
  const [tenants, users, reports, boards] = await Promise.all([
    Tenant.find({ _id: { $in: uniq(links.map((l) => l.tenantId)) }, isActive: true }).select('_id').lean(),
    User.find({ _id: { $in: uniq(links.map((l) => l.createdBy)) }, isActive: true }).select('role tenantId').lean(),
    SavedReport.find({ _id: { $in: savedIds }, deletedAt: null }).lean(),
    ReportDashboard.find({ _id: { $in: uniq(links.map((l) => l.dashboardId)) }, deletedAt: null }).lean(),
  ]);
  const active = new Set(tenants.map((t) => String(t._id)));
  const person = new Map(users.map((u) => [String(u._id), { userId: u._id, tenantId: u.tenantId, role: u.role }]));
  const report = new Map(reports.map((r) => [String(r._id), r]));
  const board = new Map(boards.map((b) => [String(b._id), b]));
  for (const link of links) {
    const creator = person.get(String(link.createdBy));
    let ok = active.has(String(link.tenantId)) && creator && same(creator.tenantId, link.tenantId) && canShare(creator);
    if (ok) {
      const main = link.dashboardId ? board.get(String(link.dashboardId)) : report.get(String(link.savedReportId));
      ok = !!main && same(main.tenantId, link.tenantId) && (await canSeeShared(creator, main));
    }
    const checks = link.checks || [];
    for (const check of checks) {
      if (!ok) break;
      if (check.savedReportId) ok = report.has(String(check.savedReportId)) && (await canSeeShared(creator, report.get(String(check.savedReportId))));
      else {
        try {
          assertAccess(creator, check);
        } catch {
          ok = false;
        }
      }
    }
    if (!ok || !checks.length) closed.add(String(link._id));
  }
  return closed;
}

/**
 * Opens a link: its stored snapshot, or `null` for every closed case alike. Counts the view atomically and
 * returns whether this view is the one to audit (at most once per link per hour, decided in the database).
 */
export async function openLink(token) {
  if (typeof token !== 'string' || !TOKEN.test(token)) return null;
  const link = await ReportShareLink.findOne({ token }).select('+checks').lean();
  if (!link || link.revokedAt || link.expiresAt <= new Date() || (await unusable([link])).size) return null;
  const now = new Date();
  const counted = await ReportShareLink.updateOne(
    { _id: link._id, revokedAt: null, expiresAt: { $gt: now } },
    { $inc: { views: 1 }, $set: { lastViewedAt: now } },
  );
  if (!counted.matchedCount) return null; // turned off while it was opening
  const audited = await ReportShareLink.updateOne(
    { _id: link._id, $or: [{ auditedAt: null }, { auditedAt: { $lt: new Date(now.getTime() - HOUR) } }] },
    { $set: { auditedAt: now } },
  );
  const { snapshot } = link;
  const data = publicData(snapshot.data);
  return {
    payload: {
      title: label(snapshot.title) ?? HIDDEN,
      range: data.asOf ? null : snapshot.range ?? null, // an as-of report has none, whatever an older copy stored
      data, // sanitised again on the way out, whatever was stored
      takenAt: snapshot.takenAt,
      expiresAt: link.expiresAt,
    },
    audit: audited.modifiedCount === 1 ? { tenantId: link.tenantId, id: link._id, title: snapshot.title } : null,
  };
}

/** The "viewed" entry. No signed-in user: the actor is the public link, and the token never appears. */
export function auditView(req, { tenantId, id, title }) {
  audit(req, {
    action: 'report.share_viewed',
    category: 'reports',
    tenantId,
    actor: { name: 'Anyone with the link', role: 'public' },
    target: { type: 'share_link', id, label: title },
    summary: `Shared report “${title}” was opened`.slice(0, 300),
  });
}
