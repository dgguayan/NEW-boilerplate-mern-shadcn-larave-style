import { DateTime } from 'luxon';
import { Client, ClientInvoice } from '../../../models/Client.model.js';
import Project from '../../../models/Project.model.js';
import User from '../../../models/User.model.js';
import { TeamMember, TeamTask } from '../../../models/Team.model.js';
import { currentMember } from '../../teams/access.js';
import { projectFilter, visibleWorkTeamIds } from '../../teams/work.js';
import { getAnalytics } from '../../analytics.service.js';
import { register } from '../catalog.js';
import { datesOf, drillDays, drillPath, NONE, pickFrom } from '../drill.js';
import { aggregate, changeOf, TEXT_KEY } from '../engine.js';
import { chooseCurrency, idFilter, joinLiveClient, labels, oid, orderedCurrencies, round } from './shared.js';
import { invoiceMoney, ISSUED } from './sales.js';

const ROW_CAP = 50;
const HEX_ID = /^[0-9a-f]{24}$/i;
const isTrue = (v) => v === true || v === 'true';
const isText = (v) => typeof v === 'string' && v.startsWith(TEXT_KEY);
const flagOf = (v) => (v == null || v === '' || v === '__other' ? v : isTrue(v) ? 1 : 0);

// ---- projects ----
// Everything projectFilter allows (role user: their own). Its ids are strings; an aggregate does not cast them.
const projectMatch = (user, extra = {}) => {
  const match = { ...projectFilter(user), ...extra };
  match.tenantId = oid(match.tenantId);
  if (match.createdBy) match.createdBy = oid(match.createdBy);
  return match;
};

