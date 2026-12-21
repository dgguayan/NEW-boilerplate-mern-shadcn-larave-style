import 'dotenv/config';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { DateTime } from 'luxon';

// Every link a report can draw, followed to the page it opens: the rows come from that page's own API and go through the
// page's own rules (frontend/src/components/reports/drill.js). The list holds exactly what the figure counted, or the page says so.
const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${(uri.pathname.slice(1) || 'app')}_reports_drill_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';
// The same routes as app.js without its request limit: this file opens several thousand links.
const app = express();
app.use(express.json());
for (const [path, file] of [['projects', 'project'], ['teams', 'team'], ['admin', 'admin'], ['documents', 'documents'], ['messaging', 'messages'], ['clients', 'clients'], ['reports', 'reports']]) {
  app.use(`/api/${path}`, (await import(`../routes/${file}.routes.js`)).default);
}
app.use((await import('../middlewares/error.middleware.js')).default);
const { default: Tenant } = await import('../models/Tenant.model.js');
const { default: User } = await import('../models/User.model.js');
const { Client, ClientDeal, ClientInvoice, ClientStatusChange } = await import('../models/Client.model.js');
const { default: Project } = await import('../models/Project.model.js');
const { Team, TeamMember, TeamTask } = await import('../models/Team.model.js');
const { default: DocItem } = await import('../models/DocItem.model.js');
const { default: DocActivity } = await import('../models/DocActivity.model.js');
const { default: AuditLog } = await import('../models/AuditLog.model.js');
const { default: MessageReport } = await import('../models/MessageReport.model.js');
const { getEntry } = await import('../services/reports/catalog.js');
const { signAccessToken } = await import('../utils/jwt.js');
const pages = await import('../../frontend/src/components/reports/drill.js');

const ID = () => new mongoose.Types.ObjectId();
const DAY = 86_400_000;
let server;
let base;
let token;
const is = {};
const now = Date.now();
const ago = (days, hours = 0) => new Date(now - days * DAY - hours * 3_600_000);

