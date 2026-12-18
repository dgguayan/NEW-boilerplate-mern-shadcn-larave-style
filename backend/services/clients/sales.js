import mongoose from 'mongoose';
import { Client, ClientCounter, ClientDeal, ClientInvoice } from '../../models/Client.model.js';
import User from '../../models/User.model.js';
import Project from '../../models/Project.model.js';
import { audit } from '../../utils/audit.js';
import { cents, DEAL_STAGES, invoiceTotals, isOverdue, STAGE_PROBABILITY } from './money.js';
import { canEdit, loadClient } from './access.js';
import { addSystemActivity } from './people.js';

const fail = (message, status) => Object.assign(new Error(message), { status });
const oid = (value) => new mongoose.Types.ObjectId(String(value));
const CLOSED = ['won', 'lost'];

const log = (req, verb, client, summary) => audit(req, {
  action: `client.${verb}`, category: 'client', target: { type: 'client', id: client._id, label: client.name }, summary,
});
const money = (value, currency) => `${Number(value).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${currency || 'USD'}`;

async function requireEditor(user, client) {
  if (!canEdit(user, client)) throw fail('Only the client’s owner or an administrator can change its deals and invoices', 403);
}
// The project must be in this workspace and either unassigned or already this client's.
async function checkProject(user, client, projectId) {
  if (!projectId) return;
  const project = await Project.findOne({ _id: projectId, tenantId: user.tenantId, deleted: false }).select('clientId').lean();
  if (!project) throw fail('Project not found in this workspace', 422);
  if (project.clientId && String(project.clientId) !== String(client._id)) throw fail('That project belongs to another client', 422);
}
async function checkOwner(user, ownerId) {
  if (ownerId && !(await User.exists({ _id: ownerId, tenantId: user.tenantId, isActive: true }))) throw fail('Owner must be a member of this workspace', 422);
}

// ---- Deals ----
async function dealClient(user, dealId) {
  const deal = await ClientDeal.findOne({ _id: dealId, tenantId: user.tenantId });
  if (!deal) throw fail('Deal not found', 404);
  const client = await loadClient(user, deal.clientId);
  return { deal, client };
}

export async function dealBoard({ user, query = {} }) {
  const filter = { tenantId: user.tenantId };
  if (query.ownerId) filter.ownerId = query.ownerId;
  if (query.stage) filter.stage = query.stage;
  const deals = await ClientDeal.find(filter).sort({ order: 1, createdAt: 1 }).lean();
  const clients = await Client.find({ tenantId: user.tenantId, deletedAt: null, _id: { $in: deals.map((d) => d.clientId) } }).select('name color').lean();
  const byId = new Map(clients.map((c) => [String(c._id), c]));
  const owners = await User.find({ _id: { $in: deals.map((d) => d.ownerId).filter(Boolean) }, tenantId: user.tenantId }).select('name').lean();
  const ownerName = new Map(owners.map((o) => [String(o._id), o.name]));
  const stages = DEAL_STAGES.map((stage) => ({ stage, deals: [], total: 0, weighted: 0 }));
  for (const deal of deals) {
    const client = byId.get(String(deal.clientId));
    if (!client) continue; // clients in the trash leave the board
    const column = stages.find((s) => s.stage === deal.stage);
    const probability = deal.probability ?? STAGE_PROBABILITY[deal.stage];
    column.deals.push({ ...deal, probability, clientName: client.name, clientColor: client.color || null, ownerName: ownerName.get(String(deal.ownerId)) || null });
    column.total = cents(column.total + deal.value);
    column.weighted = cents(column.weighted + cents((deal.value * probability) / 100));
  }
  return { stages };
}

export async function listDeals({ user, id }) {
  const client = await loadClient(user, id);
  const items = await ClientDeal.find({ tenantId: user.tenantId, clientId: client._id }).sort({ createdAt: -1 }).lean();
  return { items };
}

