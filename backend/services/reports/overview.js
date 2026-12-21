import { DateTime } from 'luxon';
import { seesMoney } from '../clients/access.js';
import { allowedRole, getEntry } from './catalog.js';
import { daysAs, drillPath } from './drill.js';
import { changeOf, runQuery } from './engine.js';
import { buckets, resolveRange } from './range.js';
import logger from '../../utils/logger.js';
import { chooseCurrency, round } from './datasets/shared.js';

const DAY = 86_400_000;
const sum = (list) => list.reduce((n, v) => n + v, 0);

// About a dozen points per sparkline, whatever the range.
const intervalFor = (range) => {
  const days = (range.end - range.start) / DAY;
  if (days <= 31) return 'day';
  if (days <= 120) return 'week';
  return 'month';
};

/**
 * The headline numbers on the Overview tab. Every figure comes from a report the other tabs run
 * (runQuery and the special reports), so a KPI and its tab always agree. A KPI that describes
 * "right now" (outstanding, at risk, active projects) has no previous period and no sparkline.
 */
export async function overview(user, params = {}, { now = new Date() } = {}) {
  const zone = params.zone || 'UTC';
  const rangeInput = params.from && params.to ? { from: params.from, to: params.to } : { preset: params.range || 'last90' };
  const compare = params.compare || undefined;
  const range = resolveRange({ ...rangeInput, compare }, zone, now);
  const base = { range: rangeInput, compare, zone };
  const interval = intervalFor(range);
  const run = (query) => runQuery(user, { ...base, ...query }, { now });
  const money = seesMoney(user);
  const hasCalendar = allowedRole(getEntry('calendar'), user);
  const compared = Boolean(range.previous);

  // The previous period as plain days in the viewer's zone, for reports that do not compare themselves.
  const previousRange = () => ({
    from: DateTime.fromJSDate(range.previous.start, { zone }).toISODate(),
    to: DateTime.fromJSDate(range.previous.end, { zone }).minus({ days: 1 }).toISODate(),
  });
  const zeros = () => buckets(range.start, range.end, interval, zone).map(() => 0);
  const series = (rows, currency) => {
    const mine = rows.filter((r) => !currency || r.currency === currency).map((r) => r.value);
    return mine.length ? mine : zeros();
  };
  // A null value has no figure (a win rate with nothing closed): it stays null, which is shown as “—”.
  const kpi = (key, label, format, { value = 0, previous = null, spark = [], drill, currency }) => ({
    key,
    label,
    value: value === null ? null : round(value || 0),
    format,
    ...((format === 'money' || currency) && { currency: currency ?? null }),
    previous: compared && previous != null ? round(previous) : null,
    change: compared && previous != null && value !== null ? changeOf(value || 0, previous) : null,
    spark,
    drill,
  });

  const days = (name) => daysAs(name, { range: rangeInput, zone });

  // Each figure loads by itself: one that fails says so in its own place (`failed`) and takes nothing else with it.
  const errors = [];
  const figure = async (key, label, format, load) => {
    try {
      return kpi(key, label, format, await load());
    } catch (err) {
      errors.push(err);
      logger.error({ message: 'Overview figure failed', figure: key, error: err.message });
      return { key, label, value: null, format, ...(format === 'money' && { currency: params.currency || null }), previous: null, change: null, spark: [], drill: null, failed: true };
    }
  };
  // Two figures can read one report: it runs once.
  const asked = new Map();
  const shared = (name, query) => {
    if (!asked.has(name)) asked.set(name, run(query));
    return asked.get(name);
  };
  const ageing = () => shared('ageing', { dataset: 'invoiceAgeing', measure: 'value', filters: params.currency ? { currency: params.currency } : {} });
  // "Right now": the hidden `_asOf` date field matches today's range, so only the filters decide.
  const projects = (filters) => run({ dataset: 'projects', measure: 'count', dateField: '_asOf', range: { preset: 'today' }, compare: undefined, filters });

  const kpis = await Promise.all([
    money && figure('collected', 'Collected', 'money', async () => {
      const payments = await run({ dataset: 'payments', measure: 'amount', interval });
      const currency = params.currency || chooseCurrency(null, payments.totals.byCurrency || {}) || payments.meta.currencies?.[0];
      return {
        currency,
        value: payments.totals.byCurrency?.[currency],
        previous: payments.previousTotals ? payments.previousTotals.byCurrency?.[currency] || 0 : null,
        spark: series(payments.rows, currency),
        drill: drillPath('/clients/invoices', { currency, ...days('paid') }),
      };
    }),
    money && figure('outstanding', 'Outstanding', 'money', async () => {
      const owed = await ageing();
      const currency = owed.meta.currency || null;
      return { currency, value: owed.totals.value, drill: drillPath('/clients/invoices', { status: 'unpaid', currency }) };
    }),
    money && figure('overdue', 'Overdue', 'money', async () => {
      const owed = await ageing();
      const currency = owed.meta.currency || null;
      return { currency, value: sum(owed.rows.filter((r) => r.bucket !== 'current').map((r) => r.value)), drill: drillPath('/clients/invoices', { status: 'overdue', currency }) };
    }),
    money && figure('winRate', 'Win rate', 'percent', async () => {
      const query = { dataset: 'pipelineFunnel', measure: 'value', compare: undefined, filters: params.currency ? { currency: params.currency } : {} };
      const [funnel, before] = await Promise.all([
        run(query),
        compared ? run({ ...query, range: previousRange() }) : null,
      ]);
      // Nothing closed is no win rate, not 0%.
      return { currency: params.currency, value: funnel.totals.winRate ?? null, previous: before?.totals.winRate ?? null, drill: funnel.drills.winRate };
    }),
    figure('newClients', 'New clients', 'number', async () => {
      const lifecycle = await run({ dataset: 'clientLifecycle', measure: 'value', interval });
      return { value: lifecycle.totals.new, previous: lifecycle.previousTotals ? lifecycle.previousTotals.new : null, spark: lifecycle.rows.map((r) => r.new), drill: lifecycle.drills.new };
    }),
    figure('atRiskClients', 'At-risk clients', 'number', async () => {
      const health = await run({ dataset: 'clientHealth', measure: 'value', compare: undefined });
      return { value: health.totals.atRisk, drill: drillPath('/clients', { health: 'at_risk' }) };
    }),
    figure('activeProjects', 'Active projects', 'number', async () => ({ value: (await projects({ status: 'active' })).totals.value, drill: drillPath('/projects', { status: 'active' }) })),
    figure('overdueProjects', 'Overdue projects', 'number', async () => ({ value: (await projects({ status: 'active', overdue: true })).totals.value, drill: drillPath('/projects', { status: 'active', overdue: 1 }) })),
    figure('tasksCompleted', 'Tasks completed', 'number', async () => {
      const completed = await run({ dataset: 'teamTasks', measure: 'count', dateField: 'completedAt', interval, filters: { status: 'completed' } });
      return { value: completed.totals.value, previous: completed.previousTotals ? completed.previousTotals.value : null, spark: series(completed.rows), drill: drillPath('/teams', {}, ['tasks']) };
    }),
    hasCalendar && figure('eventsHeld', 'Events held', 'number', async () => {
      const events = await run({ dataset: 'calendar', measure: 'count' });
      return { value: events.totals.value, previous: events.previousTotals ? events.previousTotals.value : null, spark: events.rows.map((r) => r.value), drill: events.meta.insights };
    }),
  ]);
  const list = kpis.filter(Boolean);
  // Nothing at all could be read: that is the page's problem, with its message and “Retry”, not ten small ones.
  if (errors.length === list.length) throw errors[0];
  return { kpis: list };
}