before(async () => {
  await mongoose.connect(uri.toString());
  await mongoose.connection.db.dropDatabase();
  const tenant = await Tenant.create({ name: 'Drill', slug: 'drill-reports-test' });
  const tenantId = tenant._id;
  const person = (name, email, role = 'user') => User.create({ name, role, tenantId, email, passwordHash: 'unused' });
  // Two people with one name, as happens in any larger workspace.
  const [boss, ann, ann2, cara] = await Promise.all([person('Boss', 'boss@drill.test', 'admin'), person('Ann Lee', 'ann1@drill.test'), person('Ann Lee', 'ann2@drill.test'), person('Cara', 'cara@drill.test')]);
  token = signAccessToken({ userId: boss._id, role: 'admin', tenantId, name: 'Boss' });
  const people = [ann._id, ann2._id, cara._id, null];
  const pick = (list, i) => list[i % list.length];
  const put = (model, rows) => model.collection.insertMany(rows.map((r) => ({ _id: ID(), tenantId, updatedAt: new Date(), ...r })));
  const teams = [ID(), ID()];
  await put(Team, [['Red', teams[0]], ['Blue', teams[1]]].map(([name, _id]) => ({ _id, name, nameKey: name.toLowerCase(), visibility: 'public', status: 'active', createdBy: boss._id, ownerId: boss._id, createdAt: ago(300), deletedAt: null, revision: 0, roles: [], parentId: null, ancestors: [] })));
  await put(TeamMember, teams.flatMap((teamId) => [boss, ann, ann2].map((u) => ({ teamId, userId: u._id, role: u === boss ? 'owner' : 'member', kind: 'permanent', availability: 'available', joinedAt: ago(200), endsAt: null, createdAt: ago(200) }))));
  const clients = Array.from({ length: 24 }, (_, i) => ({
    _id: ID(), name: `Client ${i}`, nameKey: `client ${i}`, status: pick(['lead', 'active', 'inactive', 'churned', 'active'], i), tier: pick(['strategic', 'key', 'standard'], i), source: pick(['referral', 'website', 'event'], i),
    sentiment: pick(['happy', 'neutral', 'at_risk', 'neutral'], i), ownerId: pick(people, i), teamId: pick([teams[0], teams[1], null], i), tags: pick([['vip'], ['vip-gold', 'new'], [], ['new']], i), currency: pick(['USD', 'EUR'], i),
    lastContactAt: pick([ago(3), ago(40), null, ago(95)], i), createdAt: ago(i * 7, i), deletedAt: i === 23 ? new Date() : null, mergedInto: null,
  }));
  clients[22].createdAt = ago(5);
  clients[23].createdAt = ago(5);
  clients[23].name = 'Client 1'; // trashed, with the name of one that isn't
  await put(Client, clients);
  await put(ClientStatusChange, clients.slice(0, 9).map((c, i) => ({ clientId: c._id, from: 'lead', to: pick(['churned', 'active'], i), at: ago(i * 9), createdAt: ago(i * 9) })));
  const stages = ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'];
  await put(ClientDeal, Array.from({ length: 60 }, (_, i) => {
    const stage = pick(stages, i);
    const createdAt = ago(10 + i * 4, i);
    return {
      title: `Deal ${i}`, clientId: pick(clients, i * 5 + 1)._id, stage, ownerId: pick(people, i), value: 100 + i, currency: pick(['USD', 'USD', 'EUR'], i), order: i, createdAt,
      closedAt: ['won', 'lost'].includes(stage) ? ago(i * 2, 3) : null, lostReason: stage === 'lost' ? pick(['Price', '', 'Price'], i / 6) : '',
      expectedCloseAt: pick([ago(45), ago(-20), null, ago(-75), ago(2), ago(-120)], Math.floor(i / 2)),
    };
  }));
  await put(ClientInvoice, Array.from({ length: 48 }, (_, i) => {
    const status = pick(['draft', 'sent', 'paid', 'void', 'sent', 'sent'], i);
    const issueDate = ago(i * 5, 2);
    const payments = status === 'draft' ? [] : status === 'sent' && i % 4 ? [{ _id: ID(), amount: 30, paidAt: ago(i * 3), method: 'card' }] : [{ _id: ID(), amount: 60, paidAt: ago(i * 3), method: 'cash' }, { _id: ID(), amount: 40, paidAt: ago(i), method: pick(['bank_transfer', 'card'], i) }];
    return { number: `INV-${i}`, clientId: pick(clients, i * 5 + 3)._id, status, currency: pick(['USD', 'EUR', 'USD'], i), issueDate, dueDate: new Date(issueDate.getTime() + 14 * DAY), items: [{ description: 'x', quantity: 1, unitPrice: 100, taxRate: 0 }], discount: 0, payments, createdAt: issueDate };
  }));
  await put(Project, Array.from({ length: 36 }, (_, i) => ({
    title: `Project ${i}`, status: pick(['active', 'inactive', 'archived', 'active'], i), category: pick(['development', 'design', null], i), priority: pick(['low', 'high', 'critical'], i), budget: 100 * i, spent: 30 * i,
    // A client by id, the same client only in text, and none at all.
    ...pick([{ clientId: clients[1]._id, client: 'Client 1' }, { clientId: null, client: 'Client 1' }, { clientId: null }, { clientId: clients[2]._id, client: 'Client 2' }], i),
    createdBy: pick([ann._id, ann2._id, boss._id], i), createdAt: ago(i * 5, 1), dueDate: i % 5 ? new Date(`${DateTime.utc().plus({ days: 40 - i * 4 }).toISODate()}T00:00:00Z`) : null,
    completedAt: i % 3 ? null : ago(i * 2), deleted: false,
  })));
  await put(TeamTask, Array.from({ length: 48 }, (_, i) => ({
    teamId: pick(teams, i + Math.floor(i / 7)), title: `Task ${i}`, status: pick(['todo', 'in_progress', 'blocked', 'completed'], i), priority: pick(['low', 'medium', 'high', 'critical'], Math.floor(i / 3)), assigneeId: pick(people, Math.floor(i / 2)),
    dueAt: pick([ago(4), ago(-6), null, ago(60)], Math.floor(i / 5)), completedAt: i % 4 === 3 || i % 9 === 0 ? ago(i, 2) : null, createdBy: boss._id, createdAt: ago(i * 3, 4), deletedAt: null, revision: 0,
  })));
  const folder = ID();
  const docs = [{ _id: folder, kind: 'folder', name: 'Folder', ownerId: boss._id, visibility: 'view', ancestors: [], parentId: null, createdAt: ago(80) },
    ...Array.from({ length: 20 }, (_, i) => ({
      _id: ID(), kind: 'file', name: `File ${i}`, ownerId: pick([boss._id, ann._id, ann2._id], i), visibility: pick(['view', 'edit', 'view', 'private'], i), parentId: i % 2 ? folder : null, ancestors: i % 2 ? [folder] : [], createdAt: ago(i * 8, 1),
      versions: [{ no: 1, fileId: ID(), size: 100 + i, mimeType: 'x', ext: pick(['pdf', 'docx', 'png', 'csv', 'bin'], i) }],
    }))].map((d) => ({ deleted: false, access: [], tags: [], starredBy: [], projectIds: [], clientIds: [], ...d }));
  await put(DocItem, docs);
  await put(DocActivity, Array.from({ length: 12 }, (_, i) => ({ docId: docs[1 + (i % 4)]._id, userId: ann._id, action: pick(['viewed', 'downloaded'], i), createdAt: ago(i) })));
  await put(AuditLog, Array.from({ length: 60 }, (_, i) => ({ actor: i % 6 ? { userId: pick([boss._id, ann._id, ann2._id], i), name: 'x' } : {}, action: 'x.y', category: pick(['auth', 'client', 'user'], i), status: i % 5 ? 'success' : 'failure', summary: 's', createdAt: ago(i, 5) })));
  await put(MessageReport, Array.from({ length: 30 }, (_, i) => ({ reporterId: ann._id, conversationId: ID(), messageId: ID(), reportedUserId: cara._id, reason: pick(['spam', 'harassment', 'other'], i), status: pick(['open', 'dismissed', 'removed', 'open'], i), snapshot: {}, createdAt: ago(i * 3, 2) })));
  Object.assign(is, { ann, ann2, cara, teams, clients, folder });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  if (mongoose.connection.readyState === 1) await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  const payload = await res.json();
  assert.equal(res.status, 200, `${method} ${path}: ${JSON.stringify(payload)}`);
  return payload.data;
}
const run = (body) => call('POST', '/reports/query', { zone: 'UTC', range: { preset: 'last90' }, ...body });
const qs = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '')).toString();

