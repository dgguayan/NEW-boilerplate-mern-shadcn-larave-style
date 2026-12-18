/**
 * Reports seed
 * Usage: npm run seed:reports            add the sample history
 *        npm run seed:reports -- --reset remove it again
 *        npm run seed:reports -- [--reset] <workspace-slug>   (default: acme)
 * Run `npm run seed` and `npm run seed:clients` first. Nothing else is needed; it makes its own history.
 *
 * Adds 18 months of history ending today, so every Reports tab has something to show:
 *  - 24 more clients created across the 18 months (a third billed in EUR), plus a backfill of status
 *    changes (churn and reactivation) for them and for the seed:clients clients
 *  - invoices in every state and ageing bucket, and payments in USD and EUR in every month
 *  - 3–6 deals won and 3–6 lost per quarter with varied lost reasons (some without an expected date),
 *    and open deals in every stage
 *  - projects finished on time, late and over budget, plus overdue ones
 *  - three teams (one private) with tasks completed every week, and blocked and overdue work
 *  - calendar events across the weeks
 *  - documents (small real files), their views and downloads, and share links that are active, expired and revoked
 *  - direct and group conversations with messages every day, and a few message reports
 *  - audit entries across every category
 *
 * Idempotent: every record it adds is listed in the `report_seed_registry` collection (the sample's
 * records can't all carry a `seedTag` field: most models are strict schemas), tagged `reports`. A second
 * run finds the registry and adds nothing; `--reset` deletes exactly the listed records. If
 * seed:clients is run again afterwards (it wipes the clients data), the stale registry is cleared and
 * the sample is built again. Dates are relative to now. Other workspaces, and everything seed:* made, stay as they are
 * (invoice number counters only move forward). Audit entries and document activity expire after a year
 * (AUDIT_LOG_RETENTION_DAYS), so the oldest months of those two thin out in a long-lived database.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { DateTime } from 'luxon';
import Tenant from '../models/Tenant.model.js';
import User from '../models/User.model.js';
import Project from '../models/Project.model.js';
import CalendarEvent from '../models/CalendarEvent.model.js';
import DocItem from '../models/DocItem.model.js';
import DocActivity from '../models/DocActivity.model.js';
import DocShareLink from '../models/DocShareLink.model.js';
import Conversation from '../models/Conversation.model.js';
import ConversationMember from '../models/ConversationMember.model.js';
import Message from '../models/Message.model.js';
import MessageReport from '../models/MessageReport.model.js';
import AuditLog from '../models/AuditLog.model.js';
import { Team, TeamMember, TeamTask } from '../models/Team.model.js';
import { Client, ClientCounter, ClientDeal, ClientInvoice, ClientStatusChange, clientNameKey } from '../models/Client.model.js';
import { STAGE_PROBABILITY, invoiceTotals } from '../services/clients/money.js';
import { FILE_TYPES, removeFiles, storeBuffer } from '../services/doc-storage.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const TAG = 'reports';
const MONTHS = 18;
const DAYS = 540; // the history reaches back about 18 months
const CHUNK = 1000;

// Index: { tenantId, tag, model } named report_seed_registry_lookup (reset and the "already seeded" check).
const registrySchema = new mongoose.Schema({
  tenantId: { type: mongoose.Schema.Types.ObjectId, required: true },
  tag: { type: String, required: true },
  model: { type: String, required: true },
  ids: [mongoose.Schema.Types.ObjectId],
});
registrySchema.index({ tenantId: 1, tag: 1, model: 1 }, { name: 'report_seed_registry_lookup' });
export const ReportSeedRegistry = mongoose.models.ReportSeedRegistry || mongoose.model('ReportSeedRegistry', registrySchema, 'report_seed_registry');

const MODELS = {
  Client, ClientStatusChange, ClientDeal, ClientInvoice, Project, Team, TeamMember, TeamTask, CalendarEvent,
  DocItem, DocActivity, DocShareLink, Conversation, ConversationMember, Message, MessageReport, AuditLog,
};

/** Remove every record the sample added to this workspace, and its registry. */
async function removeSample(tenantId) {
  const rows = await ReportSeedRegistry.find({ tenantId, tag: TAG }).lean();
  for (const row of rows) {
    if (row.model === 'gridfs') await removeFiles(row.ids);
    else await MODELS[row.model]?.deleteMany({ tenantId, _id: { $in: row.ids } });
  }
  await ReportSeedRegistry.deleteMany({ tenantId, tag: TAG });
  return rows.length;
}