// Adds the linked client's currency (else USD), a stable client group key, and the overdue flag.
const projectFields = (user, now = new Date()) => [
  // A plain _id join (fast); the tenant check below keeps another workspace's client out.
  { $lookup: { from: Client.collection.name, localField: 'clientId', foreignField: '_id', as: '_c' } },
  { $addFields: { _c: { $filter: { input: '$_c', cond: { $eq: ['$$this.tenantId', oid(user.tenantId)] } } } } },
  {
    $addFields: {
      currency: { $ifNull: [{ $arrayElemAt: ['$_c.currency', 0] }, 'USD'] },
      clientName: { $arrayElemAt: ['$_c.name', 0] },
      // The moment of the query: a hidden date field, so the overview can ask "right now" through the engine.
      _asOf: now,
      // A linked client groups by id; a plain-text client groups by its text.
      clientKey: { $cond: [{ $ne: [{ $ifNull: ['$clientId', null] }, null] }, '$clientId', { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$client', ''] } }, 0] }, { $concat: [TEXT_KEY, '$client'] }, null] }] },
      overdue: { $and: [{ $eq: [{ $ifNull: ['$completedAt', null] }, null] }, { $ne: [{ $ifNull: ['$dueDate', null] }, null] }, { $lt: ['$dueDate', now] }] },
    },
  },
  { $project: { _c: 0 } },
];

register({
  key: 'projects',
  label: 'Projects',
  module: 'projects',
  kind: 'dataset',
  money: false,
  source: async (user) => ({ model: Project, match: projectMatch(user), pre: projectFields(user) }),
  currencyPath: 'currency',
  earlyDate: { createdAt: 'createdAt', dueDate: 'dueDate', completedAt: 'completedAt' },
  dateFields: ['createdAt', 'dueDate', 'completedAt', '_asOf'],
  plainDates: ['dueDate'],
  defaultDateField: 'createdAt',
  dimensions: {
    status: { label: 'Status', kind: 'enum', path: 'status', labels: labels(['active', 'inactive', 'archived']) },
    category: { label: 'Category', kind: 'enum', path: 'category', labels: labels(['development', 'design', 'marketing', 'infrastructure', 'research']) },
    priority: { label: 'Priority', kind: 'enum', path: 'priority', labels: labels(['low', 'medium', 'high', 'critical']) },
    client: { label: 'Client', kind: 'ref', path: 'clientKey', ref: 'Client' },
    owner: { label: 'Owner', kind: 'ref', path: 'createdBy', ref: 'User' },
    overdue: { label: 'Overdue', kind: 'bool', path: 'overdue' },
  },
  measures: {
    count: { label: 'Projects', op: 'count', format: 'number' },
    budget: { label: 'Budget', op: 'sum', path: 'budget', money: true, format: 'money' },
    spent: { label: 'Spent', op: 'sum', path: 'spent', money: true, format: 'money' },
  },
  filters: ['status', 'category', 'priority', 'client', 'owner', 'overdue'],
  drill: (keys, query = {}) => {
    const pick = pickFrom(keys, query);
    const client = pick('client');
    return drillPath('/projects', {
      status: pick('status'), category: pick('category'), priority: pick('priority'),
      ...(isText(client) ? { clientText: client.slice(TEXT_KEY.length) } : { client }),
      ownerId: pick('owner'), overdue: flagOf(pick('overdue')),
      ...datesOf({ createdAt: 'created', dueDate: 'due', completedAt: 'completed' }, 'createdAt', keys, query),
      // The page doesn't know a project's currency (it is its client's).
    }, [keys.currency && !keys.onlyCurrency && 'currency']);
  },
});

// ---- projectBudget ----
register({
  key: 'projectBudget',
  label: 'Project budgets',
  module: 'projects',
  kind: 'special',
  money: true,
  dateFields: [],
  filters: ['client', 'currency'],
  run: async ({ user, range, filters, now }) => {
    const client = idFilter(filters, 'client');
    const scoped = [{ $match: projectMatch(user, { budget: { $gt: 0 }, ...(client && { clientId: client }) }) }, ...projectFields(user, now)];
    const totalRows = await aggregate(Project, [...scoped, { $group: { _id: '$currency', budget: { $sum: '$budget' }, spent: { $sum: '$spent' }, n: { $sum: 1 } } }]);
    const budgetBy = Object.fromEntries(totalRows.map((r) => [r._id, round(r.budget)]));
    const currency = chooseCurrency(filters.currency, budgetBy);
    const mine = totalRows.find((r) => r._id === currency);
    const projects = currency ? await aggregate(Project, [
      ...scoped,
      { $match: { currency } },
      { $addFields: { usedPct: { $multiply: [{ $divide: ['$spent', '$budget'] }, 100] } } },
      { $sort: { usedPct: -1, title: 1, _id: 1 } },
      { $limit: ROW_CAP },
      { $project: { title: 1, clientId: 1, client: 1, clientName: 1, budget: 1, spent: 1, usedPct: 1 } },
    ]) : [];
    // Invoices of the linked client issued in the range, in the project's currency. A client's invoices
    // are shown against each of its projects.
    const clientIds = [...new Set(projects.filter((p) => p.clientId).map((p) => String(p.clientId)))].map(oid);
    const invoiced = clientIds.length ? await aggregate(ClientInvoice, [
      { $match: { tenantId: oid(user.tenantId), clientId: { $in: clientIds }, currency, status: { $in: ISSUED }, issueDate: { $gte: range.start, $lt: range.end } } },
      ...joinLiveClient(user), ...invoiceMoney(),
      { $group: { _id: '$clientId', total: { $sum: '$total' } } },
    ]) : [];
    const invoicedBy = new Map(invoiced.map((r) => [String(r._id), round(r.total)]));
    const rows = projects.map((p) => ({
      project: { id: String(p._id), title: p.title },
      client: p.clientId ? { id: String(p.clientId), name: p.clientName || 'Deleted' } : (p.client ? { id: null, name: p.client } : null),
      currency,
      budget: round(p.budget),
      spent: round(p.spent),
      usedPct: round(p.usedPct, 1),
      invoiced: p.clientId ? invoicedBy.get(String(p.clientId)) || 0 : 0,
      overBudget: p.spent > p.budget,
      label: p.title,
      value: round(p.spent),
      values: { [currency]: round(p.spent) },
      count: 1,
      drill: drillPath('/projects', { project: p._id }),
    }));
    return {
      rows,
      totals: { value: mine ? round(mine.spent) : 0, budget: mine ? round(mine.budget) : 0, spent: mine ? round(mine.spent) : 0, projects: mine?.n || 0, byCurrency: budgetBy },
      truncated: (mine?.n || 0) > ROW_CAP,
      meta: { currency, currencies: orderedCurrencies(budgetBy) },
    };
  },
});

// ---- teamTasks ----
const tasksOf = async (user, now = new Date()) => ({
  model: TeamTask,
  match: { tenantId: user.tenantId, deletedAt: null, teamId: { $in: await visibleWorkTeamIds(user, now) } },
  pre: [{
    $addFields: {
      // "Completed" needs the status too: a reopened task keeps its old completedAt.
      completedAt: { $cond: [{ $eq: ['$status', 'completed'] }, { $ifNull: ['$completedAt', null] }, null] },
      overdue: { $and: [{ $ne: ['$status', 'completed'] }, { $ne: [{ $ifNull: ['$dueAt', null] }, null] }, { $lt: ['$dueAt', now] }] },
    },
  }],
});

register({
  key: 'teamTasks',
  label: 'Team tasks',
  module: 'teams',
  kind: 'dataset',
  source: (user) => tasksOf(user),
  earlyDate: { createdAt: 'createdAt', dueAt: 'dueAt', completedAt: 'completedAt' },
  dateFields: ['createdAt', 'dueAt', 'completedAt'],
  defaultDateField: 'createdAt',
  dimensions: {
    status: { label: 'Status', kind: 'enum', path: 'status', labels: labels(['todo', 'in_progress', 'blocked', 'completed']) },
    priority: { label: 'Priority', kind: 'enum', path: 'priority', labels: labels(['low', 'medium', 'high', 'critical']) },
    team: { label: 'Team', kind: 'ref', path: 'teamId', ref: 'Team' },
    assignee: { label: 'Assignee', kind: 'ref', path: 'assigneeId', ref: 'User' },
    overdue: { label: 'Overdue', kind: 'bool', path: 'overdue' },
  },
  measures: { count: { label: 'Tasks', op: 'count', format: 'number' } },
  filters: ['status', 'priority', 'team', 'assignee', 'overdue'],
  drill: (keys, query = {}) => {
    const pick = pickFrom(keys, query);
    const team = String(pick('team') ?? '');
    // Tasks are listed team by team: without one team there is no page that holds them all.
    if (!HEX_ID.test(team)) return drillPath('/teams', {}, ['tasks']);
    return drillPath(`/teams/${team}`, {
      tab: 'work', status: pick('status'), priority: pick('priority'), assignee: pick('assignee'), overdue: flagOf(pick('overdue')),
      ...datesOf({ createdAt: 'created', dueAt: 'due', completedAt: 'completed' }, 'createdAt', keys, query),
    });
  },
});

// ---- teamWorkload ----
const AVAILABILITY_RANK = { available: 0, limited: 1, unavailable: 2 };

register({
  key: 'teamWorkload',
  label: 'Team workload',
  module: 'teams',
  kind: 'special',
  dateFields: [],
  filters: ['team'],
  run: async ({ user, range, filters, now }) => {
    const wanted = idFilter(filters, 'team');
    const teamIds = (await visibleWorkTeamIds(user, now)).filter((id) => !wanted || String(id) === String(wanted));
    if (!teamIds.length) return { rows: [], totals: { value: 0, open: 0, overdue: 0, blocked: 0, completed: 0 }, meta: {} };
    const live = { tenantId: oid(user.tenantId), deletedAt: null, teamId: { $in: teamIds } };
    const count = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });
    const [pending, finished, roster] = await Promise.all([
      // Current state: only unfinished tasks (index {tenantId, teamId, status, dueAt}).
      aggregate(TeamTask, [
        { $match: { ...live, status: { $in: ['todo', 'in_progress', 'blocked'] } } },
        {
          $group: {
            _id: '$assigneeId',
            open: { $sum: 1 },
            blocked: count({ $eq: ['$status', 'blocked'] }),
            overdue: count({ $and: [{ $ne: [{ $ifNull: ['$dueAt', null] }, null] }, { $lt: ['$dueAt', now] }] }),
          },
        },
      ]),
      // Completed in the range: status completed and completedAt inside it (index {tenantId, teamId, completedAt}).
      aggregate(TeamTask, [
        { $match: { ...live, status: 'completed', completedAt: { $gte: range.start, $lt: range.end } } },
        { $group: { _id: '$assigneeId', completed: { $sum: 1 } } },
      ]),
      TeamMember.find({ tenantId: user.tenantId, teamId: { $in: teamIds }, ...currentMember(now) }).select('userId availability').lean(),
    ]);
    const merged = new Map(pending.map((t) => [String(t._id ?? ''), { ...t, completed: 0 }]));
    for (const f of finished) {
      const mine = merged.get(String(f._id ?? ''));
      if (mine) mine.completed = f.completed;
      else merged.set(String(f._id ?? ''), { _id: f._id, open: 0, blocked: 0, overdue: 0, completed: f.completed });
    }
    const tasks = [...merged.values()];
    const people = new Map(tasks.map((t) => [String(t._id ?? ''), { id: t._id, open: t.open, blocked: t.blocked, overdue: t.overdue, completed: t.completed }]));
    const availability = new Map();
    for (const m of roster) {
      const key = String(m.userId);
      const worse = !availability.has(key) || AVAILABILITY_RANK[m.availability] > AVAILABILITY_RANK[availability.get(key)];
      if (worse) availability.set(key, m.availability);
      if (!people.has(key)) people.set(key, { id: m.userId, open: 0, blocked: 0, overdue: 0, completed: 0 });
    }
    const accounts = await User.find({ tenantId: user.tenantId, _id: { $in: [...people.values()].map((p) => p.id).filter(Boolean) } }).select('name isActive').lean();
    const byId = new Map(accounts.map((a) => [String(a._id), a]));
    const single = teamIds.length === 1 ? teamIds[0] : null;
    const rows = [...people.values()]
      // A member who has since been deactivated only stays when they still hold work.
      .filter((p) => !p.id || byId.get(String(p.id))?.isActive || p.open + p.completed > 0)
      .filter((p) => p.open + p.completed + p.blocked > 0 || availability.has(String(p.id)))
      .map((p) => {
        const name = p.id ? byId.get(String(p.id))?.name || 'Former account' : 'Unassigned';
        return {
          user: { id: p.id ? String(p.id) : null, name },
          label: name,
          open: p.open, overdue: p.overdue, blocked: p.blocked, completed: p.completed,
          availability: p.id ? availability.get(String(p.id)) ?? null : null,
          value: p.open,
          count: p.open,
          drill: single ? drillPath(`/teams/${single}`, { tab: 'work', open: 1, assignee: p.id || NONE }) : drillPath('/teams', {}, ['tasks']),
        };
      })
      .sort((a, b) => b.open - a.open || b.overdue - a.overdue || a.label.localeCompare(b.label));
    const totals = rows.reduce((t, r) => ({ ...t, open: t.open + r.open, overdue: t.overdue + r.overdue, blocked: t.blocked + r.blocked, completed: t.completed + r.completed }), { open: 0, overdue: 0, blocked: 0, completed: 0 });
    return { rows: rows.slice(0, ROW_CAP), totals: { value: totals.open, ...totals }, truncated: rows.length > ROW_CAP, meta: {} };
  },
});

// ---- calendar ----
const insightsLink = (query) => {
  if (query.range?.preset) return drillPath('/calendar/insights', { range: query.range.preset });
  const [from, to] = drillDays(query);
  return drillPath('/calendar/insights', { range: 'custom', from, to });
};

register({
  key: 'calendar',
  label: 'Calendar insights',
  module: 'calendar',
  kind: 'special',
  roles: ['manager', 'admin', 'superadmin'],
  dateFields: [],
  filters: [],
  run: async ({ user, range, zone, query }) => {
    const { perWeek, totals, ...rest } = await getAnalytics({ user, start: range.start, end: range.end, zone });
    const [from, to] = drillDays(query);
    const clipped = (week) => week < from || DateTime.fromISO(week).plus({ days: 6 }).toISODate() > to;
    const out = {
      rows: perWeek.map(({ week, count }) => ({
        week,
        label: `Week of ${DateTime.fromISO(week, { zone }).toFormat('MMM d')}`,
        value: count,
        count,
        // The week view shows every event; the figure leaves out drafts, cancelled ones and days outside the range.
        drill: drillPath('/calendar', { date: week, view: 'week' }, ['events', clipped(week) && 'dates']),
      })),
      totals: { ...totals, value: totals.events },
      meta: { ...rest, insights: insightsLink(query) },
    };
    if (range.previous) {
      const before = await getAnalytics({ user, start: range.previous.start, end: range.previous.end, zone });
      out.previousTotals = { ...before.totals, value: before.totals.events };
      out.totals.change = changeOf(out.totals.value, out.previousTotals.value);
    }
    return out;
  },
});
