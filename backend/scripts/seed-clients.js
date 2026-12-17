/**
 * Clients seed
 * Usage: npm run seed:clients   (run `npm run seed` first — it creates the Acme tenant, users and projects)
 *
 * Replaces the Acme workspace's clients data with a sample that shows every feature:
 *  - 30 clients (plus one in the trash) across every status, tier, industry, source and sentiment,
 *    so every health band shows; the 10 client names already on seeded projects become clients
 *    and those projects are linked to them
 *  - 2–5 contacts each with one primary; 6–15 timeline entries each (calls, emails, meetings,
 *    notes, system entries, mentions and pinned notes); open, done and overdue tasks
 *  - deals in every stage, won and lost (with reasons); invoices that are draft, sent, partly paid,
 *    paid, overdue and void, numbered INV-YYYY-0001 from the same counter the API uses
 *  - custom fields of every type, starred and pinned clients and a saved view for the admin,
 *    a pair of near-duplicates ("Pied Piper" and "Pied Piper, Inc.") to try merge on
 *  - a few existing seeded documents and calendar events linked to clients (if seed:documents /
 *    seed:calendar ran first; no files are created)
 * Every client is tagged "sample". Dates are relative to now. Projects, calendar, documents and
 * users are not changed apart from the client links. Needs no replica set.
 */
import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import Tenant from '../models/Tenant.model.js';
import User from '../models/User.model.js';
import Project from '../models/Project.model.js';
import DocItem from '../models/DocItem.model.js';
import CalendarEvent from '../models/CalendarEvent.model.js';
import { Team } from '../models/Team.model.js';
import {
  Client, ClientActivity, ClientContact, ClientCounter, ClientDeal, ClientField, ClientInvoice, ClientPref, ClientTask, ClientView,
  clientModels, clientNameKey,
} from '../models/Client.model.js';
import { STAGE_PROBABILITY, invoiceTotals } from '../services/clients/money.js';

const DAY = 86_400_000;

// name, status, tier, industry, source, sentiment, days since last contact, invoices, deals
// invoices: none | paid | open | partly | overdue | mixed | draft | void | trouble; deals: stages in order
const SPEC = [
  ['Northwind Traders', 'active', 'strategic', 'Retail', 'referral', 'happy', 3, 'mixed', ['negotiation', 'won']],
  ['Globex Corp', 'active', 'strategic', 'Manufacturing', 'partner', 'happy', 6, 'paid', ['proposal', 'won']],
  ['Initech', 'active', 'key', 'Software', 'website', 'neutral', 12, 'partly', ['qualified']],
  ['Umbrella Health', 'active', 'strategic', 'Healthcare', 'event', 'neutral', 20, 'overdue', ['negotiation']],
  ['Stark Logistics', 'active', 'key', 'Logistics', 'outbound', 'happy', 9, 'open', ['proposal', 'lost']],
  ['Wayne Retail', 'inactive', 'key', 'Retail', 'referral', 'at_risk', 75, 'overdue', []],
  ['Soylent Foods', 'active', 'standard', 'Food and beverage', 'website', 'neutral', 33, 'paid', ['lead']],
  ['Hooli Media', 'active', 'key', 'Media', 'partner', 'neutral', 11, 'draft', ['qualified', 'won']],
  ['Vandelay Imports', 'churned', 'standard', 'Wholesale', 'outbound', 'at_risk', 140, 'void', ['lost']],
  ['Cyberdyne Labs', 'active', 'strategic', 'Research', 'event', 'happy', 2, 'paid', ['proposal']],
  ['Pied Piper', 'active', 'standard', 'Software', 'website', 'happy', 5, 'open', ['qualified']],
  ['Pied Piper, Inc.', 'lead', 'standard', 'Software', 'website', 'neutral', 25, 'none', ['lead']],
  ['Bluth Company', 'active', 'key', 'Real estate', 'referral', 'neutral', 18, 'partly', ['negotiation']],
  ['Dunder Mifflin', 'active', 'standard', 'Paper and office supplies', 'outbound', 'neutral', 45, 'open', []],
  ['Gringotts Bank', 'active', 'strategic', 'Finance', 'partner', 'happy', 7, 'paid', ['won']],
  ['Oscorp Industries', 'inactive', 'key', 'Biotech', 'event', 'at_risk', 95, 'trouble', []],
  ['Wonka Confections', 'active', 'standard', 'Food and beverage', 'website', 'happy', 4, 'draft', ['proposal']],
  ['Tyrell Systems', 'lead', 'key', 'Robotics', 'outbound', 'neutral', 15, 'none', ['lead', 'qualified']],
  ['Pendant Publishing', 'lead', 'standard', 'Media', 'other', 'neutral', 52, 'none', ['lost']],
  ['Prestige Worldwide', 'churned', 'standard', 'Events', 'referral', 'at_risk', 180, 'paid', ['lost']],
  ['Massive Dynamic', 'active', 'strategic', 'Research', 'partner', 'neutral', 28, 'overdue', ['negotiation', 'proposal']],
  ['Sterling Cooper', 'active', 'key', 'Advertising', 'referral', 'happy', 10, 'paid', ['won']],
  ['Aperture Science', 'active', 'key', 'Research', 'event', 'neutral', 38, 'open', ['qualified']],
  ['Monsters Incorporated', 'active', 'standard', 'Energy', 'website', 'neutral', 60, 'partly', []],
  ['Los Pollos Hermanos', 'active', 'standard', 'Food and beverage', 'outbound', 'happy', 8, 'paid', []],
  ['Rekall Travel', 'inactive', 'standard', 'Travel', 'other', 'neutral', 110, 'void', []],
  ['Duff Beverages', 'lead', 'standard', 'Food and beverage', 'event', 'neutral', 30, 'none', ['qualified']],
  ['Acme Skyworks', 'active', 'key', 'Aerospace', 'partner', 'at_risk', 14, 'overdue', ['negotiation']],
  ['Black Mesa Energy', 'active', 'strategic', 'Energy', 'referral', 'happy', 1, 'mixed', ['proposal', 'won']],
  ['Zorg Industries', 'active', 'standard', 'Manufacturing', 'other', 'neutral', 22, 'open', ['lead']],
];
const PROJECT_CLIENTS = SPEC.slice(0, 10).map((row) => row[0]);

