import { DateTime } from 'luxon';
import { seesMoney } from '../clients/access.js';
import { allowedRole, getEntry } from './catalog.js';
import { daysAs, drillPath } from './drill.js';
import { changeOf, runQuery } from './engine.js';
import { buckets, resolveRange } from './range.js';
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
  const pick = (list) => list.filter(Boolean);
  const zeros = () => buckets(range.start, range.end, interval, zone).map(() => 0);
  const series = (rows, currency) => {
    const mine = rows.filter((r) => !currency || r.currency === currency).map((r) => r.value);
    return mine.length ? mine : zeros();
  };
  const kpi = (key, label, format, { value = 0, previous = null, spark = [], drill, currency }) => ({
    key,
    label,
    value: round(value || 0),
    format,
    ...(format === 'money' && { currency: currency ?? null }),
    previous: compared && previous != null ? round(previous) : null,
    change: compared && previous != null ? changeOf(value || 0, previous) : null,
    spark,
    drill,
  });

  const days = (name) => daysAs(name, { range: rangeInput, zone });

  const moneyKpis = async () => {
    const [payments, ageing, funnel, funnelBefore] = await Promise.all([
      run({ dataset: 'payments', measure: 'amount', interval }),
      run({ dataset: 'invoiceAgeing', measure: 'value', filters: params.currency ? { currency: params.currency } : {} }),
      run({ dataset: 'pipelineFunnel', measure: 'value', compare: undefined }),
      compared ? run({ dataset: 'pipelineFunnel', measure: 'value', range: previousRange(), compare: undefined }) : null,
    ]);
    const collectedIn = params.currency || chooseCurrency(null, payments.totals.byCurrency || {});
    const owed = ageing.meta.currency || null;
    const overdue = sum(ageing.rows.filter((r) => r.bucket !== 'current').map((r) => r.value));
    return [
      kpi('collected', 'Collected', 'money', {
        currency: collectedIn,
        value: payments.totals.byCurrency?.[collectedIn],
        previous: payments.previousTotals ? payments.previousTotals.byCurrency?.[collectedIn] || 0 : null,
        spark: series(payments.rows, collectedIn),
        drill: drillPath('/clients/invoices', { currency: collectedIn, ...days('paid') }),
      }),
      kpi('outstanding', 'Outstanding', 'money', { currency: owed, value: ageing.totals.value, drill: drillPath('/clients/invoices', { status: 'unpaid', currency: owed }) }),
      kpi('overdue', 'Overdue', 'money', { currency: owed, value: overdue, drill: drillPath('/clients/invoices', { status: 'overdue', currency: owed }) }),
      kpi('winRate', 'Win rate', 'percent', {
        value: funnel.totals.winRate ?? 0,
        previous: funnelBefore ? funnelBefore.totals.winRate ?? 0 : null,
        drill: funnel.drills.winRate,
      }),
    ];
  };

  const [moneyList, lifecycle, health, active, late, completed, events] = await Promise.all([
    money ? moneyKpis() : [],
    run({ dataset: 'clientLifecycle', measure: 'value', interval }),
    run({ dataset: 'clientHealth', measure: 'value', compare: undefined }),
    // "Right now": the hidden `_asOf` date field matches today's range, so only the filters decide.
    run({ dataset: 'projects', measure: 'count', dateField: '_asOf', range: { preset: 'today' }, compare: undefined, filters: { status: 'active' } }),
    run({ dataset: 'projects', measure: 'count', dateField: '_asOf', range: { preset: 'today' }, compare: undefined, filters: { status: 'active', overdue: true } }),
    run({ dataset: 'teamTasks', measure: 'count', dateField: 'completedAt', interval, filters: { status: 'completed' } }),
    hasCalendar ? run({ dataset: 'calendar', measure: 'count' }) : null,
  ]);

  return {
    kpis: pick([
      ...moneyList,
      kpi('newClients', 'New clients', 'number', {
        value: lifecycle.totals.new,
        previous: lifecycle.previousTotals ? lifecycle.previousTotals.new : null,
        spark: lifecycle.rows.map((r) => r.new),
        drill: lifecycle.drills.new,
      }),
      kpi('atRiskClients', 'At-risk clients', 'number', { value: health.totals.atRisk, drill: drillPath('/clients', { health: 'at_risk' }) }),
      kpi('activeProjects', 'Active projects', 'number', { value: active.totals.value, drill: drillPath('/projects', { status: 'active' }) }),
      kpi('overdueProjects', 'Overdue projects', 'number', { value: late.totals.value, drill: drillPath('/projects', { status: 'active', overdue: 1 }) }),
      kpi('tasksCompleted', 'Tasks completed', 'number', {
        value: completed.totals.value,
        previous: completed.previousTotals ? completed.previousTotals.value : null,
        spark: series(completed.rows),
        drill: drillPath('/teams', {}, ['tasks']),
      }),
      events && kpi('eventsHeld', 'Events held', 'number', {
        value: events.totals.value,
        previous: events.previousTotals ? events.previousTotals.value : null,
        spark: events.rows.map((r) => r.value),
        drill: events.meta.insights,
      }),
    ]),
  };
}