// A small seeded generator, so a rerun makes the same shapes.
function mulberry32(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = [
  'Kestrel Aviation', 'Lumen Studios', 'Brightwater Utilities', 'Harbor & Pine', 'Orbit Freight', 'Fernhill Dental', 'Quill & Co', 'Ironbridge Capital',
  'Marigold Bakery', 'Tidewater Marine', 'Atlas Orthopedics', 'Nimbus Cloud', 'Copperleaf Hotels', 'Redwood Learning', 'Saffron Kitchens', 'Granite Peak Mining',
  'Juniper Health', 'Silverline Rail', 'Blue Heron Books', 'Cobalt Security', 'Vertex Solar', 'Halcyon Spa', 'Meridian Law', 'Pioneer Seeds',
];
const INDUSTRIES = ['Aerospace', 'Media', 'Utilities', 'Retail', 'Logistics', 'Healthcare', 'Publishing', 'Finance', 'Food and beverage', 'Maritime', 'Technology', 'Hospitality', 'Education', 'Energy', 'Mining', 'Legal'];
const SOURCES = ['referral', 'website', 'event', 'outbound', 'partner', 'other'];
const LOST_REASONS = ['Went with a cheaper vendor', 'Budget frozen', 'Project cancelled', 'Chose to build in-house', 'Timing was wrong', 'No decision made'];
const DEAL_TITLES = ['Website redesign', 'Support retainer', 'Mobile app phase 2', 'Analytics rollout', 'Platform migration', 'Brand refresh', 'Data warehouse', 'Security review'];
const INVOICE_LINES = ['Discovery workshop', 'Design sprint (days)', 'Monthly support retainer', 'Development (hours)', 'Hosting and setup', 'Platform licence', 'Analytics rollout', 'Training session'];
const PROJECT_VERBS = ['Redesign', 'Migrate', 'Launch', 'Automate', 'Upgrade', 'Build', 'Integrate', 'Modernize'];
const PROJECT_SUBJECTS = ['Customer portal', 'Billing system', 'Mobile app', 'Data pipeline', 'Marketing site', 'Onboarding flow', 'Support desk', 'Reporting suite', 'Partner API'];
const CATEGORIES = ['development', 'design', 'marketing', 'infrastructure', 'research'];
const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const TASK_TITLES = ['Review the release checklist', 'Update the onboarding guide', 'Fix the export timeout', 'Prepare the monthly summary', 'Triage new requests', 'Refresh the design tokens', 'Audit access rights', 'Write the handover notes', 'Test the new filters', 'Plan the next sprint'];
const EVENT_TITLES = ['Weekly stand-up', 'Client check-in', 'Design review', 'Sprint planning', 'Retrospective', 'Roadmap workshop', 'Onboarding session', 'Budget review', 'Demo day', 'One-to-one'];
const FILE_NAMES = ['Statement of work', 'Quarterly summary', 'Brand guidelines', 'Pricing sheet', 'Meeting notes', 'Project plan', 'Security checklist', 'Invoice template', 'Roadmap', 'Research findings', 'Launch checklist', 'Budget forecast'];
const FILE_EXTS = ['pdf', 'docx', 'xlsx', 'pptx', 'png', 'csv', 'txt', 'md'];
const CHAT_LINES = ['Sounds good.', 'Can you take a look?', 'Done, thanks.', 'Moving this to Thursday.', 'On it.', 'Let me check and get back to you.', 'Great work on this.', 'Shared the latest version.', 'Can we sync later today?', 'Updated the plan.'];
const REPORT_REASONS = ['harassment', 'spam', 'inappropriate', 'other'];
// category, [action, summary] pairs
const AUDIT = {
  auth: [['auth.login', 'Signed in'], ['auth.logout', 'Signed out'], ['auth.password_changed', 'Changed their password']],
  user: [['user.created', 'Added a user'], ['user.role_changed', 'Changed a role'], ['user.deactivated', 'Deactivated a user']],
  project: [['project.created', 'Created a project'], ['project.updated', 'Updated a project'], ['project.archived', 'Archived a project']],
  calendar: [['calendar.event_created', 'Created an event'], ['calendar.event_updated', 'Updated an event']],
  map: [['map.place_created', 'Added a place'], ['map.route_saved', 'Saved a route']],
  document: [['document.uploaded', 'Uploaded a file'], ['document.shared', 'Shared a file'], ['document.trashed', 'Moved a file to the trash']],
  client: [['client.created', 'Added a client'], ['client.updated', 'Updated a client'], ['invoice.sent', 'Sent an invoice'], ['invoice.payment_recorded', 'Recorded a payment']],
  reports: [['report.viewed', 'Opened a report'], ['report.exported', 'Exported a report']],
  admin: [['admin.settings_changed', 'Changed workspace settings'], ['admin.logs_viewed', 'Opened the audit trail']],
};

function fileBytes(ext, label) {
  const text = Buffer.from(`${label} (sample)\n`);
  if (ext === 'pdf') return Buffer.concat([Buffer.from('%PDF-1.4\n% '), text]);
  if (ext === 'png') return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), text]);
  if (['docx', 'xlsx', 'pptx'].includes(ext)) return Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), text]);
  return text;
}