// What each page would list for an address. `keys` are the page's own, `table` how its own column filters narrow the rows.
const cached = new Map();
const once = (path) => { if (!cached.has(path)) cached.set(path, call('GET', path)); return cached.get(path); };
const ci = (a, b) => String(a ?? '').toLowerCase() === String(b).toLowerCase(); // the table's “equalsString”
const read = (params, keys) => pages.readDrill(params, keys).raw || {};
function afterPlan(params, plan, rows, match, columns) {
  const address = new URLSearchParams(params);
  for (const [key, value] of Object.entries(plan.patch)) if (value === null) address.delete(key); else address.set(key, value);
  return rows.filter((row) => match(plan.filters, row)).filter((row) => Object.entries(columns).every(([key, has]) => !address.get(key) || has(row, address.get(key))));
}
const PAGES = {
  '/clients': async (p) => {
    const { items } = await once('/clients');
    const raw = read(p, pages.CLIENT_DRILL_KEYS);
    const plan = pages.clientsPlan(raw, pages.clientsKnown(items));
    return { raw, ignored: plan.ignored, noun: 'clients', rows: afterPlan(p, plan, items, pages.matchClient, { status: (r, v) => ci(r.status, v), tier: (r, v) => ci(r.tier, v), source: (r, v) => ci(r.source, v), owner: (r, v) => ci(r.ownerName, v), tags: (r, v) => r.tags.join(', ').includes(v) }) };
  },
  '/clients/invoices': async (p) => {
    const { items } = await once('/clients/invoices');
    const raw = read(p, pages.INVOICE_DRILL_KEYS);
    const plan = pages.invoicesPlan(raw, pages.invoicesKnown(items));
    return { raw, ignored: plan.ignored, noun: 'invoices', rows: afterPlan(p, plan, items, pages.matchInvoice, { status: (r, v) => ci(r.totals.state, v), client: (r, v) => ci(r.clientName, v) }) };
  },
  '/clients/pipeline': async (p) => {
    const [{ stages }, { items }, { members }] = await Promise.all([once('/clients/deals'), once('/clients'), once('/documents/members')]);
    const deals = stages.flatMap((s) => s.deals);
    const raw = read(p, pages.DEAL_DRILL_KEYS);
    const known = pages.dealsKnown(deals, members, items);
    const { filters, ignored } = pages.dealsDrill(raw, known);
    return { raw, ignored, noun: 'deals', rows: deals.filter((d) => pages.matchDeal(filters, d, known)) };
  },
  '/projects': async (p) => {
    if (p.get('project')) return { raw: {}, ignored: [], noun: 'projects', rows: [(await once(`/projects/${p.get('project')}`)).project] };
    const projects = await once('/projects?limit=100');
    const raw = read(p, pages.PROJECT_DRILL_KEYS);
    const plan = pages.projectsPlan(raw, pages.projectsKnown(projects));
    const column = (key) => (r, v) => ci(r[key], v);
    return { raw, ignored: plan.ignored, noun: 'projects', rows: afterPlan(p, plan, projects, pages.matchProject, { status: column('status'), category: column('category'), priority: column('priority'), client: column('client') }) };
  },
  '/documents': async (p) => {
    const { items } = await once('/documents');
    const raw = read(p, pages.DOCUMENT_DRILL_KEYS);
    const plan = pages.documentsPlan(raw);
    const pool = p.get('folder') ? items.filter((i) => i.parentId === p.get('folder')) : items;
    return { raw, ignored: plan.ignored, noun: 'files', rows: pool.filter((i) => pages.matchFile(plan.filters, i)) };
  },
  '/teams': async (p) => ({ raw: { miss: p.get('miss') }, ignored: [], noun: 'teams', rows: [] }),
  tasks: async (p, id) => {
    const raw = read(p, pages.TASK_DRILL_KEYS);
    const { filters, ignored } = pages.tasksDrill(raw);
    const named = filters.assignee !== pages.NONE ? filters.assignee : undefined;
    const data = await once(`/teams/${id}/tasks?${qs({ limit: 100, status: filters.status, assignee: named, filter: filters.overdue ? 'overdue' : undefined, overdue: filters.overdue, ...pages.taskParams(filters) })}`);
    return { raw, ignored: [...ignored, ...(data.assigneeUnknown ? ['assignee'] : [])], noun: 'tasks', rows: data.items, total: data.total };
  },
  '/audit-trail': async (p) => {
    const facets = await once('/admin/logs/facets');
    const raw = read(p, pages.AUDIT_DRILL_KEYS);
    const { filters, ignored } = pages.auditDrill(raw, { actorIds: new Set(facets.actors.map((a) => String(a.id))) });
    const data = await once(`/admin/logs?${qs({ limit: 100, category: filters.category, status: filters.status, actorId: filters.actorId, ...pages.instantsOf(filters) })}`);
    return { raw, ignored, noun: 'events', rows: data.logs, total: data.pagination?.total ?? data.total };
  },
  '/message-reports': async (p) => {
    const raw = read(p, pages.MESSAGE_DRILL_KEYS);
    const { filters, ignored } = pages.messageReportsDrill(raw);
    return { raw, ignored, noun: 'message reports', rows: (await once(`/messaging/reports?${qs({ status: filters.status || 'all', reason: filters.reason, ...pages.instantsOf(filters) })}`)).reports };
  },
  '/calendar': async (p) => ({ raw: { miss: p.get('miss') }, ignored: [], noun: 'events in this week', rows: [] }),
};

