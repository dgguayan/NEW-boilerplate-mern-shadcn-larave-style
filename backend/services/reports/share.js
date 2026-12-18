import crypto from 'node:crypto';
import { ReportShareLink } from '../../models/Report.model.js';
import Tenant from '../../models/Tenant.model.js';
import { ROLE_RANK } from '../../config/permissions.js';
import { audit } from '../../utils/audit.js';
import { isAdmin } from '../clients/access.js';
import { assertAccess } from './engine.js';
import { actorFor, checkTarget, computeFor, loadTarget } from './jobs.js';
import { names } from './library.js';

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

// Text is kept only under these keys: labels the chart draws. Anything else that is a string is dropped.
const TEXT = new Set(['label', 'name', 'title', 'band', 'key', 'stage', 'status', 'month', 'week', 'date', 'reason', 'currency', 'currencies', 'chart', 'measure', 'format', 'interval', 'dims']);
const DENIED_KEY = /^(?:drill|config|filters|token|_?id|ids)$|^(?:email|tenant|report|widget)|[a-z0-9]Ids?$/; // case-sensitive on purpose: `userId` goes, `paid` stays
const INTERNAL_TEXT = /\b[a-f0-9]{24}\b|[^\s@]+@[^\s@]+\.[^\s@]+/i; // a record id or an email address, wherever it hides
const DEPTH = 6;

function clean(value, key, depth = 0) {
  if (depth > DEPTH) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (typeof value === 'string') return TEXT.has(key) && !INTERNAL_TEXT.test(value) ? value.slice(0, 200) : undefined;
  if (Array.isArray(value)) return value.map((v) => clean(v, key, depth + 1)).filter((v) => v !== undefined);
  if (!value || typeof value !== 'object' || value instanceof Date || value._bsontype) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (DENIED_KEY.test(k)) continue;
    // A group's key is `{ value, label }`: the value can be a record id, so only the label goes out.
    const next = key === 'keys' ? cleanKey(v) : clean(v, k, depth + 1);
    if (next !== undefined) out[k] = next;
  }
  return out;
}
function cleanKey(entry) {
  const label = typeof entry?.label === 'string' && !INTERNAL_TEXT.test(entry.label) ? entry.label.slice(0, 200) : null;
  return { label };
}

const PICK = ['rows', 'totals', 'previousTotals', 'truncated', 'rowsTruncated'];
const META = ['measure', 'format', 'dims', 'interval', 'currencies'];
function cleanResult(result) {
  if (!result || typeof result !== 'object') return null;
  const out = {};
  for (const key of PICK) if (result[key] !== undefined) out[key] = clean(result[key], key);
  const meta = {};
  for (const key of META) if (result.meta?.[key] !== undefined) meta[key] = clean(result.meta[key], key);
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
    const widgets = (data.widgets || []).filter((w) => w?.result).map((w) => ({
      x: w.x, y: w.y, w: w.w, h: w.h, chart: clean(w.chart, 'chart'), title: clean(w.title, 'title') ?? null, result: cleanResult(w.result),
    }));
    return { kind: 'dashboard', widgets };
  }
  return { kind: 'report', chart: clean(data?.chart, 'chart') ?? null, result: cleanResult(data?.result) };
}

// ---------------------------------------------------------------- creating, listing, revoking

const statusOf = (link, now = new Date()) => (link.revokedAt ? 'revoked' : link.expiresAt <= now ? 'expired' : 'active');

/** A link as its owner or an administrator sees it. The token (as `url`) only ever goes to the creator. */
function present(user, link, creators) {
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
    status: statusOf(link),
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
  const data = publicData(computed.data);
  if (data.kind === 'report' ? !data.result : !data.widgets.length) throw fail('You don’t have access to this report.', 403);
  const configs = computed.data.kind === 'dashboard' ? computed.data.widgets.filter((w) => w.result).map((w) => w.config) : [computed.data.config];
  const checks = configs.filter(Boolean).map((c) => ({ dataset: c.dataset, measure: c.measure }));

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
  return present(user, fresh, new Map([[String(user.userId), user.name]]));
}

export async function listLinks(user) {
  const filter = { tenantId: user.tenantId, ...(isAdmin(user) ? {} : { createdBy: user.userId }) };
  const links = await ReportShareLink.find(filter).select('+token -snapshot.data -snapshot.range').sort({ createdAt: -1, _id: -1 }).limit(200).lean();
  const creators = await names([...new Set(links.map((l) => String(l.createdBy)))]);
  return links.map((l) => present(user, l, creators));
}

/** The creator or an administrator of the same workspace; anyone else gets 404. Twice is harmless. */
export async function revokeLink(user, id) {
  const link = await ReportShareLink.findOne({ _id: id, tenantId: user.tenantId }).select('+token -snapshot.data -snapshot.range').lean();
  if (!link || !(isAdmin(user) || same(link.createdBy, user.userId))) throw fail('Not found', 404);
  const done = await ReportShareLink.updateOne({ _id: id, tenantId: user.tenantId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  const after = { ...link, revokedAt: link.revokedAt || new Date() };
  return { link: present(user, after, await names([String(link.createdBy)])), changed: done.modifiedCount === 1 };
}

// ---------------------------------------------------------------- opening one, with no sign-in

/** Everything that must still be true for a link to open. Any miss is the same `null`, so the caller learns nothing. */
async function usable(link) {
  if (!link || link.revokedAt || link.expiresAt <= new Date()) return false;
  if (!(await Tenant.exists({ _id: link.tenantId, isActive: true }))) return false;
  const creator = await actorFor(link.tenantId, link.createdBy); // as the database has them now
  if (!creator || !canShare(creator)) return false;
  if (!(await loadTarget(creator, link))) return false; // deleted, or no longer visible to them
  try {
    if (!link.checks?.length) return false;
    for (const check of link.checks) assertAccess(creator, check);
  } catch {
    return false;
  }
  return true;
}

/**
 * Opens a link: its stored snapshot, or `null` for every closed case alike. Counts the view atomically and
 * returns whether this view is the one to audit (at most once per link per hour, decided in the database).
 */
export async function openLink(token) {
  if (typeof token !== 'string' || !TOKEN.test(token)) return null;
  const link = await ReportShareLink.findOne({ token }).select('+checks').lean();
  if (!(await usable(link))) return null;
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
  return {
    payload: {
      title: snapshot.title,
      range: snapshot.range ?? null,
      data: publicData(snapshot.data), // again on the way out, whatever was stored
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
