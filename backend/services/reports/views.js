// Views: how a saved report, a dashboard widget or a stored copy of one is drawn. Several cards share one special
// report and differ only in which list or column they show ("Top clients" and "Collected vs invoiced" both come from
// the revenue summary), so a saved config names the view it was saved from. The frontend keeps a registry with the
// same keys (frontend/src/components/reports/views.jsx); a test there checks the two lists match.
//
// A view is presentation. It never changes which data is fetched or who may see it, with one exception: an
// `asOf` view ("projects by status, right now") supplies the hidden `_asOf` date field and a fixed "today" range
// itself, so the reader can neither change that nor send a hidden field of their own.
//
// What a stored copy or a share link keeps of a result is decided per view, from what that card draws and nothing
// more (a share carries only what its card shows):
//   rows, totals   the fields of a row and of the totals the card reads ([] when it draws none: rows and totals go out empty)
//   lists          the extra top-level lists of a special report's result the card draws (top clients, clients at risk...)
//   meta           the keys of `meta` the card reads (the currency, the interval, the weekday counts...)
//   text           the fields whose text is let through for this card only (a person's name, their availability)
// A report with no view keeps the general allow-list in share.js.
const view = (dataset, extra = {}) => Object.freeze({ dataset, rows: [], totals: [], lists: [], meta: [], text: [], ...extra });
const MONEY = ['currency', 'currencies', 'interval'];
// A money measure ("Projects by status" with Budget) has a currency on each row and the list of currencies in meta, or
// euros would be drawn as dollars and added to them.
const AS_OF = { asOf: true, rows: ['keys', 'value', 'currency'], meta: ['format', 'dims', 'currency', 'currencies'] };

export const VIEWS = Object.freeze({
  'revenue.collectedVsInvoiced': view('revenueSummary', { rows: ['keys', 'invoiced', 'collected'], meta: MONEY }),
  'revenue.outstanding': view('revenueSummary', { rows: ['keys', 'outstanding'], meta: MONEY }),
  'revenue.topClients': view('revenueSummary', { lists: ['topClients'], meta: ['currency', 'currencies'] }),
  'revenue.topLifetime': view('revenueSummary', { lists: ['topLifetime'], meta: ['currency', 'currencies'] }),
  'pipeline.funnel': view('pipelineFunnel', { rows: ['stage', 'label', 'count'] }),
  'pipeline.lostReasons': view('pipelineFunnel', { lists: ['lostReasons'] }),
  'clients.lifecycle': view('clientLifecycle', { rows: ['keys', 'new', 'churned', 'reactivated', 'net'], meta: ['interval', 'historyStart'] }),
  'clients.atRisk': view('clientHealth', { lists: ['atRisk'], text: ['ownerName'] }),
  'clients.noContact': view('clientHealth', { lists: ['noContact'] }),
  'projects.budget': view('projectBudget', { rows: ['project', 'client', 'budget', 'spent', 'usedPct', 'invoiced', 'overBudget'], meta: ['currency', 'currencies'] }),
  'teams.workload': view('teamWorkload', { rows: ['label', 'availability', 'open', 'blocked', 'overdue', 'completed'], text: ['availability'] }),
  'calendar.weekday': view('calendar', { meta: ['perWeekday'] }),
  'calendar.category': view('calendar', { meta: ['perCategory'] }),
  'calendar.resources': view('calendar', { meta: ['resources'] }),
  'projects.byStatus': view('projects', AS_OF),
  'projects.byCategory': view('projects', AS_OF),
  'projects.overdue': view('projects', AS_OF),
});

/** Every extra list any view draws: what a stored copy cuts to its row cap. */
export const ALL_LISTS = Object.freeze([...new Set(Object.values(VIEWS).flatMap((v) => v.lists))]);
/** The lists a view keeps in `meta` (weekday counts, resources...), cut to the same cap. */
export const META_LISTS = Object.freeze(['perWeekday', 'perCategory', 'resources']);

const known = (key) => (typeof key === 'string' && Object.hasOwn(VIEWS, key) ? VIEWS[key] : null);

/** `true` for a config with no view, or one whose view exists and belongs to the config's dataset. */
export const viewFits = (config) => config?.view === undefined || known(config.view)?.dataset === config?.dataset;

/** The config's view when it is known and belongs to its dataset, else `undefined` (drawn plain). */
export const viewOf = (config) => (config?.view !== undefined && known(config.view)?.dataset === config?.dataset ? config.view : undefined);

/** A view key that is known, whatever report it was stored with (used on a stored copy that no longer has its config). */
export const knownView = (key) => (known(key) ? key : undefined);

export const listsOf = (key) => known(key)?.lists || [];
/** What a share carries of a view's result: `{ rows, totals, lists, meta, text }`, or null for none or a view this server doesn't know. */
export const fieldsOf = (key) => known(key) || null;
export const isAsOf = (key) => Boolean(known(key)?.asOf);

/**
 * The query as it runs. An "as of now" view reads every record as it stands today: its date field and range are
 * fixed here, whatever the config or the reader sent, and it has no comparison or time buckets.
 */
export function applyView(query) {
  if (!isAsOf(viewOf(query))) return query;
  const { compare, interval, ...rest } = query;
  return { ...rest, dateField: '_asOf', range: { preset: 'today' } };
}