async function open(link) {
  const { pathname, searchParams } = new URL(pages.reportHref(link), 'http://x');
  const team = /^\/teams\/([a-f0-9]{24})$/.exec(pathname);
  const page = team ? PAGES.tasks : PAGES[pathname];
  assert.ok(page, `no page for ${link}`);
  const out = await page(searchParams, team?.[1]);
  return { ...out, notice: pages.noticeText(out.raw, out.ignored, out.noun), count: out.total ?? out.rows.length };
}

const SUMS = {
  'deals.value': (rows) => rows.reduce((n, d) => n + d.value, 0),
  'invoices.total': (rows) => rows.reduce((n, i) => n + i.totals.total, 0),
  'projects.budget': (rows) => rows.reduce((n, p) => n + p.budget, 0),
  'projects.spent': (rows) => rows.reduce((n, p) => n + p.spent, 0),
  'documents.bytes': (rows) => rows.reduce((n, d) => n + d.size, 0),
};
const close = (a, b) => Math.abs(a - b) < 0.01;

const tally = new Map(); // dataset → { exact, notice } for the report
async function check(name, link, figure, measure, what) {
  const got = await open(link);
  const value = measure === 'count' ? got.count : SUMS[`${name}.${measure}`]?.(got.rows);
  const t = tally.get(name) || { exact: 0, notice: 0, examples: {} };
  tally.set(name, t);
  if (got.notice) { t.notice += 1; t.examples[got.notice] ||= link; return got; }
  assert.ok(value !== undefined, `${what}: no way to check ${measure}`);
  assert.ok(close(value, figure), `${what}: the figure is ${figure}, the list adds up to ${value} — ${link}`);
  t.exact += 1;
  return got;
}