export async function createDeal({ req, user, id, data }) {
  const client = await loadClient(user, id);
  await requireEditor(user, client);
  await checkOwner(user, data.ownerId);
  const stage = data.stage || 'lead';
  if (stage === 'lost' && !data.lostReason) throw fail('Say why the deal was lost', 422);
  const last = await ClientDeal.findOne({ tenantId: user.tenantId, stage }).sort({ order: -1 }).select('order').lean();
  const deal = await ClientDeal.create({
    currency: client.currency, ...data, stage,
    probability: data.probability ?? STAGE_PROBABILITY[stage],
    order: data.order ?? (last ? last.order + 1 : 0),
    closedAt: CLOSED.includes(stage) ? new Date() : null,
    ownerId: data.ownerId || user.userId, tenantId: user.tenantId, clientId: client._id,
  });
  log(req, 'deal_created', client, `Added deal “${deal.title}” to “${client.name}”`);
  if (CLOSED.includes(stage)) await addSystemActivity(client, user, `Deal “${deal.title}” ${stage}`);
  return { deal: deal.toObject() };
}

export async function updateDeal({ req, user, dealId, data }) {
  const { deal, client } = await dealClient(user, dealId);
  await requireEditor(user, client);
  await checkOwner(user, data.ownerId);
  const changes = { ...data };
  const stage = data.stage || deal.stage;
  const moved = stage !== deal.stage;
  if (moved) {
    if (data.probability === undefined) changes.probability = STAGE_PROBABILITY[stage];
    if (CLOSED.includes(stage)) {
      changes.closedAt = new Date();
    } else {
      changes.closedAt = null;
    }
    if (stage !== 'lost') changes.lostReason = null;
  }
  const reason = 'lostReason' in data ? data.lostReason : deal.lostReason;
  if (stage === 'lost' && !String(reason || '').trim()) throw fail('Say why the deal was lost', 422);
  await ClientDeal.updateOne({ _id: deal._id, tenantId: user.tenantId }, { $set: changes });
  const fresh = await ClientDeal.findOne({ _id: deal._id, tenantId: user.tenantId }).lean();
  log(req, 'deal_updated', client, `Updated deal “${fresh.title}” of “${client.name}” (${Object.keys(data).join(', ')})`);
  if (moved && CLOSED.includes(stage)) {
    await addSystemActivity(client, user, stage === 'won'
      ? `Deal “${fresh.title}” won`
      : `Deal “${fresh.title}” lost: ${fresh.lostReason}`);
  }
  return { deal: fresh };
}

export async function deleteDeal({ req, user, dealId }) {
  const { deal, client } = await dealClient(user, dealId);
  await requireEditor(user, client);
  await ClientDeal.deleteOne({ _id: deal._id, tenantId: user.tenantId });
  log(req, 'deal_deleted', client, `Deleted deal “${deal.title}” of “${client.name}”`);
  return { id: String(deal._id) };
}

// ---- Invoices ----
const present = (invoice, client) => ({
  ...invoice, totals: invoiceTotals(invoice),
  clientName: client?.name || null, clientTrashed: !!client?.deletedAt,
});

function checkTotals(invoice) {
  const { subtotal, tax, discount } = invoiceTotals(invoice);
  if (discount > cents(subtotal + tax)) throw fail('The discount can’t be larger than the invoice total', 422);
}

async function loadInvoice(user, invoiceId) {
  const invoice = await ClientInvoice.findOne({ _id: invoiceId, tenantId: user.tenantId });
  if (!invoice) throw fail('Invoice not found', 404);
  return invoice;
}
// Mutations need a live client and an editor; reads work for trashed clients too.
async function invoiceForEdit(user, invoiceId) {
  const invoice = await loadInvoice(user, invoiceId);
  const client = await loadClient(user, invoice.clientId);
  await requireEditor(user, client);
  return { invoice, client };
}
const reload = async (user, id, client) => present(await ClientInvoice.findOne({ _id: id, tenantId: user.tenantId }).lean(), client);

