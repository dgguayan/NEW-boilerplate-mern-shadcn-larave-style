import { DateTime } from 'luxon';
import { ClientDeal, ClientInvoice, DEAL_STAGE_LIST, INVOICE_STATUSES, PAYMENT_METHODS } from '../../../models/Client.model.js';
import { cents, DEAL_STAGES, STAGE_PROBABILITY } from '../../clients/money.js';
import { register } from '../catalog.js';
import { datesOf, daysAs, drillDays, drillPath, NONE, pickFrom } from '../drill.js';
import { aggregate, changeOf, timeLabel } from '../engine.js';
import { buckets, INTERVALS } from '../range.js';
import { chooseCurrency, fail, idFilter, joinLiveClient, labels, orderedCurrencies, oid, round } from './shared.js';

const DAY = 86_400_000;
const EPSILON = Number.EPSILON;

// ---- Invoice totals inside MongoDB ----
// `invoiceTotals` (services/clients/money.js) rounds every line to cents; Math.round(x * 100) / 100 is
// floor(x * 100 + 0.5) / 100 for the same doubles, so the same arithmetic runs here and the figures match.
const centsOf = (x) => ({ $divide: [{ $floor: { $add: [{ $multiply: [{ $add: [x, EPSILON] }, 100] }, 0.5] } }, 100] });
// Adds `total` (as invoiceTotals computes it) and `paid` to each invoice.
export const invoiceMoney = () => [
  {
    $addFields: {
      _lines: {
        $map: {
          input: { $ifNull: ['$items', []] },
          as: 'i',
          in: {
            line: centsOf({ $multiply: [{ $ifNull: ['$$i.quantity', 0] }, { $ifNull: ['$$i.unitPrice', 0] }] }),
            rate: { $ifNull: ['$$i.taxRate', 0] },
          },
        },
      },
    },
  },
  {
    $addFields: {
      _tax: { $map: { input: '$_lines', as: 'l', in: centsOf({ $divide: [{ $multiply: ['$$l.line', '$$l.rate'] }, 100] }) } },
      paid: centsOf({ $sum: { $ifNull: ['$payments.amount', []] } }),
    },
  },
  {
    $addFields: {
      total: centsOf({ $subtract: [{ $add: [centsOf({ $sum: '$_lines.line' }), centsOf({ $sum: '$_tax' })] }, centsOf({ $ifNull: ['$discount', 0] })] }),
    },
  },
  { $project: { _lines: 0, _tax: 0 } },
];

const liveInvoices = (user, extra = {}) => ({
  tenantId: oid(user.tenantId), ...extra,
});

const clientFilter = (filters) => {
  const client = idFilter(filters, 'client');
  return client ? { clientId: client } : {};
};
const currencyFilter = (filters) => (filters.currency ? { currency: String(filters.currency) } : {});

// ---- deals ----
register({
  key: 'deals',
  label: 'Deals',
  module: 'clients',
  kind: 'dataset',
  money: true,
  source: async (user) => ({
    model: ClientDeal,
    match: { tenantId: user.tenantId },
    pre: [...joinLiveClient(user), { $addFields: { clientSource: '$_client.source' } }],
  }),
  currencyPath: 'currency',
  earlyDate: { createdAt: 'createdAt', closedAt: 'closedAt', expectedCloseAt: 'expectedCloseAt' },
  dateFields: ['createdAt', 'closedAt', 'expectedCloseAt'],
  defaultDateField: 'createdAt',
  dimensions: {
    stage: { label: 'Stage', kind: 'enum', path: 'stage', labels: labels(DEAL_STAGE_LIST) },
    owner: { label: 'Owner', kind: 'ref', path: 'ownerId', ref: 'User' },
    client: { label: 'Client', kind: 'ref', path: 'clientId', ref: 'Client' },
    source: { label: 'Client source', kind: 'enum', path: 'clientSource', labels: labels(['referral', 'website', 'event', 'outbound', 'partner', 'other']) },
  },
  measures: {
    count: { label: 'Deals', op: 'count', format: 'number' },
    value: { label: 'Deal value', op: 'sum', path: 'value', money: true, format: 'money' },
    avgValue: { label: 'Average deal value', op: 'avg', path: 'value', money: true, format: 'money' },
  },
  filters: ['stage', 'owner', 'client', 'source', 'currency'],
  drill: (keys, query = {}) => {
    const pick = pickFrom(keys, query);
    // A currency filter only narrows money, so a count's link doesn't carry it.
    return drillPath('/clients/pipeline', {
      stage: pick('stage'), owner: pick('owner'), client: pick('client'), source: pick('source'), currency: keys.currency,
      ...datesOf({ createdAt: 'created', closedAt: 'closed', expectedCloseAt: 'expected' }, 'createdAt', keys, query),
    });
  },
});