const filterSets = () => ({
  clients: [{}, { status: 'active' }, { owner: String(is.ann._id) }, { team: String(is.teams[0]) }, { tag: 'vip' }, { sentiment: 'neutral', tier: 'key' }],
  deals: [{}, { stage: 'won' }, { owner: String(is.ann2._id) }, { source: 'website' }, { client: String(is.clients[1]._id) }, { currency: 'EUR' }],
  invoices: [{}, { status: 'sent' }, { status: 'paid' }, { status: 'void' }, { client: String(is.clients[3]._id) }, { currency: 'EUR' }],
  projects: [{}, { status: 'active', overdue: true }, { overdue: false }, { owner: String(is.ann2._id) }, { client: String(is.clients[1]._id) }, { priority: 'high', category: 'design' }],
  teamTasks: [{ team: String(is.teams[0]) }, {}, { team: String(is.teams[1]), status: 'completed' }, { team: String(is.teams[0]), overdue: true }, { team: String(is.teams[0]), overdue: false, priority: 'high' }, { team: String(is.teams[0]), assignee: String(is.ann._id) }],
  documents: [{}, { type: 'pdf' }, { owner: String(is.ann._id) }, { folder: String(is.folder) }],
  docActivity: [{}, { action: 'viewed' }],
  messageReports: [{}, { status: 'open' }, { reason: 'spam' }],
  audit: [{}, { status: 'failure' }, { category: 'auth', user: String(is.ann._id) }],
});

for (const dataset of ['clients', 'deals', 'invoices', 'projects', 'teamTasks', 'documents', 'docActivity', 'messageReports', 'audit']) {
  test(`${dataset}: every group, series, bucket and date field opens what it counts, or says what it can’t`, async () => {
    const entry = getEntry(dataset);
    const dims = Object.keys(entry.dimensions);
    const fields = entry.dateFields.filter((f) => !f.startsWith('_') || f === '_asOf');
    const shapes = [{}, { interval: 'month' }, ...dims.map((d) => ({ groupBy: [d] })), ...dims.map((d) => ({ groupBy: [d], interval: 'month' })), ...dims.slice(1).map((d, i) => ({ groupBy: [dims[i], d] })), ...dims.map((d) => ({ groupBy: [d], limit: 2 }))];
    const sets = filterSets()[dataset];
    for (const dateField of fields) for (const filters of sets) for (const shape of shapes) for (const measure of Object.keys(entry.measures)) {
      // An average opens the same deals as their sum; other measures open the same records as the count, so a few filters do.
      if (measure === 'avgValue' || (dateField === '_asOf' && shape.interval) || (measure !== 'count' && sets.indexOf(filters) > 1)) continue;
      const ask = { dataset, measure, dateField, filters, ...shape, ...(dateField === '_asOf' && { range: { preset: 'today' } }) };
      const data = await run(ask);
      const what = JSON.stringify(ask);
      const wholes = new Map();
      for (const row of data.rows) {
        if (row.value) await check(dataset, row.drill, row.value, measure, what);
        if (!row.rowDrill) continue;
        const [first] = shape.interval ? ['date'] : shape.groupBy;
        const key = `${row.keys[first].value}|${row.currency}`;
        wholes.set(key, { link: row.rowDrill, value: (wholes.get(key)?.value || 0) + row.value });
      }
      // A client with two tags is in two groups, so the groups add up to more than the clients there are.
      if (!shape.groupBy?.includes('tag')) for (const whole of wholes.values()) if (whole.value && !data.truncated) await check(dataset, whole.link, whole.value, measure, `${what} (whole row)`);
    }
    const t = tally.get(dataset);
    console.log(`# ${dataset}: ${t.exact} exact, ${t.notice} with a notice: ${Object.keys(t.examples).join(' | ')}`);
    assert.ok(t.exact > 0 || dataset === 'docActivity');
  });
}

