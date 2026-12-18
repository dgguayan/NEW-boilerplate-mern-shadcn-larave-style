import mongoose from 'mongoose';
import { DateTime } from 'luxon';
import { Client } from '../../../models/Client.model.js';
import { clientScope } from '../../clients/directory.js';
import { resolveRange } from '../range.js';

// Helpers the dataset files share.
export const fail = (message, status = 422) => Object.assign(new Error(message), { status });
export const oid = (value) => new mongoose.Types.ObjectId(String(value));
export const round = (n, places = 2) => Math.round(n * 10 ** places) / 10 ** places;
export const labels = (list) => Object.fromEntries(list.map((v) => [v, v.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())]));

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

// The currency a figure is shown in: the requested one, else the one with the most value.
export function chooseCurrency(requested, byCurrency) {
  if (requested) return requested;
  return Object.entries(byCurrency).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
export const orderedCurrencies = (byCurrency) => Object.entries(byCurrency).sort((a, b) => b[1] - a[1]).map(([code]) => code);
