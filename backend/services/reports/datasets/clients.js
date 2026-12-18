import mongoose from 'mongoose';
import { DateTime } from 'luxon';
import { Client, ClientStatusChange, CLIENT_SOURCES, CLIENT_STATUSES, CLIENT_TIERS, SENTIMENTS } from '../../../models/Client.model.js';
import User from '../../../models/User.model.js';
import { clientScope, measure } from '../../clients/directory.js';
import { seesMoney } from '../../clients/access.js';
import { register } from '../catalog.js';
import { drillPath } from '../drill.js';
import { aggregate, MAX_TIME_MS, timeLabel, TIMEOUT_MESSAGE } from '../engine.js';
import { buckets, INTERVALS, resolveRange } from '../range.js';

const DAY = 86_400_000;
const fail = (message, status = 422) => Object.assign(new Error(message), { status });
export const oid = (value) => new mongoose.Types.ObjectId(String(value));
const round = (n, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

/** A filter value that must be an id; empty means no filter. */
export function idFilter(filters, key) {
  const value = filters[key];
  if (value == null || value === '') return null;
  if (!mongoose.isValidObjectId(value)) throw fail(`The “${key}” filter isn’t valid.`);
  return oid(value);
}

/**
 * Join each row's `clientId` to a live client (same visibility as the Clients directory) as `_client`.
 * Rows whose client is trashed, merged away or missing drop out.
 */
export const joinLiveClient = (user) => [
  // A plain localField/foreignField join uses the _id index; the visibility rules are applied after it.
  { $lookup: { from: Client.collection.name, localField: 'clientId', foreignField: '_id', as: '_client' } },
  { $unwind: '$_client' },
  { $match: { ...Object.fromEntries(Object.entries(clientScope(user)).map(([k, v]) => [`_client.${k}`, v])), '_client.tenantId': oid(user.tenantId) } },
  { $addFields: { _client: { name: '$_client.name', ownerId: '$_client.ownerId', teamId: '$_client.teamId', tier: '$_client.tier', source: '$_client.source', status: '$_client.status' } } },
];

/** `/clients/pipeline`-style date params for a drill: the report's range as inclusive ISO days. */
export function rangeDays(query = {}) {
  const zone = query.zone || 'UTC';
  const { start, end } = resolveRange({ ...(query.range || {}) }, zone);
  return [DateTime.fromJSDate(start, { zone }).toISODate(), DateTime.fromJSDate(end, { zone }).minus({ days: 1 }).toISODate()];
}

const labels = (list) => Object.fromEntries(list.map((v) => [v, v.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())]));

register({
  key: 'clients',
  label: 'Clients',
  module: 'clients',
  kind: 'dataset',
  source: async (user) => ({ model: Client, match: clientScope(user) }),
  dateFields: ['createdAt', 'lastContactAt'],
  defaultDateField: 'createdAt',
  dimensions: {
    status: { label: 'Status', kind: 'enum', path: 'status', labels: labels(CLIENT_STATUSES) },
    tier: { label: 'Tier', kind: 'enum', path: 'tier', labels: labels(CLIENT_TIERS) },
    source: { label: 'Source', kind: 'enum', path: 'source', labels: labels(CLIENT_SOURCES) },
    owner: { label: 'Owner', kind: 'ref', path: 'ownerId', ref: 'User' },
    team: { label: 'Team', kind: 'ref', path: 'teamId', ref: 'Team' },
    tag: { label: 'Tag', kind: 'tag', path: 'tags' },
    sentiment: { label: 'Sentiment', kind: 'enum', path: 'sentiment', labels: labels(SENTIMENTS) },
  },
  measures: { count: { label: 'Clients', op: 'count', format: 'number' } },
  filters: ['status', 'tier', 'source', 'owner', 'team', 'tag', 'sentiment'],
  // Sentiment has no drill param on the Clients page, so it isn't carried.
  drill: (keys, query = {}) => {
    const f = query.filters || {};
    const pick = (name) => (keys[name] !== undefined ? keys[name] : f[name]);
    return drillPath('/clients', {
      status: pick('status'), tier: pick('tier'), source: pick('source'), owner: pick('owner'), team: pick('team'), tag: pick('tag'),
    });
  },
});