test('in New York and Manila the list holds the same days as the figure', async () => {
  for (const zone of ['America/New_York', 'Asia/Manila']) {
    const range = { from: DateTime.now().setZone(zone).minus({ days: 50 }).toISODate(), to: DateTime.now().setZone(zone).minus({ days: 9 }).toISODate() };
    for (const [dataset, dateField] of [['clients', 'createdAt'], ['clients', 'lastContactAt'], ['deals', 'createdAt'], ['deals', 'closedAt'], ['deals', 'expectedCloseAt'], ['invoices', 'issueDate'], ['invoices', 'dueDate'],
      ['projects', 'createdAt'], ['projects', 'dueDate'], ['projects', 'completedAt'], ['teamTasks', 'createdAt'], ['teamTasks', 'completedAt'], ['documents', 'createdAt'], ['messageReports', 'createdAt'], ['audit', 'createdAt']]) {
      for (const interval of [undefined, 'day', 'week']) {
        const filters = dataset === 'teamTasks' ? { team: String(is.teams[0]) } : {};
        const { rows } = await run({ dataset, measure: 'count', dateField, interval, range, zone, filters });
        for (const row of rows) {
          const opened = await open(row.drill);
          assert.deepEqual([opened.count, opened.notice], [row.value, ''], `${zone} ${dataset}.${dateField} ${interval}: ${row.drill}`);
        }
      }
    }
  }
});

test('payments open the invoices they were made on, and no other', async () => {
  for (const ask of [{}, { groupBy: ['method'] }, { interval: 'month' }, { groupBy: ['method'], interval: 'month' }, { groupBy: ['client'] }, { filters: { method: 'card', currency: 'USD' } }]) {
    const data = await run({ dataset: 'payments', measure: 'amount', ...ask });
    for (const row of data.rows.filter((r) => r.value)) {
      const { rows, notice, raw } = await open(row.drill);
      if (notice) { assert.match(row.drill, /miss=group/); continue; }
      const { method, paidFrom, paidTo } = raw;
      const day = (p) => new Date(p.paidAt).toISOString().slice(0, 10);
      const made = rows.map((i) => i.payments.filter((p) => (!method || p.method === method) && day(p) >= paidFrom && day(p) <= paidTo));
      assert.ok(made.every((list) => list.length), 'an invoice without such a payment is listed');
      assert.ok(close(made.flat().reduce((n, p) => n + p.amount, 0), row.value), `${JSON.stringify(ask)} ${row.drill}`);
    }
  }
});

