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
    // A date field starting with an underscore is for built-in reports only (the overview's snapshots).
    dateFields: (entry.dateFields || []).filter((f) => !f.startsWith('_')),
    defaultDateField: entry.defaultDateField || entry.dateFields?.[0] || null,
    dimensions: dims(entry),
    measures: measures(entry, user),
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