export async function seedReports({ tenantId, now = new Date(), reset = false }) {
  const tenant = await Tenant.findById(tenantId).lean();
  if (!tenant) throw new Error('Workspace not found. Run `npm run seed` first.');
  const filter = { tenantId, tag: TAG };

  if (reset) return { workspace: tenant.name, removed: await removeSample(tenantId) };
  // Already seeded and still intact: nothing to add. If seed:clients wiped it since, start over.
  const marker = await ReportSeedRegistry.findOne({ ...filter, model: 'Client' }).lean();
  if (marker) {
    if (marker.ids.length && await Client.exists({ tenantId, _id: marker.ids[0] })) return { workspace: tenant.name, alreadySeeded: true };
    await removeSample(tenantId);
  }

  const rng = mulberry32(20261218);
  const between = (min, max) => min + Math.floor(rng() * (max - min + 1));
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const ago = (days) => new Date(+now - days * DAY);
  const when = (date) => ({ createdAt: date, updatedAt: date });
  const utc = DateTime.fromJSDate(now, { zone: 'utc' });
  const nowMs = +now;

  const users = await User.find({ tenantId, isActive: true }).sort({ createdAt: 1, _id: 1 }).lean();
  const admin = users.find((u) => u.email === 'admin@acme.com') || users.find((u) => ['admin', 'superadmin'].includes(u.role)) || users[0];
  if (!admin) throw new Error('No users in this workspace. Run `npm run seed` first.');
  const staff = users.filter((u) => u.role !== 'user');
  const owners = staff.length ? staff : [admin];

  // Everything added is listed as it goes, so a stopped run can still be reset.
  const keep = (model, ids) => ReportSeedRegistry.insertMany(
    Array.from({ length: Math.ceil(ids.length / 5000) }, (_, n) => ({ tenantId, tag: TAG, model, ids: ids.slice(n * 5000, (n + 1) * 5000) })),
  );
  const insert = async (Model, name, docs) => {
    const made = [];
    for (let i = 0; i < docs.length; i += CHUNK) made.push(...await Model.insertMany(docs.slice(i, i + CHUNK)));
    await keep(name, made.map((d) => d._id));
    return made;
  };

  const counts = {};

  // ---- Teams: three, one private ----
  const teamSpecs = [
    ['Delivery crew', 'public', owners[0]], ['Design studio', 'restricted', owners[1 % owners.length]], ['Leadership circle', 'private', admin],
  ];
  const teams = await insert(Team, 'Team', teamSpecs.map(([name, visibility, owner]) => ({
    tenantId, name, nameKey: name.toLowerCase(), description: `${name} (sample)`, visibility, ownerId: owner._id, ...when(ago(DAYS + 20)),
  })));
  const rosters = teams.map((team, t) => {
    const others = users.filter((u) => String(u._id) !== String(team.ownerId));
    return [users.find((u) => String(u._id) === String(team.ownerId)), ...Array.from({ length: Math.min(3, others.length) }, (_, n) => others[(t + n * 2) % others.length])]
      .filter((u, n, all) => all.findIndex((x) => String(x._id) === String(u._id)) === n);
  });
  await insert(TeamMember, 'TeamMember', teams.flatMap((team, t) => rosters[t].map((u, n) => ({
    tenantId, teamId: team._id, userId: u._id, role: n === 0 ? 'manager' : 'member', joinedAt: ago(DAYS + 10), ...when(ago(DAYS + 10)),
  }))));
  counts.teams = teams.length;

  // ---- Clients: 24 created across the 18 months ----
  const lostIdx = new Set([1, 4, 7, 10, 13, 16]);
  const reactivatedIdx = new Set([2, 8, 14]);
  const inactiveIdx = new Set([5, 19]);
  const leadIdx = new Set([22, 23]);
  const historical = NAMES.map((name, i) => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    // The first clients are older than the history, so invoices exist from its first month; the last four are recent.
    const days = Math.max(20, (i < 20 ? DAYS + 75 - i * 23 : [80, 62, 44, 28][i - 20]) + between(-3, 3));
    const status = lostIdx.has(i) ? 'churned' : inactiveIdx.has(i) ? 'inactive' : leadIdx.has(i) ? 'lead' : 'active';
    const created = ago(days);
    return {
      tenantId, name, nameKey: clientNameKey(name), status, tier: ['strategic', 'key', 'standard', 'standard'][i % 4],
      industry: INDUSTRIES[i % INDUSTRIES.length], source: SOURCES[i % SOURCES.length], sentiment: status === 'churned' ? 'at_risk' : pick(['happy', 'neutral', 'neutral', 'at_risk']),
      website: `https://www.${slug}.example`, email: `hello@${slug}.example`, currency: i % 3 === 0 ? 'EUR' : 'USD', paymentTermsDays: [15, 30, 30, 45][i % 4],
      tags: ['sample', ...(i % 4 === 0 ? ['enterprise'] : []), ...(i % 5 === 0 ? ['renewal'] : [])],
      description: `${INDUSTRIES[i % INDUSTRIES.length]} company added for the Reports sample.`,
      ownerId: owners[i % owners.length]._id, teamId: i % 3 === 1 ? teams[i % teams.length]._id : undefined,
      lastContactAt: leadIdx.has(i) ? ago(between(2, 20)) : status === 'churned' || status === 'inactive' ? ago(between(120, 300)) : ago(between(2, 70)),
      createdBy: admin._id, updatedBy: admin._id, ...when(created),
    };
  });
  const mine = await insert(Client, 'Client', historical);
  counts.clients = mine.length;

  // ---- Status history: backfill churn and reactivation, for these clients and seed:clients' ----
  const existing = await Client.find({ tenantId, _id: { $nin: mine.map((c) => c._id) } }).sort({ createdAt: 1, _id: 1 }).lean();
  const changes = [];
  const change = (clientId, from, to, at) => { if (+at < nowMs) changes.push({ tenantId, clientId, from, to, at, byId: admin._id }); };
  const until = new Map(); // when a client stopped being billable
  const lifecycle = (client, index, isMine) => {
    const created = +client.createdAt;
    const span = nowMs - created;
    const at = (fraction) => new Date(created + span * fraction);
    if (client.status === 'lead') return;
    change(client._id, 'lead', 'active', new Date(created + between(3, 20) * DAY));
    if (client.status === 'churned') {
      change(client._id, 'active', 'churned', at(isMine ? 0.35 + (index % 5) * 0.1 : 0.55));
      until.set(String(client._id), +at(isMine ? 0.35 + (index % 5) * 0.1 : 0.55));
    } else if (client.status === 'inactive') {
      change(client._id, 'active', 'inactive', at(0.6));
      until.set(String(client._id), +at(0.6));
    } else if (isMine ? reactivatedIdx.has(index) : index % 3 === 0 && index < 12) {
      const churn = 0.3 + (index % 4) * 0.05;
      change(client._id, 'active', 'churned', at(churn));
      change(client._id, 'churned', 'active', at(churn + 0.2 + (index % 3) * 0.05));
    } else if (!isMine && index % 7 === 2) {
      change(client._id, 'active', 'inactive', at(0.4));
      change(client._id, 'inactive', 'active', at(0.65));
    }
  };
  mine.forEach((c, i) => lifecycle(c, i, true));
  existing.forEach((c, i) => lifecycle(c, i, false));
  await insert(ClientStatusChange, 'ClientStatusChange', changes);
  counts.statusChanges = changes.length;

  // Clients that can be billed or sold to: their dates and currency, when they existed and stopped.
  const billable = [...mine, ...existing.filter((c) => !c.deletedAt)]
    .filter((c) => c.status !== 'lead')
    .map((c) => ({ id: c._id, currency: c.currency || 'USD', since: +c.createdAt, until: until.get(String(c._id)) ?? Infinity, terms: c.paymentTermsDays || 30, ownerId: c.ownerId, name: c.name }));
  const clientAt = (currency, at) => {
    const ok = billable.filter((c) => c.currency === currency && c.since < at - DAY && c.until > at);
    return ok.length ? pick(ok) : null;
  };
  const live = [...mine, ...existing].filter((c) => !c.deletedAt && c.status !== 'lead');

  // ---- Invoices and payments ----
  const drafts = [];
  const lines = (scale) => Array.from({ length: between(1, 3) }, () => ({
    description: pick(INVOICE_LINES), quantity: between(1, 10), unitPrice: Math.round(between(150, 800) * scale * 100) / 100, taxRate: pick([0, 0, 5, 7.25, 10]),
  }));
  const addInvoice = (client, issued, { status = 'sent', payAt = null, share = 1, scale = 1, termsDays } = {}) => {
    const issueDate = issued;
    const dueDate = new Date(+issueDate + (termsDays ?? client.terms) * DAY);
    const draft = {
      tenantId, clientId: client.id, items: lines(scale), discount: rng() < 0.15 ? 100 : 0, currency: client.currency,
      issueDate, dueDate, status, payments: [], createdBy: admin._id, ...(status !== 'draft' && { sentAt: issueDate }), ...(status === 'void' && { voidedAt: new Date(+issueDate + 3 * DAY) }),
      ...when(issueDate),
    };
    if (payAt) {
      const amount = Math.round(invoiceTotals(draft).total * share * 100) / 100;
      draft.payments = [{ amount, paidAt: payAt, method: pick(['bank_transfer', 'card', 'card', 'check', 'cash']), reference: `PAY-${drafts.length + 1}`, recordedBy: admin._id }];
    }
    drafts.push(draft);
  };
  const monthsStart = (k) => utc.startOf('month').minus({ months: k });
  for (let k = MONTHS - 1; k >= 0; k -= 1) {
    const from = +monthsStart(k).toJSDate();
    const to = Math.min(+monthsStart(k - 1).toJSDate(), nowMs);
    const scale = 1 + (MONTHS - 1 - k) * 0.05;
    for (const [currency, n] of [['USD', 2 + (k % 3 === 0 ? 1 : 0)], ['EUR', 1 + (k % 4 === 0 ? 1 : 0)]]) {
      for (let j = 0; j < n; j += 1) {
        const payAt = new Date(from + (to - from) * (0.2 + 0.7 * rng()));
        const issued = new Date(+payAt - between(5, 30) * DAY);
        const client = clientAt(currency, +issued);
        if (client) addInvoice(client, issued, { status: 'paid', payAt, scale: scale * (currency === 'EUR' ? 0.9 : 1) });
      }
    }
  }
  // Part paid, recent.
  for (let j = 0; j < 6; j += 1) {
    const issued = ago(between(8, 50));
    const client = clientAt(j % 3 === 2 ? 'EUR' : 'USD', +issued);
    if (client) addInvoice(client, issued, { payAt: new Date(+issued + between(3, 7) * DAY), share: 0.4 });
  }
  // Unpaid, in every ageing bucket: current, then 1–30, 31–60, 61–90 and 90+ days late.
  for (const [currency, lateDays] of [['USD', [-10, 12, 45, 75, 130]], ['EUR', [-6, 20, 70]], ['USD', [-3, 25, 50]]]) {
    for (const late of lateDays) {
      const client = clientAt(currency, nowMs - 120 * DAY) || clientAt(currency, nowMs - 40 * DAY);
      if (client) addInvoice(client, new Date(nowMs - (client.terms + late) * DAY), { scale: 1 + rng() * 0.6 });
    }
  }
  for (const [status, daysAgo] of [['void', 200], ['void', 90], ['void', 30], ['draft', 2], ['draft', 6]]) {
    const client = clientAt('USD', nowMs - daysAgo * DAY);
    if (client) addInvoice(client, ago(daysAgo), { status });
  }
  // Numbers from the shared counter's next values, in issue order per year.
  drafts.sort((a, b) => +a.issueDate - +b.issueDate);
  const seq = {};
  for (const d of drafts) {
    const year = d.issueDate.getUTCFullYear();
    if (seq[year] === undefined) {
      const counter = await ClientCounter.findOne({ tenantId, key: `invoice-${year}` }).lean();
      const taken = await ClientInvoice.find({ tenantId, number: new RegExp(`^INV-${year}-`) }).select('number').lean();
      seq[year] = Math.max(counter?.seq || 0, ...taken.map((t) => Number(t.number.slice(9)) || 0));
    }
    seq[year] += 1;
    d.number = `INV-${year}-${String(seq[year]).padStart(4, '0')}`;
  }
  const invoices = await insert(ClientInvoice, 'ClientInvoice', drafts);
  for (const [year, n] of Object.entries(seq)) await ClientCounter.updateOne({ tenantId, key: `invoice-${year}` }, { $set: { seq: n } }, { upsert: true });
  counts.invoices = invoices.length;

  // ---- Deals: 3–6 won and 3–6 lost in each of the last six quarters, and open ones ----
  const deals = [];
  const orderIn = {};
  const addDeal = (client, stage, createdAt, closedAt, expectedCloseAt, lostReason) => {
    orderIn[stage] = (orderIn[stage] || 0) + 1;
    deals.push({
      tenantId, clientId: client.id, ownerId: client.ownerId, stage, probability: STAGE_PROBABILITY[stage], currency: client.currency,
      title: pick(DEAL_TITLES), value: Math.round(between(5000, 52000) / 250) * 250, order: orderIn[stage], expectedCloseAt, closedAt, lostReason,
      createdAt, updatedAt: closedAt || createdAt,
    });
  };
  for (let q = 0; q < 6; q += 1) {
    const from = +utc.startOf('quarter').minus({ quarters: q }).toJSDate();
    const next = +utc.startOf('quarter').minus({ quarters: q - 1 }).toJSDate();
    const to = Math.min(next, nowMs - HOUR) > from ? Math.min(next, nowMs - HOUR) : nowMs;
    for (const stage of ['won', 'lost']) {
      const n = between(3, 6);
      for (let j = 0; j < n; j += 1) {
        // Spread across the quarter, evenly enough that no quarter is left empty.
        const closedAt = new Date(from + ((to - from) * (j + 0.2 + rng() * 0.6)) / n);
        const client = clientAt(rng() < 0.25 ? 'EUR' : 'USD', +closedAt - 14 * DAY) || clientAt('USD', +closedAt - 14 * DAY);
        if (!client) continue;
        const createdAt = new Date(Math.max(+closedAt - between(14, 90) * DAY, client.since + DAY));
        const reason = stage === 'lost' && !(q === 2 && j === 0) ? LOST_REASONS[(q + j * 2 + between(0, 2)) % LOST_REASONS.length] : undefined;
        addDeal(client, stage, createdAt, closedAt, rng() < 0.25 ? undefined : new Date(+closedAt + between(-10, 10) * DAY), reason);
      }
    }
  }
  for (const stage of ['lead', 'lead', 'lead', 'qualified', 'qualified', 'qualified', 'proposal', 'proposal', 'proposal', 'negotiation', 'negotiation', 'negotiation']) {
    const createdAt = ago(between(4, 100));
    const client = clientAt(rng() < 0.3 ? 'EUR' : 'USD', +createdAt) || clientAt('USD', +createdAt);
    if (client) addDeal(client, stage, createdAt, null, rng() < 0.3 ? undefined : ago(-between(7, 150)), undefined);
  }
  await insert(ClientDeal, 'ClientDeal', deals);
  counts.deals = deals.length;

  // ---- Projects: on time, late, over budget, overdue and running ----
  const kinds = ['onTime', 'late', 'onTime', 'overBudget', 'overdue', 'running'];
  const projects = Array.from({ length: 36 }, (_, i) => {
    const created = ago(Math.max(25, DAYS - i * 14 + between(-3, 3)));
    let kind = kinds[i % kinds.length];
    const start = created;
    let due = new Date(+created + between(30, 120) * DAY);
    let completedAt = null;
    const budget = Math.round(between(6000, 90000) / 500) * 500;
    let spent = Math.round(budget * (0.3 + rng() * 0.6));
    if (kind === 'onTime' || kind === 'late' || kind === 'overBudget') {
      completedAt = kind === 'late' ? new Date(+due + between(4, 30) * DAY) : new Date(+due - between(0, 10) * DAY);
      if (+completedAt > nowMs - 2 * DAY) { kind = 'running'; completedAt = null; }
    }
    if (kind === 'running') due = ago(-between(10, 90));
    if (kind === 'overdue') due = ago(between(5, 80));
    if (kind === 'overBudget') spent = Math.round(budget * (1.05 + rng() * 0.35));
    if (kind === 'onTime') spent = Math.round(budget * (0.6 + rng() * 0.35));
    const client = rng() < 0.75 ? pick(live) : null;
    return {
      tenantId, title: `${pick(PROJECT_VERBS)} ${pick(PROJECT_SUBJECTS).toLowerCase()}`, description: 'Sample project for the Reports module.',
      status: 'active', code: `RPT-${String(i + 1).padStart(3, '0')}`, ...(client ? { clientId: client._id, client: client.name } : { client: pick(['Walk-in customer', 'Internal', 'Partner program']) }),
      category: CATEGORIES[i % CATEGORIES.length], priority: PRIORITIES[(i + 1) % PRIORITIES.length], budget, spent, startDate: start, dueDate: due, completedAt,
      createdBy: users[i % users.length]._id, ...when(created),
    };
  });
  await insert(Project, 'Project', projects);
  counts.projects = projects.length;

  // ---- Team tasks: some finished every week, and open, blocked and overdue ones ----
  const tasks = [];
  const weekStart = utc.startOf('week');
  for (let w = Math.floor(DAYS / 7); w >= 0; w -= 1) {
    const monday = +weekStart.minus({ weeks: w }).toJSDate();
    teams.forEach((team, t) => {
      for (let j = 0; j < between(2, 4); j += 1) {
        const completedAt = new Date(monday + between(0, 4) * DAY + between(9, 17) * HOUR);
        if (+completedAt > nowMs) continue;
        const createdAt = new Date(+completedAt - between(2, 20) * DAY);
        const assignee = pick(rosters[t]);
        tasks.push({
          tenantId, teamId: team._id, title: pick(TASK_TITLES), status: 'completed', priority: pick(PRIORITIES), assigneeId: assignee._id, completedBy: assignee._id,
          dueAt: new Date(+createdAt + between(5, 18) * DAY), completedAt, createdBy: rosters[t][0]._id, createdAt, updatedAt: completedAt,
        });
      }
    });
  }
  teams.forEach((team, t) => {
    const states = ['todo', 'todo', 'in_progress', 'in_progress', 'in_progress', 'blocked', 'blocked', 'todo', 'in_progress', 'todo'];
    states.forEach((status, j) => {
      const createdAt = ago(between(3, 60));
      const overdue = j % 3 === 0;
      tasks.push({
        tenantId, teamId: team._id, title: pick(TASK_TITLES), status, priority: pick(PRIORITIES), assigneeId: j === 9 ? null : pick(rosters[t])._id,
        dueAt: overdue ? ago(between(2, 30)) : ago(-between(2, 25)), createdBy: rosters[t][0]._id, ...when(createdAt),
      });
    });
  });
  await insert(TeamTask, 'TeamTask', tasks);
  counts.tasks = tasks.length;

  // ---- Calendar: about three events a week, plus a few coming up ----
  const events = [];
  const slugs = new Set();
  const addEvent = (start, hours, extra = {}) => {
    const title = pick(EVENT_TITLES);
    let slug;
    do slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.randomBytes(4).toString('hex')}`; while (slugs.has(slug));
    slugs.add(slug);
    const client = rng() < 0.15 ? pick(live) : null;
    events.push({
      tenantId, title, slug, start, end: new Date(+start + hours * HOUR), timeZone: 'UTC', status: 'published', visibility: 'restricted',
      createdBy: pick(owners)._id, ...(client && { clientId: client._id }), ...when(new Date(+start - 3 * DAY)), ...extra,
    });
  };
  for (let w = Math.floor(DAYS / 7); w >= -3; w -= 1) {
    const monday = +weekStart.minus({ weeks: w }).toJSDate();
    for (let j = 0; j < between(2, 4); j += 1) {
      const start = new Date(monday + between(0, 4) * DAY + between(9, 16) * HOUR);
      const roll = rng();
      addEvent(start, pick([1, 1, 2]), roll < 0.07 ? { status: 'cancelled' } : roll < 0.11 ? { status: 'postponed' } : {});
    }
  }
  await insert(CalendarEvent, 'CalendarEvent', events);
  counts.events = events.length;

  // ---- Documents: small real files, their activity and share links ----
  const folders = await insert(DocItem, 'DocItem', ['Contracts', 'Reports', 'Design assets'].map((name) => ({
    tenantId, kind: 'folder', name: `${name} (sample)`, ownerId: admin._id, visibility: 'view', demo: true, updatedBy: admin._id, ...when(ago(DAYS)),
  })));
  const fileIds = [];
  const docs = [];
  for (let i = 0; i < 40; i += 1) {
    const ext = FILE_EXTS[(i * 3 + Math.floor(i / 8)) % FILE_EXTS.length];
    const label = `${FILE_NAMES[i % FILE_NAMES.length]} ${i + 1}`;
    const owner = users[i % users.length];
    const created = ago(Math.max(2, DAYS - i * 13 + between(-3, 3)));
    const stored = await storeBuffer(fileBytes(ext, label), { fileName: `${label}.${ext}`, ext, metadata: { tenantId: String(tenantId), demo: true, seedTag: TAG } });
    fileIds.push(stored.fileId);
    const folder = i % 4 === 3 ? null : folders[i % folders.length];
    docs.push({
      tenantId, kind: 'file', name: label, ownerId: owner._id, visibility: 'view', demo: true, parentId: folder?._id ?? null, ancestors: folder ? [folder._id] : [],
      tags: i % 3 === 0 ? ['sample'] : [], updatedBy: owner._id,
      versions: [{ no: 1, fileId: stored.fileId, size: stored.size, sha256: stored.sha256, mimeType: FILE_TYPES[ext].mimeType, ext, originalName: `${label}.${ext}`, uploadedBy: owner._id, uploadedAt: created }],
      ...when(created),
    });
  }
  await keep('gridfs', fileIds);
  const files = await insert(DocItem, 'DocItem', docs);
  const activity = [];
  files.forEach((doc, i) => {
    const owner = users[i % users.length];
    const log = (action, at, who = owner, detail) => activity.push({ tenantId, docId: doc._id, actor: { userId: who._id, name: who.name }, action, detail, createdAt: at });
    log('created', doc.createdAt, owner, 'Uploaded the file');
    const span = (nowMs - +doc.createdAt) / DAY;
    for (let v = 0; v < between(3, 9); v += 1) log('viewed', new Date(+doc.createdAt + (0.02 + rng() * 0.98) * span * DAY - 1), pick(users));
    for (let d = 0; d < between(0, 3); d += 1) log('downloaded', new Date(+doc.createdAt + (0.05 + rng() * 0.95) * span * DAY - 1), pick(users));
  });
  const linkStates = [['active', 20], ['active', 5], ['active', 60], ['expired', -2], ['expired', -4], ['expired', -5], ['revoked', 10], ['revoked', -3]];
  const links = linkStates.map(([state, daysLeft], n) => ({
    tenantId, docId: files[n * 4 + 1]._id, token: crypto.randomBytes(32).toString('hex'), createdBy: admin._id,
    expiresAt: ago(-daysLeft), ...(state === 'revoked' && { revokedAt: ago(1 + n) }), views: between(0, 14), ...when(ago(Math.abs(daysLeft) + 14)),
  }));
  links.forEach((link, n) => activity.push({ tenantId, docId: link.docId, actor: { userId: admin._id, name: admin.name }, action: 'link_created', detail: 'Created a share link', createdAt: ago(Math.abs(linkStates[n][1]) + 14) }));
  await insert(DocActivity, 'DocActivity', activity);
  await insert(DocShareLink, 'DocShareLink', links);
  counts.documents = files.length;

  // ---- Messaging: direct and group conversations with messages every day ----
  const known = new Set((await Conversation.find({ tenantId, type: 'direct' }).select('directKey').lean()).map((c) => c.directKey));
  const pairs = [];
  for (let a = 0; a < users.length && pairs.length < 3; a += 1) {
    for (let b = a + 1; b < users.length && pairs.length < 3; b += 1) {
      const key = [String(users[a]._id), String(users[b]._id)].sort().join(':');
      if (!known.has(key)) { pairs.push({ key, people: [users[a], users[b]] }); known.add(key); }
    }
  }
  const convSpecs = [
    ...pairs.map((p) => ({ type: 'direct', directKey: p.key, people: p.people, busy: 3 })),
    { type: 'group', name: 'Project updates (sample)', people: users.slice(0, Math.min(users.length, 5)), busy: 6 },
    { type: 'group', name: 'Team lounge (sample)', people: users, busy: 5 },
  ];
  const conversations = await insert(Conversation, 'Conversation', convSpecs.map((c) => ({
    tenantId, type: c.type, directKey: c.directKey, name: c.name, createdBy: c.people[0]._id, ...when(ago(DAYS + 15)),
  })));
  await insert(ConversationMember, 'ConversationMember', conversations.flatMap((conv, n) => convSpecs[n].people.map((u, j) => ({
    tenantId, conversationId: conv._id, userId: u._id, role: conv.type === 'group' && j === 0 ? 'admin' : 'member', joinedAt: ago(DAYS + 15), ...when(ago(DAYS + 15)),
  }))));
  const messages = [];
  conversations.forEach((conv, n) => {
    const spec = convSpecs[n];
    let seq = 0;
    if (conv.type === 'group') {
      seq += 1;
      messages.push({ tenantId, conversationId: conv._id, seq, senderId: spec.people[0]._id, kind: 'system', system: { action: 'created', actorName: spec.people[0].name, name: spec.name }, ...when(ago(DAYS + 15)) });
    }
    for (let d = DAYS; d >= 0; d -= 1) {
      const dayStart = DateTime.fromMillis(nowMs - d * DAY, { zone: 'utc' }).startOf('day');
      const weekend = dayStart.weekday > 5;
      if (rng() < (weekend ? 0.6 : 0.12)) continue;
      const total = weekend ? between(1, 2) : between(1, spec.busy);
      const times = Array.from({ length: total }, () => +dayStart.toJSDate() + between(8, 19) * HOUR + between(0, 59) * 60_000).sort((x, y) => x - y);
      for (const time of times) {
        if (time > nowMs) continue;
        seq += 1;
        messages.push({ tenantId, conversationId: conv._id, seq, senderId: pick(spec.people)._id, kind: 'text', text: pick(CHAT_LINES), ...when(new Date(time)) });
      }
    }
    spec.last = seq;
  });
  // Reported messages: chosen before they are stored, so removed ones can be marked.
  const written = messages.filter((m) => m.kind === 'text' && +m.createdAt < nowMs - 20 * DAY && +m.createdAt > nowMs - 480 * DAY);
  const reportStatuses = ['open', 'open', 'open', 'dismissed', 'dismissed', 'dismissed', 'dismissed', 'removed', 'removed', 'removed'];
  const reported = reportStatuses.map((status, j) => ({ status, message: written[Math.floor(((j + 0.5) / reportStatuses.length) * written.length)] }));
  for (const r of reported) if (r.status === 'removed') r.message.moderated = true;
  const savedMessages = await insert(Message, 'Message', messages);
  counts.messages = savedMessages.length;
  for (const [n, conv] of conversations.entries()) {
    const last = savedMessages.filter((m) => String(m.conversationId) === String(conv._id)).at(-1);
    await Conversation.updateOne({ _id: conv._id }, { $set: { seq: convSpecs[n].last, lastMessageAt: last?.createdAt, ...(last && { lastMessage: { messageId: last._id, seq: last.seq, senderId: last.senderId, kind: last.kind, preview: last.text } }) } }, { timestamps: false });
    await ConversationMember.updateMany({ conversationId: conv._id }, { $set: { lastReadSeq: convSpecs[n].last, lastDeliveredSeq: convSpecs[n].last } }, { timestamps: false });
  }
  const byId = new Map(users.map((u) => [String(u._id), u]));
  await insert(MessageReport, 'MessageReport', reported.map(({ status, message }, j) => {
    const stored = savedMessages.find((m) => String(m.conversationId) === String(message.conversationId) && m.seq === message.seq);
    const spec = convSpecs[conversations.findIndex((c) => String(c._id) === String(message.conversationId))];
    const reporter = spec.people.find((u) => String(u._id) !== String(message.senderId));
    const at = new Date(+message.createdAt + between(1, 20) * HOUR);
    return {
      tenantId, reporterId: reporter._id, conversationId: message.conversationId, messageId: stored._id, reportedUserId: message.senderId, reason: REPORT_REASONS[j % REPORT_REASONS.length],
      message: { messageId: stored._id, senderId: message.senderId, senderName: byId.get(String(message.senderId))?.name, text: message.text, createdAt: message.createdAt },
      status, ...(status !== 'open' && { resolvedBy: admin._id, resolvedAt: new Date(+at + 6 * HOUR) }), ...when(at),
    };
  }));

  // ---- Audit entries across every category, more of them recently ----
  const audits = Array.from({ length: 540 }, (_, i) => {
    const category = Object.keys(AUDIT)[i % Object.keys(AUDIT).length];
    const [action, summary] = pick(AUDIT[category]);
    const actor = pick(users);
    const at = ago(Math.max(0.1, DAYS * rng() ** 1.5));
    return {
      tenantId, actor: { userId: actor._id, name: actor.name, email: actor.email, role: actor.role }, action, category,
      status: rng() < (category === 'auth' ? 0.14 : 0.03) ? 'failure' : 'success', summary,
      target: { type: category, label: `Sample ${category} ${i + 1}` }, ip: `203.0.113.${between(1, 254)}`, userAgent: 'Reports sample data', createdAt: at,
    };
  });
  await insert(AuditLog, 'AuditLog', audits);
  counts.audit = audits.length;

  return { workspace: tenant.name, ...counts };
}

async function main() {
  const args = process.argv.slice(2);
  const reset = args.includes('--reset');
  const slug = args.find((a) => !a.startsWith('-')) || 'acme';
  await mongoose.connect(process.env.MONGO_URI);
  try {
    const tenant = await Tenant.findOne({ slug }).lean();
    if (!tenant) throw new Error(`Workspace “${slug}” not found. Run \`npm run seed\` first.`);
    const result = await seedReports({ tenantId: tenant._id, reset });
    if (result.alreadySeeded) console.log(`The reports sample is already in ${result.workspace}. Run with --reset to remove it.`);
    else if (reset) console.log(`Removed the reports sample from ${result.workspace} (${result.removed} groups of records).`);
    else {
      console.log(`Seeded reports data for ${result.workspace}:`);
      console.table({ ...result, workspace: undefined });
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