// ---- Client lifecycle and health: not money, so every role may read them ----
const CLIENT_FILTERS = ['owner', 'team', 'tier', 'source'];
const clientMatch = (filters, prefix = '') => {
  const out = {};
  for (const [key, path] of [['owner', 'ownerId'], ['team', 'teamId']]) {
    const id = idFilter(filters, key);
    if (id) out[`${prefix}${path}`] = id;
  }
  for (const key of ['tier', 'source']) if (filters[key]) out[`${prefix}${key}`] = filters[key];
  return out;
};

async function lifecycleTotals(user, span, filters, interval, zone) {
  const trunc = { $dateTrunc: { date: '$at', unit: interval, timezone: zone, startOfWeek: 'monday' } };
  const [created, changed] = await Promise.all([
    aggregate(Client, [
      { $match: { ...clientScope(user), tenantId: oid(user.tenantId), createdAt: { $gte: span.start, $lt: span.end }, ...clientMatch(filters) } },
      { $group: { _id: { $dateTrunc: { date: '$createdAt', unit: interval, timezone: zone, startOfWeek: 'monday' } }, n: { $sum: 1 } } },
    ]),
    aggregate(ClientStatusChange, [
      { $match: { tenantId: oid(user.tenantId), at: { $gte: span.start, $lt: span.end }, $or: [{ to: 'churned' }, { to: 'active', from: { $in: ['churned', 'inactive'] } }] } },
      ...joinLiveClient(user),
      ...(Object.keys(clientMatch(filters)).length ? [{ $match: clientMatch(filters, '_client.') }] : []),
      { $group: { _id: { t: trunc, kind: { $cond: [{ $eq: ['$to', 'churned'] }, 'churned', 'reactivated'] } }, n: { $sum: 1 } } },
    ]),
  ]);
  const byKey = new Map();
  const cell = (date) => {
    const key = DateTime.fromJSDate(date, { zone }).startOf(interval).toISODate();
    if (!byKey.has(key)) byKey.set(key, { new: 0, churned: 0, reactivated: 0 });
    return byKey.get(key);
  };
  for (const row of created) cell(row._id).new += row.n;
  for (const row of changed) cell(row._id.t)[row._id.kind] += row.n;
  return byKey;
}

const sumOf = (cells) => {
  const t = { new: 0, churned: 0, reactivated: 0 };
  for (const c of cells) for (const k of Object.keys(t)) t[k] += c[k];
  return { ...t, net: t.new - t.churned };
};
// Percent change that keeps its sign when the earlier figure is negative.
const swing = (value, before) => (before ? round(((value - before) / Math.abs(before)) * 100, 1) : null);

register({
  key: 'clientLifecycle',
  label: 'Client lifecycle',
  module: 'clients',
  kind: 'special',
  dateFields: [],
  filters: CLIENT_FILTERS,
  run: async ({ user, range, filters, zone, query }) => {
    const interval = query.interval || 'month';
    if (!INTERVALS.includes(interval)) throw fail('Unknown interval.');
    const list = buckets(range.start, range.end, interval, zone);
    const [current, previous, first] = await Promise.all([
      lifecycleTotals(user, range, filters, interval, zone),
      range.previous ? lifecycleTotals(user, range.previous, filters, interval, zone) : null,
      ClientStatusChange.findOne({ tenantId: user.tenantId }).sort({ at: 1 }).select('at').maxTimeMS(MAX_TIME_MS).lean(),
    ]);
    const rows = list.map((b) => {
      const cells = current.get(b.key) || { new: 0, churned: 0, reactivated: 0 };
      const sums = sumOf([cells]);
      return { keys: { date: { value: b.key, label: timeLabel(b.key, interval, zone) } }, ...sums, value: sums.net, drill: drillPath('/clients') };
    });
    const totals = { ...sumOf(current.values()) };
    const out = { rows, totals: { ...totals, value: totals.net }, meta: { interval, historyStart: first?.at ?? null } };
    if (previous) {
      const before = sumOf(previous.values());
      out.previousTotals = { ...before, value: before.net };
      out.totals.change = swing(totals.net, before.net);
    }
    return out;
  },
});