// ---- invoices ----
register({
  key: 'invoices',
  label: 'Invoices',
  module: 'clients',
  kind: 'dataset',
  money: true,
  source: async (user) => ({ model: ClientInvoice, match: { tenantId: user.tenantId }, pre: [...joinLiveClient(user), ...invoiceMoney()] }),
  currencyPath: 'currency',
  earlyDate: { issueDate: 'issueDate', dueDate: 'dueDate' },
  dateFields: ['issueDate', 'dueDate'],
  defaultDateField: 'issueDate',
  dimensions: {
    status: { label: 'Status', kind: 'enum', path: 'status', labels: labels(INVOICE_STATUSES) },
    client: { label: 'Client', kind: 'ref', path: 'clientId', ref: 'Client' },
    currency: { label: 'Currency', kind: 'enum', path: 'currency' },
  },
  measures: {
    count: { label: 'Invoices', op: 'count', format: 'number' },
    // Computed in the aggregation (see invoiceMoney), matching invoiceTotals to the cent.
    total: { label: 'Invoice total', op: 'sum', path: 'total', money: true, format: 'money' },
  },
  filters: ['status', 'client', 'currency'],
  drill: (keys, query = {}) => {
    const pick = pickFrom(keys, query);
    return drillPath('/clients/invoices', {
      status: pick('status'), client: pick('client'), currency: pick('currency'),
      ...datesOf({ issueDate: 'issued', dueDate: 'due' }, 'issueDate', keys, query),
    });
  },
});

// ---- payments (one row per payment, never on a void invoice) ----
register({
  key: 'payments',
  label: 'Payments',
  module: 'clients',
  kind: 'dataset',
  money: true,
  source: async (user) => ({
    model: ClientInvoice,
    match: { tenantId: user.tenantId, status: { $ne: 'void' } },
    pre: [
      ...joinLiveClient(user),
      { $unwind: '$payments' },
      { $addFields: { amount: '$payments.amount', paidAt: '$payments.paidAt', method: '$payments.method' } },
    ],
  }),
  currencyPath: 'currency',
  earlyDate: { paidAt: 'payments.paidAt' },
  dateFields: ['paidAt'],
  defaultDateField: 'paidAt',
  dimensions: {
    method: { label: 'Method', kind: 'enum', path: 'method', labels: labels(PAYMENT_METHODS) },
    client: { label: 'Client', kind: 'ref', path: 'clientId', ref: 'Client' },
  },
  measures: { amount: { label: 'Collected', op: 'sum', path: 'amount', money: true, format: 'money' } },
  filters: ['method', 'client', 'currency'],
  // A payment is listed as the invoice it was made on.
  drill: (keys, query = {}) => {
    const pick = pickFrom(keys, query);
    return drillPath('/clients/invoices', { method: pick('method'), client: pick('client'), currency: keys.currency, ...datesOf({ paidAt: 'paid' }, 'paidAt', keys, query) });
  },
});

// Deals visible to this viewer, narrowed by the shared special-report filters.
const dealBase = (user, filters, extra = {}) => [
  { $match: { tenantId: oid(user.tenantId), ...currencyFilter(filters), ...clientFilter(filters), ...extra, ...(idFilter(filters, 'owner') && { ownerId: idFilter(filters, 'owner') }) } },
  ...joinLiveClient(user),
];

const stageLabel = labels(DEAL_STAGE_LIST);