const FIRST = ['Ava', 'Liam', 'Noor', 'Mateo', 'Priya', 'Owen', 'Sofia', 'Kenji', 'Amara', 'Lucas', 'Elena', 'Tariq', 'Hana', 'Diego', 'Freya'];
const LAST = ['Okafor', 'Lindqvist', 'Moreau', 'Tanaka', 'Rossi', 'Haddad', 'Novak', 'Banerjee', 'Silva', 'Keller', 'Nguyen', 'Castillo', 'Murphy', 'Abara', 'Kowalski'];
const TITLES = [['Chief Executive Officer', 'decision_maker'], ['Finance Manager', 'billing'], ['Head of Engineering', 'technical'], ['Operations Lead', 'day_to_day'], ['Office Manager', 'other']];
const CITIES = [['Austin', 'TX', 'United States'], ['Toronto', 'ON', 'Canada'], ['Manchester', 'England', 'United Kingdom'], ['Rotterdam', 'South Holland', 'Netherlands'], ['Manila', 'Metro Manila', 'Philippines'], ['Melbourne', 'VIC', 'Australia']];
const COLORS = ['#2563eb', '#16a34a', '#d97706', '#9333ea', '#dc2626', '#0891b2', '#4f46e5', '#be185d'];
const TAG_POOL = ['vip', 'renewal', 'enterprise', 'new-business', 'referral-partner', 'priority', 'seasonal'];
// Pattern of timeline kinds, newest first; the first entry is always a real contact.
const KINDS = ['call', 'note', 'email', 'meeting', 'system', 'note', 'email', 'call', 'meeting', 'note', 'system', 'email', 'note', 'call', 'meeting'];
const BODIES = {
  call: ['Quarterly check-in call. Happy with turnaround; asked about adding a second phase.', 'Talked through the open invoice and agreed a payment date.', 'Short call to confirm the kickoff agenda.'],
  email: ['Sent the revised proposal with updated timelines.', 'Shared the monthly status report and next steps.', 'Followed up on the signed statement of work.'],
  meeting: ['On-site workshop with their leadership team. Captured goals for next year.', 'Demo of the new dashboard to the product group.', 'Contract review with legal and finance.'],
  note: ['Prefers email over calls before 10am.', 'Procurement needs a purchase order number on every invoice.', 'Budget cycle resets in January; revisit scope then.'],
  system: ['Status changed to “active”', 'Owner changed', 'Invoice sent', 'Deal moved to “proposal”'],
};

