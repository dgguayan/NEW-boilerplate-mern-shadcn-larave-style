import { seesMoney } from '../clients/access.js';

const entries = new Map();

/** Register a dataset or special report. Registering a key again replaces it. */
export function register(entry) {
  // A money measure without a currency to split on would silently sum across currencies.
  if (entry.kind !== 'special' && !entry.currencyPath && Object.values(entry.measures || {}).some((m) => m.money)) {
    throw new Error(`Report “${entry.key}” has a money measure but no currencyPath.`);
  }
  entries.set(entry.key, entry);
  return entry;
}
export const getEntry = (key) => entries.get(key) || null;

export const allowedRole = (entry, user) => !entry.roles || entry.roles.includes(user.role);
// Money entries and measures never reach role `user`.
export const allowedEntry = (entry, user) => allowedRole(entry, user) && (!entry.money || seesMoney(user));

export const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'PHP', 'SGD'];
const options = (labels = {}) => Object.entries(labels).map(([value, label]) => ({ value, label }));

// Filters a special report takes (it has no dimensions to describe them). An entry can add its own in `filterMeta`.
const FILTER_META = {
  owner: { label: 'Owner', kind: 'reference', ref: 'User' },
  team: { label: 'Team', kind: 'reference', ref: 'Team' },
  client: { label: 'Client', kind: 'reference', ref: 'Client' },
  currency: { label: 'Currency', kind: 'enum', options: CURRENCIES.map((c) => ({ value: c, label: c })) },
  // The report accepts only these (see NO_CONTACT_CHOICES), so it is a pick list rather than a free number.
  noContactDays: { label: 'No contact for', kind: 'enum', options: [14, 30, 60, 90].map((d) => ({ value: String(d), label: `${d} days` })) },
};
// People can pick these three kinds of record; any other reference (a document, a folder) has no picker.
const PICKABLE = ['User', 'Client', 'Team'];

/**
 * The filters a viewer can set on an entry, from the entry's own declared `filters`: `{ key, label, kind, options?, ref?, moneyOnly? }`.
 * kind is enum (pick one of `options`), reference (`ref` is User, Client or Team), text, flag or number. Anything declared that a
 * person cannot sensibly pick (a reference to a document or folder) is left out, and so is anything the engine would not apply.
 * `moneyOnly` marks a currency filter that only narrows a money measure.
 */
export function filtersOf(entry, canSeeMoney = false) {
  const out = [];
  for (const key of entry.filters || []) {
    const dim = entry.dimensions?.[key];
    const meta = entry.filterMeta?.[key] || FILTER_META[key];
    let filter = null;
    if (dim) {
      if (dim.kind === 'enum') filter = { kind: 'enum', options: key === 'currency' ? FILTER_META.currency.options : options(dim.labels) };
      else if (dim.kind === 'ref' && PICKABLE.includes(dim.ref)) filter = { kind: 'reference', ref: dim.ref };
      else if (dim.kind === 'bool') filter = { kind: 'flag' };
      else if (dim.kind === 'tag') filter = { kind: 'text' };
      if (filter) filter.label = dim.label;
    } else if (meta) filter = { ...meta };
    if (!filter || (filter.kind === 'enum' && !filter.options.length)) continue;
    // Outside the engine's dimensions, currency only applies to a money measure.
    if (key === 'currency' && !dim && entry.kind !== 'special') filter.moneyOnly = true;
    if (filter.moneyOnly && !canSeeMoney) continue;
    out.push({ key, ...filter });
  }
  return out;
}

const dims = (entry) => Object.entries(entry.dimensions || {}).map(([key, d]) => ({ key, label: d.label, kind: d.kind }));
const measures = (entry, user) => Object.entries(entry.measures || {})
  .filter(([, m]) => !m.money || seesMoney(user))
  .map(([key, m]) => ({ key, label: m.label, format: m.format, money: !!m.money }));

/** What this viewer may build reports from. */
export function catalogFor(user) {
  return [...entries.values()].filter((entry) => allowedEntry(entry, user)).map((entry) => ({
    key: entry.key,
    label: entry.label,
    module: entry.module,
    kind: entry.kind,
    // A whole report of money (the share dialog says so); one that only has a money measure marks that measure instead.
    money: Boolean(entry.money),
    // A date field starting with an underscore is for built-in reports only (the overview's snapshots).
    dateFields: (entry.dateFields || []).filter((f) => !f.startsWith('_')),
    defaultDateField: entry.defaultDateField || entry.dateFields?.[0] || null,
    dimensions: dims(entry),
    measures: measures(entry, user),
    filters: filtersOf(entry, seesMoney(user)),
  }));
}

// Report tabs and who sees them. Phase 2 adds `saved` and `dashboards`.
const TABS = [
  ['overview', () => true],
  ['revenue', seesMoney],
  ['pipeline', seesMoney],
  ['clients', () => true],
  ['projects', () => true],
  ['teams', () => true],
  ['calendar', (user) => ['manager', 'admin', 'superadmin'].includes(user.role)],
  ['documents', () => true],
  ['messaging', (user) => ['admin', 'superadmin'].includes(user.role)],
  ['activity', (user) => ['admin', 'superadmin'].includes(user.role)],
];
export const tabsFor = (user) => TABS.filter(([, visible]) => visible(user)).map(([key]) => key);