const BAND_LABELS = { healthy: 'Healthy', attention: 'Needs attention', risk: 'At risk' };
const HEALTH_CHUNK = 500;
const NO_CONTACT_CHOICES = [14, 30, 60, 90];

register({
  key: 'clientHealth',
  label: 'Client health',
  module: 'clients',
  kind: 'special',
  dateFields: [],
  filters: ['owner', 'team', 'noContactDays'],
  run: async ({ user, filters, now }) => {
    const noContactDays = filters.noContactDays == null || filters.noContactDays === '' ? 30 : Number(filters.noContactDays);
    if (!NO_CONTACT_CHOICES.includes(noContactDays)) throw fail('Choose 14, 30, 60 or 90 days without contact.');
    // Churned clients are gone; everyone else is part of the picture.
    // Every query carries maxTimeMS from one shared 5 s budget; clients are measured 500 at a time so
    // no `$in` list grows with the workspace. Running out of time is the usual 422.
    const deadline = Date.now() + MAX_TIME_MS;
    const left = () => Math.max(1, deadline - Date.now());
    let clients;
    const measured = new Map();
    try {
      clients = await Client.find({ ...clientScope(user), status: { $ne: 'churned' }, ...clientMatch(filters) })
        .select('name ownerId lastContactAt sentiment').maxTimeMS(left()).lean();
      for (let i = 0; i < clients.length; i += HEALTH_CHUNK) {
        const part = await measure(user.tenantId, clients.slice(i, i + HEALTH_CHUNK), { now, money: seesMoney(user), maxTimeMS: left() });
        for (const [key, value] of part) measured.set(key, value);
      }
    } catch (err) {
      if (err?.code === 50 || err?.codeName === 'MaxTimeMSExpired') throw fail(TIMEOUT_MESSAGE);
      throw err;
    }
    const bands = { healthy: 0, attention: 0, risk: 0 };
    const atRiskAll = [];
    const silent = [];
    for (const c of clients) {
      const { score, band } = measured.get(String(c._id)).health;
      const key = band === 'at_risk' ? 'risk' : band;
      bands[key] += 1;
      if (key === 'risk') atRiskAll.push({ c, score });
      const days = c.lastContactAt ? Math.floor((now - new Date(c.lastContactAt)) / DAY) : null;
      if (days === null || days >= noContactDays) silent.push({ c, days });
    }
    atRiskAll.sort((a, b) => a.score - b.score || a.c.name.localeCompare(b.c.name));
    // Never contacted first, then the longest silence.
    const silence = (r) => (r.days === null ? Infinity : r.days);
    silent.sort((a, b) => (silence(b) === silence(a) ? a.c.name.localeCompare(b.c.name) : silence(b) - silence(a)));
    const atRisk = atRiskAll.slice(0, 20);
    const shown = silent.slice(0, 50);
    const owners = await User.find({ _id: { $in: atRisk.map((r) => r.c.ownerId).filter(Boolean) }, tenantId: user.tenantId }).select('name').maxTimeMS(MAX_TIME_MS).lean();
    const ownerName = new Map(owners.map((o) => [String(o._id), o.name]));
    const ref = (c) => ({ id: String(c._id), name: c.name });
    return {
      rows: Object.entries(bands).map(([band, count]) => ({ band, label: BAND_LABELS[band], count, value: count, drill: drillPath('/clients', { health: band }) })),
      totals: { value: clients.length, clients: clients.length, atRisk: atRiskAll.length, noContact: silent.length },
      bands,
      atRisk: atRisk.map(({ c, score }) => ({ client: ref(c), score, ownerName: ownerName.get(String(c.ownerId)) || null })),
      noContact: shown.map(({ c, days }) => ({ client: ref(c), lastContactAt: c.lastContactAt || null, days })),
      meta: { noContactDays },
    };
  },
});