// ---- pipelineFunnel ----
const NO_REASON = 'No reason given';
register({
  key: 'pipelineFunnel',
  label: 'Pipeline funnel',
  module: 'clients',
  kind: 'special',
  money: true,
  dateFields: [],
  filters: ['owner', 'client', 'currency'],
  run: async ({ user, range, filters, query }) => {
    // A chosen currency narrows every figure here, the counts too, so every link carries it.
    const people = { owner: filters.owner, client: filters.client, currency: filters.currency };
    const closedDays = daysAs('closed', query);
    const span = (field) => ({ [field]: { $gte: range.start, $lt: range.end } });
    const [created, closed, reasons] = await Promise.all([
      aggregate(ClientDeal, [...dealBase(user, filters, span('createdAt')), { $group: { _id: { stage: '$stage', c: '$currency' }, n: { $sum: 1 }, value: { $sum: '$value' } } }]),
      aggregate(ClientDeal, [
        ...dealBase(user, filters, { ...span('closedAt'), stage: { $in: ['won', 'lost'] } }),
        { $group: { _id: { stage: '$stage', c: '$currency' }, n: { $sum: 1 }, value: { $sum: '$value' }, cycle: { $avg: { $subtract: ['$closedAt', '$createdAt'] } } } },
      ]),
      aggregate(ClientDeal, [...dealBase(user, filters, { ...span('closedAt'), stage: 'lost' }), { $group: { _id: '$lostReason', n: { $sum: 1 } } }]),
    ]);

    const counts = Object.fromEntries(DEAL_STAGES.map((s) => [s, 0]));
    const values = Object.fromEntries(DEAL_STAGES.map((s) => [s, {}]));
    const totalByCurrency = {};
    for (const row of created) {
      counts[row._id.stage] += row.n;
      if (row._id.c) {
        values[row._id.stage][row._id.c] = round((values[row._id.stage][row._id.c] || 0) + row.value);
        totalByCurrency[row._id.c] = (totalByCurrency[row._id.c] || 0) + row.value;
      }
    }
    const currencies = orderedCurrencies(totalByCurrency);
    const currency = chooseCurrency(filters.currency, totalByCurrency);
    // Deals have no stage history. A deal that reached a stage is counted there and in every later
    // open stage; a lost deal is only known to have entered the pipeline, so it counts as a lead.
    const total = DEAL_STAGES.reduce((n, s) => n + counts[s], 0);
    const openOrder = DEAL_STAGES.filter((s) => s !== 'lost');
    const reached = (stage) => {
      if (stage === 'lost') return counts.lost;
      const later = openOrder.slice(openOrder.indexOf(stage)).reduce((n, s) => n + counts[s], 0);
      return stage === 'lead' ? later + counts.lost : later;
    };
    const rows = DEAL_STAGES.map((stage) => ({
      stage,
      label: stageLabel[stage],
      count: counts[stage],
      value: currency ? values[stage][currency] || 0 : 0,
      values: values[stage],
      conversion: total ? round((reached(stage) / total) * 100, 1) : 0,
      // With no currency chosen the count is of every deal; the value is always of the deals in one currency.
      drill: drillPath('/clients/pipeline', { stage, ...people, ...daysAs('created', query) }),
      drills: { value: drillPath('/clients/pipeline', { stage, ...people, currency, ...daysAs('created', query) }) },
    }));

    const won = closed.filter((r) => r._id.stage === 'won');
    const wonCount = won.reduce((n, r) => n + r.n, 0);
    const lostCount = closed.filter((r) => r._id.stage === 'lost').reduce((n, r) => n + r.n, 0);
    const cycle = wonCount ? won.reduce((n, r) => n + r.cycle * r.n, 0) / wonCount / DAY : null;
    const avgByCurrency = Object.fromEntries(won.filter((r) => r._id.c).map((r) => [r._id.c, round(r.value / r.n)]));
    const reasonCounts = new Map();
    for (const r of reasons) {
      const key = String(r._id ?? '').trim() || NO_REASON;
      reasonCounts.set(key, (reasonCounts.get(key) || 0) + r.n);
    }
    return {
      rows,
      totals: {
        value: rows.reduce((n, r) => n + r.value, 0),
        deals: total,
        winRate: wonCount + lostCount ? round((wonCount / (wonCount + lostCount)) * 100, 1) : null,
        avgCycleDays: cycle === null ? null : round(cycle, 1),
        avgDealValue: currency && avgByCurrency[currency] !== undefined ? avgByCurrency[currency] : null,
        avgDealValueByCurrency: avgByCurrency,
      },
      lostReasons: [...reasonCounts].map(([reason, count]) => ({
        reason, count, drill: drillPath('/clients/pipeline', { outcome: 'lost', reason: reason === NO_REASON ? NONE : reason, ...people, ...closedDays }),
      })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
      drills: {
        winRate: drillPath('/clients/pipeline', { outcome: 'closed', ...people, ...closedDays }),
        deals: drillPath('/clients/pipeline', { ...people, ...daysAs('created', query) }),
      },
      meta: { currency, currencies },
    };
  },
});

// ---- forecast ----
const PAST_DUE = 'past';
register({
  key: 'forecast',
  label: 'Revenue forecast',
  module: 'clients',
  kind: 'special',
  money: true,
  dateFields: [],
  filters: ['owner', 'client', 'currency'],
  run: async ({ user, filters, zone, now }) => {
    const first = DateTime.fromJSDate(now, { zone }).startOf('month');
    const months = Array.from({ length: 6 }, (_, i) => first.plus({ months: i }));
    const windowEnd = first.plus({ months: 6 }).toJSDate();
    // Every open deal expected before the six months are over: the past months together, each month, and those with no date.
    const deals = await aggregate(ClientDeal, [
      ...dealBase(user, filters, {
        stage: { $nin: ['won', 'lost'] },
        $or: [{ expectedCloseAt: null }, { expectedCloseAt: { $lt: windowEnd } }],
      }),
      { $project: { value: 1, currency: 1, stage: 1, probability: 1, expectedCloseAt: 1 } },
    ]);
    const before = (date) => date.minus({ days: 1 }).toISODate();
    const slots = [
      { month: PAST_DUE, label: 'Past due', values: {}, count: 0, expected: { expectedTo: before(first) } },
      ...months.map((m) => ({ month: m.toISODate(), label: m.toFormat('MMM yyyy'), values: {}, count: 0, expected: { expectedFrom: m.toISODate(), expectedTo: before(m.plus({ months: 1 })) } })),
      { month: null, label: 'No date', values: {}, count: 0, expected: { expected: NONE } },
    ];
    const byMonth = new Map(slots.map((s) => [s.month, s]));
    const totalByCurrency = {};
    for (const deal of deals) {
      const due = deal.expectedCloseAt ? DateTime.fromJSDate(deal.expectedCloseAt, { zone }) : null;
      const slot = byMonth.get(due && (due < first ? PAST_DUE : due.startOf('month').toISODate()));
      if (!slot || !deal.currency) continue;
      const weighted = cents((deal.value * (deal.probability ?? STAGE_PROBABILITY[deal.stage] ?? 0)) / 100);
      slot.values[deal.currency] = cents((slot.values[deal.currency] || 0) + weighted);
      slot.count += 1;
      totalByCurrency[deal.currency] = cents((totalByCurrency[deal.currency] || 0) + weighted);
    }
    const currency = chooseCurrency(filters.currency, totalByCurrency);
    const rows = slots.map(({ expected, ...s }) => ({
      ...s, value: currency ? s.values[currency] || 0 : 0,
      drill: drillPath('/clients/pipeline', { outcome: 'open', ...expected, currency, owner: filters.owner, client: filters.client, zone }),
    }));
    return {
      rows,
      totals: { value: currency ? totalByCurrency[currency] || 0 : 0, byCurrency: totalByCurrency },
      meta: { currency, currencies: orderedCurrencies(totalByCurrency) },
    };
  },
});

// ---- invoiceAgeing ----
const AGEING = ['current', '1-30', '31-60', '61-90', '90+'];
register({
  key: 'invoiceAgeing',
  label: 'Invoice ageing',
  module: 'clients',
  kind: 'special',
  money: true,
  dateFields: [],
  filters: ['client', 'currency'],
  run: async ({ user, filters, now }) => {
    // Days overdue = whole days since the due day ended (due + 24h, as isOverdue). Not yet overdue = current.
    const since = { $subtract: [now, { $add: ['$dueDate', DAY] }] };
    const days = { $floor: { $divide: [since, DAY] } };
    const rows = await aggregate(ClientInvoice, [
      { $match: liveInvoices(user, { status: 'sent', ...currencyFilter(filters), ...clientFilter(filters) }) },
      ...joinLiveClient(user),
      ...invoiceMoney(),
      { $addFields: { balance: centsOf({ $subtract: ['$total', '$paid'] }) } },
      { $match: { balance: { $gt: 0 } } },
      {
        $addFields: {
          bucket: {
            $switch: {
              branches: [
                { case: { $lt: [since, 0] }, then: 'current' },
                { case: { $lt: [days, 30] }, then: '1-30' },
                { case: { $lt: [days, 60] }, then: '31-60' },
                { case: { $lt: [days, 90] }, then: '61-90' },
              ],
              default: '90+',
            },
          },
        },
      },
      { $group: { _id: { b: '$bucket', c: '$currency' }, value: { $sum: '$balance' }, n: { $sum: 1 } } },
    ]);
    const totalByCurrency = {};
    const table = Object.fromEntries(AGEING.map((b) => [b, { values: {}, count: 0 }]));
    for (const r of rows) {
      if (!r._id.c) continue;
      table[r._id.b].values[r._id.c] = round(r.value);
      table[r._id.b].count += r.n;
      totalByCurrency[r._id.c] = round((totalByCurrency[r._id.c] || 0) + r.value);
    }
    const currency = chooseCurrency(filters.currency, totalByCurrency);
    return {
      rows: AGEING.map((bucket) => ({
        bucket,
        label: bucket === 'current' ? 'Current' : `${bucket} days`,
        value: currency ? table[bucket].values[currency] || 0 : 0,
        values: table[bucket].values,
        count: table[bucket].count,
        drill: drillPath('/clients/invoices', { ageing: bucket, currency, client: filters.client }),
      })),
      totals: { value: currency ? totalByCurrency[currency] || 0 : 0, byCurrency: totalByCurrency },
      meta: { currency, currencies: orderedCurrencies(totalByCurrency) },
    };
  },
});

// ---- revenueSummary ----
export const ISSUED = ['sent', 'paid']; // invoices that count as revenue: not draft, not void

async function revenueCells(user, filters, span, interval, zone) {
  const scope = { status: { $in: ISSUED }, ...currencyFilter(filters), ...clientFilter(filters) };
  const t = (field) => ({ $dateTrunc: { date: field, unit: interval, timezone: zone, startOfWeek: 'monday' } });
  const bounded = (field) => (span ? { [field]: { $gte: span.start, $lt: span.end } } : {});
  const [invoiced, collected] = await Promise.all([
    aggregate(ClientInvoice, [
      { $match: liveInvoices(user, { ...scope, ...bounded('issueDate') }) },
      ...joinLiveClient(user), ...invoiceMoney(),
      { $group: { _id: { t: t('$issueDate'), c: '$currency' }, value: { $sum: '$total' } } },
    ]),
    aggregate(ClientInvoice, [
      { $match: liveInvoices(user, { ...scope, ...bounded('payments.paidAt') }) },
      ...joinLiveClient(user),
      { $unwind: '$payments' },
      { $match: bounded('payments.paidAt') },
      { $group: { _id: { t: t('$payments.paidAt'), c: '$currency' }, value: { $sum: '$payments.amount' } } },
    ]),
  ]);
  return { invoiced, collected };
}

// Everything issued or paid before `before`, per currency: the outstanding balance the range starts from.
async function openingBalance(user, filters, before) {
  const scope = { status: { $in: ISSUED }, ...currencyFilter(filters), ...clientFilter(filters) };
  const [invoiced, collected] = await Promise.all([
    aggregate(ClientInvoice, [
      { $match: liveInvoices(user, { ...scope, issueDate: { $lt: before } }) },
      ...joinLiveClient(user), ...invoiceMoney(),
      { $group: { _id: '$currency', value: { $sum: '$total' } } },
    ]),
    aggregate(ClientInvoice, [
      { $match: liveInvoices(user, { ...scope, 'payments.paidAt': { $lt: before } }) },
      ...joinLiveClient(user),
      { $unwind: '$payments' },
      { $match: { 'payments.paidAt': { $lt: before } } },
      { $group: { _id: '$currency', value: { $sum: '$payments.amount' } } },
    ]),
  ]);
  const out = {};
  for (const r of invoiced) if (r._id) out[r._id] = round((out[r._id] || 0) + r.value);
  for (const r of collected) if (r._id) out[r._id] = round((out[r._id] || 0) - r.value);
  return out;
}

async function topClients(user, filters, currency, span) {
  if (!currency) return [];
  const rows = await aggregate(ClientInvoice, [
    { $match: liveInvoices(user, { status: { $in: ISSUED }, currency, ...clientFilter(filters), ...(span && { 'payments.paidAt': { $gte: span.start, $lt: span.end } }) }) },
    ...joinLiveClient(user),
    { $unwind: '$payments' },
    ...(span ? [{ $match: { 'payments.paidAt': { $gte: span.start, $lt: span.end } } }] : []),
    { $group: { _id: '$clientId', name: { $first: '$_client.name' }, revenue: { $sum: '$payments.amount' } } },
    { $sort: { revenue: -1, name: 1 } },
    { $limit: 10 },
  ]);
  return rows.map((r) => ({ client: { id: String(r._id), name: r.name }, revenue: round(r.revenue) }));
}

async function averageDaysToPay(user, filters, span) {
  const [row] = await aggregate(ClientInvoice, [
    { $match: liveInvoices(user, { status: { $in: ISSUED }, issueDate: { $gte: span.start, $lt: span.end }, ...currencyFilter(filters), ...clientFilter(filters) }) },
    ...joinLiveClient(user), ...invoiceMoney(),
    { $match: { $expr: { $and: [{ $gt: ['$total', 0] }, { $gte: ['$paid', '$total'] }] } } },
    { $group: { _id: null, days: { $avg: { $divide: [{ $subtract: [{ $max: '$payments.paidAt' }, '$issueDate'] }, DAY] } } } },
  ]);
  return row ? round(row.days, 1) : null;
}

const sumCells = (list) => {
  const byCurrency = {};
  for (const r of list) if (r._id.c) byCurrency[r._id.c] = round((byCurrency[r._id.c] || 0) + r.value);
  return byCurrency;
};

register({
  key: 'revenueSummary',
  label: 'Revenue summary',
  module: 'clients',
  kind: 'special',
  money: true,
  dateFields: [],
  filters: ['client', 'currency'],
  run: async ({ user, range, filters, zone, query, now }) => {
    const interval = query.interval || 'month';
    if (!INTERVALS.includes(interval)) throw fail('Unknown interval.');
    const list = buckets(range.start, range.end, interval, zone);
    const [cells, opening, daysToPay, previousCells] = await Promise.all([
      revenueCells(user, filters, range, interval, zone),
      openingBalance(user, filters, range.start),
      averageDaysToPay(user, filters, range),
      range.previous ? revenueCells(user, filters, range.previous, interval, zone) : null,
    ]);
    const invoicedTotal = sumCells(cells.invoiced.map((r) => ({ _id: { c: r._id.c }, value: r.value })));
    const collectedTotal = sumCells(cells.collected.map((r) => ({ _id: { c: r._id.c }, value: r.value })));
    const activity = {};
    for (const c of new Set([...Object.keys(invoicedTotal), ...Object.keys(collectedTotal)])) activity[c] = (invoicedTotal[c] || 0) + (collectedTotal[c] || 0);
    for (const c of Object.keys(opening)) activity[c] ??= 0;
    const currencies = orderedCurrencies(activity);
    const currency = chooseCurrency(filters.currency, activity);

    const at = (list_, key, c) => list_.filter((r) => r._id.c === c && r._id.t && DateTime.fromJSDate(r._id.t, { zone }).startOf(interval).toISODate() === key).reduce((n, r) => n + r.value, 0);
    const running = { ...opening };
    const rows = list.map((b) => {
      const byCurrency = {};
      for (const c of currencies) {
        const invoiced = round(at(cells.invoiced, b.key, c));
        const collected = round(at(cells.collected, b.key, c));
        running[c] = round((running[c] || 0) + invoiced - collected);
        byCurrency[c] = { invoiced, collected, outstanding: running[c] };
      }
      const mine = byCurrency[currency] || { invoiced: 0, collected: 0, outstanding: 0 };
      return { keys: { date: { value: b.key, label: timeLabel(b.key, interval, zone) } }, ...mine, value: mine.invoiced, byCurrency };
    });
    const byCurrency = Object.fromEntries(currencies.map((c) => [c, { invoiced: invoicedTotal[c] || 0, collected: collectedTotal[c] || 0, outstanding: rows.at(-1)?.byCurrency[c]?.outstanding || 0 }]));
    const mine = byCurrency[currency] || { invoiced: 0, collected: 0, outstanding: 0 };
    const [topClientsInRange, topLifetime] = await Promise.all([topClients(user, filters, currency, range), topClients(user, filters, currency, null)]);
    const out = {
      rows,
      totals: { ...mine, value: mine.invoiced, avgDaysToPay: daysToPay, byCurrency },
      topClients: topClientsInRange,
      topLifetime,
      drills: {
        invoiced: drillPath('/clients/invoices', { status: 'issued', currency, client: filters.client, ...daysAs('issued', query) }),
        // What is owed now is the balance at the end of the range only when the range hasn't ended.
        outstanding: drillPath('/clients/invoices', { status: 'unpaid', currency, client: filters.client }, [range.end <= now && 'dates']),
      },
      meta: { currency, currencies, interval },
    };
    if (previousCells) {
      const before = { invoiced: sumCells(previousCells.invoiced)[currency] || 0, collected: sumCells(previousCells.collected)[currency] || 0 };
      out.previousTotals = { ...before, value: before.invoiced };
      out.totals.change = changeOf(mine.invoiced, before.invoiced);
      out.totals.collectedChange = changeOf(mine.collected, before.collected);
    }
    return out;
  },
});
