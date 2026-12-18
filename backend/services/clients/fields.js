import { ClientField } from '../../models/Client.model.js';

const fail = (message, status) => Object.assign(new Error(message), { status });

export const TEXT_MAX = 500;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export const definitions = (tenantId) => ClientField.find({ tenantId }).sort({ order: 1, createdAt: 1 }).lean();

function checkValue(def, value) {
  const bad = (what) => fail(`“${def.label}” ${what}`, 422);
  switch (def.type) {
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw bad('must be a number');
      return value;
    case 'date':
      if (typeof value !== 'string' || !ISO_DATE.test(value) || Number.isNaN(Date.parse(value))) throw bad('must be a date like 2026-12-31');
      return value;
    case 'select':
      if (!def.options.includes(value)) throw bad(`must be one of ${def.options.join(', ')}`);
      return value;
    case 'url': {
      let ok = false;
      try { ok = typeof value === 'string' && ['http:', 'https:'].includes(new URL(value).protocol); } catch { /* not a URL */ }
      if (!ok) throw bad('must be a web address starting with http:// or https://');
      return value;
    }
    default:
      if (typeof value !== 'string') throw bad('must be text');
      if (value.length > TEXT_MAX) throw bad(`must be at most ${TEXT_MAX} characters`);
      return value;
  }
}

// Validates submitted custom values against the workspace's field definitions.
// Returns the values to set and the keys to clear (null or '' clears). Unknown keys are rejected.
export function checkCustom(defs, custom = {}) {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const set = {};
  const unset = [];
  for (const [key, value] of Object.entries(custom)) {
    const def = byKey.get(key);
    if (!def) throw fail(`Unknown custom field “${key}”`, 422);
    if (value === null || value === '') unset.push(key);
    else set[key] = checkValue(def, value);
  }
  return { set, unset };
}

// Values of fields that were removed stay stored but are no longer returned.
export function visibleCustom(defs, custom) {
  const out = {};
  for (const d of defs) if (custom && custom[d.key] !== undefined) out[d.key] = custom[d.key];
  return out;
}

export async function withVisibleCustom(tenantId, clients) {
  const defs = await definitions(tenantId);
  return clients.map((c) => ({ ...c, custom: visibleCustom(defs, c.custom) }));
}
