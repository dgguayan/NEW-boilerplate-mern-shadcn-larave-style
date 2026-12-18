// Views: how a saved report, a dashboard widget or a stored copy of one is drawn. Several cards share one special
// report and differ only in which list or column they show ("Top clients" and "Collected vs invoiced" both come from
// the revenue summary), so a saved config names the view it was saved from. The frontend keeps a registry with the
// same keys (frontend/src/components/reports/views.jsx); a test there checks the two lists match.
//
// A view is presentation. It never changes which data is fetched or who may see it, with one exception: an
// `asOf` view ("projects by status, right now") supplies the hidden `_asOf` date field and a fixed "today" range
// itself, so the reader can neither change that nor send a hidden field of their own.
//
// `lists` are the extra top-level lists of a special report's result the view draws, and `meta` the extra keys of
// its `meta`. A stored copy or a share link keeps exactly those for the view it carries, and no others.
const view = (dataset, extra = {}) => Object.freeze({ dataset, lists: [], meta: [], ...extra });

export const VIEWS = Object.freeze({
  'revenue.collectedVsInvoiced': view('revenueSummary'),
  'revenue.outstanding': view('revenueSummary'),
  'revenue.topClients': view('revenueSummary', { lists: ['topClients'] }),
  'revenue.topLifetime': view('revenueSummary', { lists: ['topLifetime'] }),
  'pipeline.funnel': view('pipelineFunnel'),
  'pipeline.lostReasons': view('pipelineFunnel', { lists: ['lostReasons'] }),
  'clients.lifecycle': view('clientLifecycle'),
  'clients.atRisk': view('clientHealth', { lists: ['atRisk'] }),
  'clients.noContact': view('clientHealth', { lists: ['noContact'], meta: ['noContactDays'] }),
  'projects.budget': view('projectBudget'),
  'teams.workload': view('teamWorkload'),
  'calendar.weekday': view('calendar', { meta: ['perWeekday'] }),
  'calendar.category': view('calendar', { meta: ['perCategory'] }),
  'calendar.resources': view('calendar', { meta: ['resources'] }),
  'projects.byStatus': view('projects', { asOf: true }),
  'projects.byCategory': view('projects', { asOf: true }),
  'projects.overdue': view('projects', { asOf: true }),
});

/** Every extra list any view draws: what a stored copy cuts to its row cap. */
export const ALL_LISTS = Object.freeze([...new Set(Object.values(VIEWS).flatMap((v) => v.lists))]);

const known = (key) => (typeof key === 'string' && Object.hasOwn(VIEWS, key) ? VIEWS[key] : null);

/** `true` for a config with no view, or one whose view exists and belongs to the config's dataset. */
export const viewFits = (config) => config?.view === undefined || known(config.view)?.dataset === config?.dataset;

/** The config's view when it is known and belongs to its dataset, else `undefined` (drawn plain). */
export const viewOf = (config) => (config?.view !== undefined && known(config.view)?.dataset === config?.dataset ? config.view : undefined);

/** A view key that is known, whatever report it was stored with (used on a stored copy that no longer has its config). */
export const knownView = (key) => (known(key) ? key : undefined);

export const listsOf = (key) => known(key)?.lists || [];
export const metaOf = (key) => known(key)?.meta || [];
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