export async function seedClients({ tenantId, now = new Date() }) {
  const ago = (days) => new Date(+now - days * DAY);
  const tenant = await Tenant.findById(tenantId).lean();
  if (!tenant) throw new Error('Workspace not found. Run `npm run seed` first.');
  const users = await User.find({ tenantId, isActive: true }).sort({ createdAt: 1, _id: 1 }).lean();
  const byEmail = (email) => users.find((u) => u.email === email);
  const admin = byEmail('admin@acme.com') || users.find((u) => u.role === 'admin' || u.role === 'superadmin') || users[0];
  if (!admin) throw new Error('No users in this workspace. Run `npm run seed` first.');
  const staff = users.filter((u) => u.role !== 'user');
  const owners = staff.length ? staff : [admin];
  const teams = await Team.find({ tenantId, deletedAt: null }).sort({ _id: 1 }).limit(3).select('_id').lean();

  // Replace this module's data for the workspace, and the links other modules hold to it.
  for (const model of clientModels) await model.deleteMany({ tenantId });
  await Project.updateMany({ tenantId, clientId: { $ne: null } }, { $set: { clientId: null } }, { timestamps: false });
  await CalendarEvent.updateMany({ tenantId, clientId: { $ne: null } }, { $set: { clientId: null } }, { timestamps: false });
  await DocItem.updateMany({ tenantId, 'clientIds.0': { $exists: true } }, { $set: { clientIds: [] } }, { timestamps: false });

  // Custom fields: one of each type.
  await ClientField.insertMany([
    { key: 'segment', label: 'Segment', type: 'select', options: ['SMB', 'Mid-market', 'Enterprise'], order: 1 },
    { key: 'renewal_date', label: 'Contract renewal', type: 'date', order: 2 },
    { key: 'employees', label: 'Employees', type: 'number', order: 3 },
    { key: 'portal_url', label: 'Client portal', type: 'url', order: 4 },
    { key: 'po_number', label: 'PO number', type: 'text', order: 5 },
  ].map((f) => ({ ...f, tenantId })));

  const rows = [...SPEC, ['Fabrikam Ltd', 'churned', 'standard', 'Consulting', 'other', 'at_risk', 200, 'paid', []]];
  const clients = rows.map(([name, status, tier, industry, source, sentiment, since], i) => {
    const slug = clientNameKey(name).replace(/,? inc\.?$/, '').replace(/[^a-z0-9]+/g, '');
    const [city, region, country] = CITIES[i % CITIES.length];
    const trashed = i === rows.length - 1;
    return {
      tenantId, name, nameKey: clientNameKey(name), status, tier, industry, source, sentiment,
      legalName: `${name.replace(/,? Inc\.?$/, '')} ${i % 3 ? 'LLC' : 'Ltd'}`,
      website: `https://www.${slug}.example`, email: `hello@${slug}.example`, phone: `+1 555 01${String(10 + i).padStart(2, '0')}`,
      address: { line1: `${100 + i * 7} Market Street`, city, region, postalCode: `${10000 + i * 137}`, country },
      color: COLORS[i % COLORS.length], tags: ['sample', ...(i % 2 ? [] : [TAG_POOL[i % TAG_POOL.length]]), ...(tier === 'strategic' ? ['vip'] : [])].filter((t, n, a) => a.indexOf(t) === n),
      description: `${industry} company working with us since ${now.getUTCFullYear() - 1 + (i % 2)}. Sample client.`,
      ownerId: owners[i % owners.length]._id, teamId: teams.length && i % 4 === 0 ? teams[(i / 4) % teams.length]._id : undefined,
      currency: 'USD', paymentTermsDays: [15, 30, 30, 45, 60][i % 5], taxId: `TAX-${String(900100 + i)}`,
      custom: {
        segment: ['SMB', 'Mid-market', 'Enterprise'][tier === 'strategic' ? 2 : tier === 'key' ? 1 : 0],
        ...(i % 3 !== 2 && { renewal_date: ago(-(30 + i * 9)).toISOString().slice(0, 10) }),
        ...(i % 2 === 0 && { employees: 20 + i * 35 }),
        ...(i % 4 === 1 && { portal_url: `https://portal.${slug}.example` }),
        ...(i % 5 === 0 && { po_number: `PO-${4100 + i}` }),
      },
      lastContactAt: null, since,
      createdBy: admin._id, updatedBy: admin._id,
      createdAt: ago(400 - i * 9), updatedAt: ago(Math.min(since, 30)),
      deletedAt: trashed ? ago(6) : null, deletedBy: trashed ? admin._id : undefined,
    };
  });
  const inserted = await Client.insertMany(clients.map(({ since, ...c }) => c));

  // Contacts: 2–5 each, the first is primary.
  const contacts = inserted.flatMap((c, i) => {
    const slug = new URL(c.website).hostname.replace(/^www\./, '');
    const total = 2 + (i % 4);
    return Array.from({ length: total }, (_, n) => {
      const name = `${FIRST[(i + n * 4) % FIRST.length]} ${LAST[(i * 2 + n) % LAST.length]}`;
      const [jobTitle, role] = TITLES[n % TITLES.length];
      return {
        tenantId, clientId: c._id, name, jobTitle, role, isPrimary: n === 0,
        email: `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@${slug}`, phone: `+1 555 02${String(10 + i + n).padStart(2, '0')}`,
        notes: n === 0 ? 'Main point of contact.' : undefined, createdAt: c.createdAt,
      };
    });
  });
  const contactDocs = await ClientContact.insertMany(contacts);
  const contactsOf = (c) => contactDocs.filter((d) => String(d.clientId) === String(c._id));

  // Timeline: 6–15 entries each; newest is a real contact, so lastContactAt = since.
  const mentionable = users.filter((u) => String(u._id) !== String(admin._id)).slice(0, 3);
  const activities = [];
  inserted.forEach((c, i) => {
    const since = rows[i][6];
    const count = 6 + ((i * 5) % 10);
    const people = contactsOf(c);
    for (let n = 0; n < count; n++) {
      const kind = KINDS[n];
      const author = owners[(i + n) % owners.length];
      const pool = BODIES[kind];
      const withMention = kind === 'note' && n === 1 && mentionable.length && i % 3 === 0;
      activities.push({
        tenantId, clientId: c._id, kind, authorId: kind === 'system' ? undefined : author._id,
        body: `${pool[(i + n) % pool.length]}${withMention ? ` @${mentionable[0].name} please take a look.` : ''}`,
        mentions: withMention ? [mentionable[0]._id] : [],
        contactIds: kind === 'note' || kind === 'system' ? [] : [people[n % people.length]._id],
        occurredAt: new Date(+now - since * DAY - n * (3 + (i % 5)) * DAY - n * 3_600_000),
        pinned: kind === 'note' && n === 5 && i % 2 === 0,
      });
    }
  });
  await ClientActivity.insertMany(activities.map((a) => ({ ...a, createdAt: a.occurredAt, updatedAt: a.occurredAt })));
  for (const [i, c] of inserted.entries()) {
    await Client.updateOne({ _id: c._id }, { $set: { lastContactAt: new Date(+now - rows[i][6] * DAY) } }, { timestamps: false });
  }

  // Tasks: open, due soon, overdue and done.
  const tasks = inserted.flatMap((c, i) => {
    const owner = owners[i % owners.length];
    const base = { tenantId, clientId: c._id, assigneeId: owner._id, createdBy: admin._id };
    return [
      { ...base, title: 'Send quarterly review deck', dueAt: ago(-(2 + (i % 12))), priority: 'medium' },
      ...(i % 3 === 0 ? [{ ...base, title: 'Chase signed statement of work', dueAt: ago(1 + (i % 6)), priority: 'high' }] : []),
      ...(i % 2 === 0 ? [{ ...base, title: 'Update contact details', dueAt: ago(10 + i), priority: 'low', doneAt: ago(8 + i), doneBy: owner._id }] : []),
      ...(i % 5 === 0 ? [{ ...base, title: 'Plan renewal conversation', dueAt: ago(-(30 + i)), priority: 'medium' }] : []),
    ];
  });
  await ClientTask.insertMany(tasks);

  // Deals.
  const stageCount = {};
  const deals = inserted.flatMap((c, i) => rows[i][8].map((stage, n) => {
    const closed = stage === 'won' || stage === 'lost';
    stageCount[stage] = (stageCount[stage] || 0) + 1;
    return {
      tenantId, clientId: c._id, ownerId: c.ownerId, stage, probability: STAGE_PROBABILITY[stage], currency: 'USD',
      title: ['Website redesign', 'Support retainer', 'Mobile app phase 2', 'Analytics rollout', 'Platform migration'][(i + n) % 5],
      value: 4000 + ((i * 7 + n * 3) % 17) * 2750, order: stageCount[stage],
      expectedCloseAt: closed ? ago(10 + n * 20) : ago(-(14 + n * 21 + i)),
      closedAt: closed ? ago(10 + n * 20) : null,
      lostReason: stage === 'lost' ? ['Went with a cheaper vendor', 'Budget frozen', 'Project cancelled', 'Chose to build in-house'][i % 4] : undefined,
    };
  }));
  await ClientDeal.insertMany(deals);

  // Invoices.
  const ITEMS = [
    [{ description: 'Discovery workshop', quantity: 1, unitPrice: 4500, taxRate: 0 }, { description: 'Design sprint (days)', quantity: 0.5, unitPrice: 2400, taxRate: 7.25 }],
    [{ description: 'Monthly support retainer', quantity: 3, unitPrice: 1850, taxRate: 10 }],
    [{ description: 'Development (hours)', quantity: 62.5, unitPrice: 120, taxRate: 8.5 }, { description: 'Hosting setup', quantity: 1, unitPrice: 600, taxRate: 0 }],
    [{ description: 'Platform licence', quantity: 12, unitPrice: 249.99, taxRate: 5 }],
  ];
  const drafts = [];
  const invoiceProps = inserted.map((c, i) => ({ c, i, terms: c.paymentTermsDays, kind: rows[i][7] }));
  for (const { c, i, terms, kind } of invoiceProps) {
    const make = (n, issueAgo, status, extra = {}) => drafts.push({
      tenantId, clientId: c._id, items: ITEMS[(i + n) % ITEMS.length], discount: n === 0 && i % 4 === 0 ? 150 : 0, currency: 'USD',
      issueDate: ago(issueAgo), dueDate: ago(issueAgo - terms), status, createdBy: admin._id,
      notes: i % 3 === 0 ? 'Thank you for your business.' : undefined, payments: [], ...extra,
      ...(status !== 'draft' && { sentAt: ago(issueAgo) }), createdAt: ago(issueAgo), updatedAt: ago(issueAgo),
    });
    const paidIn = (issueAgo, share) => ({ share, at: ago(Math.max(1, issueAgo - 10)) });
    const [a, b, d, e] = [40 + (i % 20), 95 + i, 15, 20 + (i % 7)];
    switch (kind) {
      case 'paid': make(0, b, 'paid', { _pay: paidIn(b, 1) }); make(1, a + 50, 'paid', { _pay: paidIn(a + 50, 1) }); break;
      case 'open': make(0, 5 + (i % 6), 'sent'); make(1, b, 'paid', { _pay: paidIn(b, 1) }); break;
      case 'partly': make(0, 20 + (i % 8), 'sent', { _pay: paidIn(20, 0.4) }); make(1, b + 30, 'paid', { _pay: paidIn(b + 30, 1) }); break;
      case 'overdue': make(0, terms + e, 'sent'); make(1, b + 20, 'paid', { _pay: paidIn(b + 20, 1) }); break;
      case 'mixed':
        make(0, d, 'sent'); make(1, a + terms, 'sent', { _pay: paidIn(a + terms, 0.5) }); make(2, b, 'paid', { _pay: paidIn(b, 1) });
        make(3, 2, 'draft'); break;
      case 'draft': make(0, 1, 'draft'); make(1, b, 'paid', { _pay: paidIn(b, 1) }); break;
      case 'void': make(0, a + 10, 'void', { voidedAt: ago(a + 8) }); break;
      case 'trouble': make(0, terms + 70, 'sent'); make(1, terms + 30, 'sent', { _pay: paidIn(terms + 30, 0.25) }); break;
      default:
    }
  }
  // Numbers run in issue order per year, as the API's counter would hand them out.
  drafts.sort((x, y) => +x.issueDate - +y.issueDate);
  const seq = {};
  const invoices = drafts.map(({ _pay, ...inv }) => {
    const year = inv.issueDate.getUTCFullYear();
    seq[year] = (seq[year] || 0) + 1;
    const out = { ...inv, number: `INV-${year}-${String(seq[year]).padStart(4, '0')}` };
    if (_pay) {
      const { total } = invoiceTotals(out);
      const amount = Math.round(total * _pay.share * 100) / 100;
      out.payments = [{ amount, paidAt: _pay.at, method: ['bank_transfer', 'card', 'check'][seq[year] % 3], reference: `PAY-${year}-${seq[year]}`, recordedBy: admin._id }];
    }
    return out;
  });
  await ClientInvoice.insertMany(invoices);
  await ClientCounter.insertMany(Object.entries(seq).map(([year, n]) => ({ tenantId, key: `invoice-${year}`, seq: n })));

  // Prefs and a saved view for the admin.
  const live = inserted.filter((c) => !c.deletedAt);
  await ClientPref.insertMany([
    ...live.slice(0, 5).map((c) => ({ tenantId, userId: admin._id, clientId: c._id, starred: true, pinned: c.tier === 'strategic' })),
    { tenantId, userId: admin._id, clientId: live[9]._id, starred: false, pinned: true },
    ...(byEmail('manager@acme.com') ? [{ tenantId, userId: byEmail('manager@acme.com')._id, clientId: live[2]._id, starred: true, pinned: false }] : []),
  ]);
  await ClientView.insertMany([
    { tenantId, userId: admin._id, name: 'Strategic accounts', query: 'tier=strategic' },
    { tenantId, userId: admin._id, name: 'Leads to nurture', query: 'status=lead' },
  ]);

  // Projects named after the first ten clients are linked to them.
  let linked = 0;
  for (const name of PROJECT_CLIENTS) {
    const client = inserted.find((c) => c.name === name);
    const res = await Project.updateMany({ tenantId, client: name, deleted: false }, { $set: { clientId: client._id } }, { timestamps: false });
    linked += res.modifiedCount;
  }

  // Link a few existing documents and events (none are created).
  const docs = await DocItem.find({ tenantId, kind: 'file', deleted: false }).sort({ createdAt: 1, _id: 1 }).limit(4).select('_id').lean();
  for (const [n, doc] of docs.entries()) {
    await DocItem.updateOne({ _id: doc._id }, { $set: { clientIds: [live[n]._id, ...(n === 0 ? [live[1]._id] : [])] } }, { timestamps: false });
  }
  const events = await CalendarEvent.find({ tenantId, deleted: false }).sort({ start: 1, _id: 1 }).limit(5).select('_id').lean();
  for (const [n, event] of events.entries()) {
    await CalendarEvent.updateOne({ _id: event._id }, { $set: { clientId: live[n % 4]._id } }, { timestamps: false });
  }

  return {
    workspace: tenant.name, clients: inserted.length, contacts: contactDocs.length, deals: deals.length, invoices: invoices.length,
    activities: activities.length, tasks: tasks.length, projects: linked, documents: docs.length, events: events.length,
  };
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);
  try {
    const tenant = await Tenant.findOne({ slug: 'acme' }).lean();
    if (!tenant) throw new Error('Workspace “acme” not found. Run `npm run seed` first.');
    const result = await seedClients({ tenantId: tenant._id });
    console.log(`Seeded clients for ${result.workspace}:`);
    console.table({ ...result, workspace: undefined });
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