test('the special reports: each figure opens its own records, or says what it can’t', async () => {
  const special = (dataset, extra = {}) => run({ dataset, measure: 'value', ...extra });
  for (const filters of [{}, { owner: String(is.ann._id) }, { currency: 'EUR' }]) {
    const funnel = await special('pipelineFunnel', { filters });
    for (const row of funnel.rows) {
      assert.equal((await open(row.drill)).count, row.count, row.label);
      assert.ok(close(SUMS['deals.value']((await open(row.drills.value)).rows), row.value), `${row.label} value`);
    }
    for (const r of funnel.lostReasons) assert.equal((await open(r.drill)).count, r.count, r.reason);
    assert.equal((await open(funnel.drills.deals)).count, funnel.totals.deals);
    const closed = await open(funnel.drills.winRate);
    assert.equal(Math.round((closed.rows.filter((d) => d.stage === 'won').length / closed.count) * 1000) / 10, funnel.totals.winRate);

    const forecast = await special('forecast', { filters: { currency: 'USD', ...filters } });
    for (const row of forecast.rows) assert.equal((await open(row.drill)).count, row.count, `forecast ${row.label}`);
    if (!filters.currency) assert.ok(forecast.rows.find((r) => r.label === 'Past due').count > 0);

    if (filters.currency) {
      // A currency narrows the funnel’s counts too, so the figures are fewer and their links say it.
      const all = await special('pipelineFunnel', {});
      assert.ok(funnel.totals.deals > 0 && funnel.totals.deals < all.totals.deals);
      continue;
    }
    const health = await special('clientHealth', { filters });
    for (const row of health.rows) assert.equal((await open(row.drill)).count, row.count, `health ${row.label}`);

    const lifecycle = await special('clientLifecycle', { filters, interval: 'month' });
    for (const row of lifecycle.rows) {
      const opened = await open(row.drills.new);
      assert.deepEqual([opened.count, opened.notice], [row.new, '']);
      for (const key of ['churned', 'reactivated', 'net']) assert.ok((await open(row.drills[key])).notice, key);
      assert.ok((await open(row.drill)).notice);
    }
    assert.equal((await open(lifecycle.drills.new)).count, lifecycle.totals.new);
  }
  const ageing = await special('invoiceAgeing');
  for (const row of ageing.rows) assert.ok(close((await open(row.drill)).rows.reduce((n, i) => n + i.totals.balance, 0), row.value), row.label);
  const revenue = await special('revenueSummary');
  assert.ok(close(SUMS['invoices.total']((await open(revenue.drills.invoiced)).rows), revenue.totals.invoiced));
  const owed = await open(revenue.drills.outstanding);
  assert.ok(close(owed.rows.reduce((n, i) => n + i.totals.balance, 0), (await special('invoiceAgeing', { filters: { currency: revenue.meta.currency } })).totals.value));
  assert.equal(owed.notice, '');
  assert.match((await open((await special('revenueSummary', { range: { preset: 'lastMonth' } })).drills.outstanding)).notice, /dates can’t be applied/);
  const budget = await special('projectBudget');
  for (const row of budget.rows) assert.deepEqual((await open(row.drill)).rows.map((p) => p.title), [row.project.title]);
  for (const row of (await special('teamWorkload', { filters: { team: String(is.teams[0]) } })).rows) {
    const opened = await open(row.drill);
    assert.deepEqual([opened.count, opened.notice], [row.open, ''], row.label);
  }
  for (const [dataset, text] of [['teamWorkload', /^Showing your teams\. Tasks from several teams/], ['docShares', /link status can’t be applied/], ['calendar', /leaves out drafts and cancelled events/]]) {
    for (const row of (await special(dataset)).rows) assert.match((await open(row.drill)).notice, text, dataset);
  }
});

test('the Overview figures open what they count, or say what they can’t', async () => {
  const { kpis } = await call('GET', '/reports/overview?range=last90&zone=Asia/Manila');
  const by = Object.fromEntries(kpis.map((k) => [k.key, k]));
  const sum = (rows, pick) => rows.reduce((n, r) => n + pick(r), 0);
  for (const key of ['newClients', 'atRiskClients', 'activeProjects', 'overdueProjects']) {
    const opened = await open(by[key].drill);
    assert.deepEqual([opened.count, opened.notice], [by[key].value, ''], key);
  }
  assert.ok(close(sum((await open(by.outstanding.drill)).rows, (i) => i.totals.balance), by.outstanding.value));
  assert.ok(close(sum((await open(by.overdue.drill)).rows, (i) => i.totals.balance), by.overdue.value));
  const day = (p) => DateTime.fromISO(p.paidAt, { zone: 'Asia/Manila' }).toISODate();
  const { rows, raw } = await open(by.collected.drill);
  assert.ok(close(sum(rows.flatMap((i) => i.payments).filter((p) => day(p) >= raw.paidFrom && day(p) <= raw.paidTo), (p) => p.amount), by.collected.value));
  const closed = await open(by.winRate.drill);
  assert.equal(Math.round((closed.rows.filter((d) => d.stage === 'won').length / closed.count) * 1000) / 10, by.winRate.value);
  assert.match((await open(by.tasksCompleted.drill)).notice, /Tasks from several teams/);
});