async function nextNumber(tenantId, year) {
  const counter = await ClientCounter.findOneAndUpdate({ tenantId, key: `invoice-${year}` }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return `INV-${year}-${String(counter.seq).padStart(4, '0')}`;
}

export async function listInvoices({ user, query = {}, now = new Date() }) {
  const scope = { tenantId: user.tenantId };
  if (query.clientId) scope.clientId = query.clientId;
  const all = await ClientInvoice.find(scope).sort({ issueDate: -1, number: -1 }).lean();
  const clients = await Client.find({ tenantId: user.tenantId, _id: { $in: [...new Set(all.map((i) => String(i.clientId)))] } }).select('name deletedAt').lean();
  const byId = new Map(clients.map((c) => [String(c._id), c]));
  const rows = all.map((i) => present(i, byId.get(String(i.clientId))));
  const totals = { outstanding: 0, overdue: 0, paidThisYear: 0 };
  for (const row of rows) {
    if (row.status === 'void') continue;
    const t = row.totals;
    if (row.status === 'sent') {
      totals.outstanding = cents(totals.outstanding + t.balance);
      if (isOverdue(row.dueDate, now)) totals.overdue = cents(totals.overdue + t.balance);
    }
    for (const p of row.payments || []) if (new Date(p.paidAt).getFullYear() === now.getFullYear()) totals.paidThisYear = cents(totals.paidThisYear + p.amount);
  }
  const items = rows.filter((row) => {
    if (!query.status) return true;
    return query.status === 'overdue' ? row.totals.state === 'overdue' : row.status === query.status;
  });
  return { items, totals };
}

export async function clientInvoices({ user, id }) {
  const client = await loadClient(user, id);
  const rows = await ClientInvoice.find({ tenantId: user.tenantId, clientId: client._id }).sort({ issueDate: -1, number: -1 }).lean();
  return { items: rows.map((i) => present(i, client)) };
}

export async function getInvoice({ user, invoiceId }) {
  const invoice = await loadInvoice(user, invoiceId);
  const client = await Client.findOne({ _id: invoice.clientId, tenantId: user.tenantId }).select('name deletedAt').lean();
  return { invoice: present(invoice.toObject(), client) };
}

export async function createInvoice({ req, user, id, data }) {
  const client = await loadClient(user, id);
  await requireEditor(user, client);
  await checkProject(user, client, data.projectId);
  const issueDate = data.issueDate || new Date();
  const dueDate = data.dueDate || new Date(new Date(issueDate).getTime() + (client.paymentTermsDays ?? 30) * 86_400_000);
  if (new Date(dueDate) < new Date(issueDate)) throw fail('The due date can’t be before the issue date', 422);
  checkTotals(data);
  const number = await nextNumber(user.tenantId, new Date().getFullYear());
  const invoice = await ClientInvoice.create({
    currency: client.currency, ...data, issueDate, dueDate, number, status: 'draft',
    tenantId: user.tenantId, clientId: client._id, createdBy: user.userId,
  });
  log(req, 'invoice_created', client, `Created invoice ${number} for “${client.name}”`);
  return { invoice: present(invoice.toObject(), client) };
}

export async function updateInvoice({ req, user, invoiceId, data }) {
  const { invoice, client } = await invoiceForEdit(user, invoiceId);
  if (invoice.status !== 'draft') throw fail('Only draft invoices can be edited', 409);
  await checkProject(user, client, data.projectId);
  const merged = { ...invoice.toObject(), ...data };
  if (new Date(merged.dueDate) < new Date(merged.issueDate)) throw fail('The due date can’t be before the issue date', 422);
  checkTotals(merged);
  const res = await ClientInvoice.updateOne({ _id: invoice._id, tenantId: user.tenantId, status: 'draft' }, { $set: data });
  if (!res.matchedCount) throw fail('Only draft invoices can be edited', 409);
  log(req, 'invoice_updated', client, `Updated invoice ${invoice.number} (${Object.keys(data).join(', ')})`);
  return { invoice: await reload(user, invoice._id, client) };
}

export async function deleteInvoice({ req, user, invoiceId }) {
  const { invoice, client } = await invoiceForEdit(user, invoiceId);
  const res = await ClientInvoice.deleteOne({ _id: invoice._id, tenantId: user.tenantId, status: 'draft' });
  if (!res.deletedCount) throw fail('Only draft invoices can be deleted', 409);
  log(req, 'invoice_deleted', client, `Deleted draft invoice ${invoice.number}`);
  return { id: String(invoice._id) };
}

export async function sendInvoice({ req, user, invoiceId }) {
  const { invoice, client } = await invoiceForEdit(user, invoiceId);
  if (invoiceTotals(invoice).total <= 0) throw fail('An invoice needs a total above zero before it can be sent', 422);
  const res = await ClientInvoice.updateOne({ _id: invoice._id, tenantId: user.tenantId, status: 'draft' }, { $set: { status: 'sent', sentAt: new Date() } });
  if (!res.matchedCount) throw fail('Only draft invoices can be sent', 409);
  log(req, 'invoice_sent', client, `Sent invoice ${invoice.number} to “${client.name}”`);
  await addSystemActivity(client, user, `Invoice ${invoice.number} sent`);
  return { invoice: await reload(user, invoice._id, client) };
}

export async function voidInvoice({ req, user, invoiceId }) {
  const { invoice, client } = await invoiceForEdit(user, invoiceId);
  const res = await ClientInvoice.updateOne(
    { _id: invoice._id, tenantId: user.tenantId, status: 'sent', 'payments.0': { $exists: false } },
    { $set: { status: 'void', voidedAt: new Date() } },
  );
  if (!res.matchedCount) {
    const current = await loadInvoice(user, invoiceId);
    if (current.status === 'sent' && current.payments?.length) throw fail('This invoice has payments recorded. It can’t be voided.', 409);
    throw fail('Only sent invoices can be voided', 409);
  }
  log(req, 'invoice_voided', client, `Voided invoice ${invoice.number}`);
  await addSystemActivity(client, user, `Invoice ${invoice.number} voided`);
  return { invoice: await reload(user, invoice._id, client) };
}

export async function recordPayment({ req, user, invoiceId, data }) {
  const { invoice, client } = await invoiceForEdit(user, invoiceId);
  const { total, balance } = invoiceTotals(invoice);
  const settled = () => fail(`Invoice ${invoice.number} is ${invoice.status === 'sent' ? 'not open' : invoice.status}, so it can’t take payments`, 409);
  if (invoice.status !== 'sent') throw settled();
  const amount = cents(data.amount);
  if (!(amount > 0)) throw fail('The payment must be at least 0.01', 422);
  if (amount > balance) throw fail(`The payment is more than the balance of ${money(balance, invoice.currency)}`, 422);
  const payment = {
    _id: new mongoose.Types.ObjectId(), amount, paidAt: new Date(data.paidAt || Date.now()), method: data.method || 'bank_transfer',
    ...(data.reference && { reference: data.reference }), recordedBy: oid(user.userId),
  };
  // One conditional write: a void (or another payment) that lands first leaves no match.
  const paidAfter = { $add: [{ $sum: '$payments.amount' }, amount] };
  const updated = await ClientInvoice.findOneAndUpdate(
    { _id: invoice._id, tenantId: user.tenantId, status: 'sent', $expr: { $lte: [paidAfter, total + 0.004] } },
    [{ $set: {
      payments: { $concatArrays: [{ $ifNull: ['$payments', []] }, [{ $literal: payment }]] },
      status: { $cond: [{ $gte: [paidAfter, total - 0.004] }, 'paid', 'sent'] },
    } }],
    { new: true },
  ).lean();
  if (!updated) {
    const current = await loadInvoice(user, invoiceId);
    if (current.status !== 'sent') throw settled();
    throw fail('The payment is more than the balance', 422);
  }
  log(req, 'payment_recorded', client, `Recorded a payment of ${money(amount, invoice.currency)} on invoice ${invoice.number}`);
  if (updated.status === 'paid') await addSystemActivity(client, user, `Invoice ${invoice.number} paid in full`);
  return { invoice: present(updated, client) };
}
