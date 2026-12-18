import mongoose from 'mongoose';

const { Schema } = mongoose;
const { ObjectId } = Schema.Types;
const id = (ref, required = true) => ({ type: ObjectId, ref, required });
const tenant = { tenantId: id('Tenant') };
const client = { ...tenant, clientId: id('Client') };

export const CLIENT_STATUSES = ['lead', 'active', 'inactive', 'churned'];
export const CLIENT_TIERS = ['strategic', 'key', 'standard'];
export const CLIENT_SOURCES = ['referral', 'website', 'event', 'outbound', 'partner', 'other'];
export const SENTIMENTS = ['happy', 'neutral', 'at_risk'];
export const CONTACT_ROLES = ['decision_maker', 'billing', 'technical', 'day_to_day', 'other'];
export const DEAL_STAGE_LIST = ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'];
export const INVOICE_STATUSES = ['draft', 'sent', 'paid', 'void'];
export const PAYMENT_METHODS = ['bank_transfer', 'card', 'cash', 'check', 'other'];
export const ACTIVITY_KINDS = ['note', 'call', 'email', 'meeting', 'system'];
export const FIELD_TYPES = ['text', 'number', 'date', 'select', 'url'];

// Trimmed, lower-cased, inner spaces collapsed.
export const clientNameKey = (name) => String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

const clientSchema = new Schema({
  ...tenant,
  name: { type: String, required: true },
  nameKey: { type: String, required: true },
  legalName: String,
  status: { type: String, enum: CLIENT_STATUSES, default: 'lead' },
  tier: { type: String, enum: CLIENT_TIERS, default: 'standard' },
  industry: String,
  source: { type: String, enum: CLIENT_SOURCES, default: 'other' },
  website: String,
  email: String,
  phone: String,
  address: {
    _id: false,
    line1: String,
    line2: String,
    city: String,
    region: String,
    postalCode: String,
    country: String,
  },
  color: String,
  logoUrl: String,
  tags: { type: [String], default: [] },
  description: String,
  ownerId: id('User', false),
  teamId: id('Team', false),
  currency: { type: String, default: 'USD' },
  paymentTermsDays: { type: Number, default: 30, min: 0, max: 120 },
  taxId: String,
  custom: { type: Schema.Types.Mixed, default: {} },
  sentiment: { type: String, enum: SENTIMENTS, default: 'neutral' },
  lastContactAt: { type: Date, default: null },
  createdBy: id('User', false),
  updatedBy: id('User', false),
  deletedAt: { type: Date, default: null },
  deletedBy: id('User', false),
}, { timestamps: true, minimize: false });
clientSchema.pre('validate', function setNameKey(next) {
  if (this.name != null) this.nameKey = clientNameKey(this.name);
  next();
});
clientSchema.index({ tenantId: 1, nameKey: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });
clientSchema.index({ tenantId: 1, deletedAt: 1, status: 1 });
clientSchema.index({ tenantId: 1, ownerId: 1, deletedAt: 1 });
clientSchema.index({ tenantId: 1, deletedAt: 1 });

const contact = new Schema({
  ...client,
  name: { type: String, required: true },
  jobTitle: String,
  email: String,
  phone: String,
  role: { type: String, enum: CONTACT_ROLES, default: 'other' },
  isPrimary: { type: Boolean, default: false },
  notes: String,
  archivedAt: { type: Date, default: null },
}, { timestamps: true });
contact.index({ tenantId: 1, clientId: 1, archivedAt: 1 });
contact.index({ tenantId: 1, clientId: 1, isPrimary: 1 });

const deal = new Schema({
  ...client,
  title: { type: String, required: true },
  value: { type: Number, default: 0, min: 0 },
  currency: { type: String, default: 'USD' },
  stage: { type: String, enum: DEAL_STAGE_LIST, default: 'lead' },
  probability: { type: Number, min: 0, max: 100 },
  expectedCloseAt: Date,
  ownerId: id('User', false),
  lostReason: String,
  closedAt: { type: Date, default: null },
  order: { type: Number, default: 0 },
}, { timestamps: true });
deal.index({ tenantId: 1, stage: 1, order: 1 });
deal.index({ tenantId: 1, clientId: 1 });
// Reports filter deals by these dates (a missing date never matches a range).
deal.index({ tenantId: 1, createdAt: 1 });
deal.index({ tenantId: 1, closedAt: 1 });
deal.index({ tenantId: 1, expectedCloseAt: 1 });

const payment = new Schema({
  amount: { type: Number, required: true, min: 0 },
  paidAt: { type: Date, required: true },
  method: { type: String, enum: PAYMENT_METHODS, default: 'bank_transfer' },
  reference: String,
  recordedBy: id('User', false),
}, { timestamps: false });

const invoice = new Schema({
  ...client,
  number: { type: String, required: true },
  projectId: id('Project', false),
  issueDate: { type: Date, required: true },
  dueDate: { type: Date, required: true },
  items: [{
    _id: false,
    description: { type: String, required: true },
    quantity: { type: Number, default: 1, min: 0 },
    unitPrice: { type: Number, default: 0, min: 0 },
    taxRate: { type: Number, default: 0, min: 0 },
  }],
  discount: { type: Number, default: 0, min: 0 },
  currency: { type: String, default: 'USD' },
  notes: String,
  status: { type: String, enum: INVOICE_STATUSES, default: 'draft' },
  payments: [payment],
  sentAt: Date,
  voidedAt: Date,
  overdueNotifiedAt: Date, // set once the owner has been told it went overdue
  createdBy: id('User', false),
}, { timestamps: true });
invoice.index({ tenantId: 1, number: 1 }, { unique: true });
invoice.index({ tenantId: 1, clientId: 1, status: 1 });
invoice.index({ tenantId: 1, status: 1, dueDate: 1 });
// Reports: invoices by issue date, and payments by date (multikey on the embedded payments).
invoice.index({ tenantId: 1, issueDate: 1 });
invoice.index({ tenantId: 1, 'payments.paidAt': 1 });

const activity = new Schema({
  ...client,
  kind: { type: String, enum: ACTIVITY_KINDS, default: 'note' },
  body: { type: String, default: '' },
  contactIds: [id('ClientContact', false)],
  mentions: [id('User', false)],
  occurredAt: { type: Date, default: Date.now },
  pinned: { type: Boolean, default: false },
  authorId: id('User', false),
}, { timestamps: true });
activity.index({ tenantId: 1, clientId: 1, occurredAt: -1 });

const task = new Schema({
  ...client,
  title: { type: String, required: true },
  dueAt: Date,
  assigneeId: id('User', false),
  priority: { type: String, enum: ['low', 'medium', 'high'], default: 'medium' },
  doneAt: { type: Date, default: null },
  doneBy: id('User', false),
  dueNotifiedAt: Date, // set once the “due today” reminder went out
  createdBy: id('User', false),
}, { timestamps: true });
task.index({ tenantId: 1, clientId: 1, doneAt: 1, dueAt: 1 });
task.index({ tenantId: 1, assigneeId: 1, doneAt: 1, dueAt: 1 });

const field = new Schema({
  ...tenant,
  key: { type: String, required: true },
  label: { type: String, required: true },
  type: { type: String, enum: FIELD_TYPES, default: 'text' },
  options: { type: [String], default: [] },
  order: { type: Number, default: 0 },
}, { timestamps: true });
field.index({ tenantId: 1, key: 1 }, { unique: true });

const pref = new Schema({
  ...client,
  userId: id('User'),
  starred: { type: Boolean, default: false },
  pinned: { type: Boolean, default: false },
}, { timestamps: true });
pref.index({ tenantId: 1, userId: 1, clientId: 1 }, { unique: true });

const view = new Schema({
  ...tenant,
  userId: id('User'),
  name: { type: String, required: true },
  query: { type: String, default: '' },
}, { timestamps: true });
view.index({ tenantId: 1, userId: 1 });

// Per-workspace, per-year invoice number sequence.
const counter = new Schema({
  ...tenant,
  key: { type: String, required: true },
  seq: { type: Number, default: 0 },
});
counter.index({ tenantId: 1, key: 1 }, { unique: true });

// One row per status change (and per create with a status other than lead, with `from: null`).
// Indexes: { tenantId, at } (lifecycle reports by period) and { tenantId, clientId } (merge and purge).
const statusChange = new Schema({
  ...client,
  from: { type: String, enum: CLIENT_STATUSES, default: null },
  to: { type: String, enum: CLIENT_STATUSES, required: true },
  at: { type: Date, default: Date.now },
  byId: id('User', false),
});
statusChange.index({ tenantId: 1, at: 1 });
statusChange.index({ tenantId: 1, clientId: 1 });

export const Client = mongoose.model('Client', clientSchema);
export const ClientContact = mongoose.model('ClientContact', contact);
export const ClientDeal = mongoose.model('ClientDeal', deal);
export const ClientInvoice = mongoose.model('ClientInvoice', invoice);
export const ClientActivity = mongoose.model('ClientActivity', activity);
export const ClientTask = mongoose.model('ClientTask', task);
export const ClientField = mongoose.model('ClientField', field);
export const ClientPref = mongoose.model('ClientPref', pref);
export const ClientView = mongoose.model('ClientView', view);
export const ClientCounter = mongoose.model('ClientCounter', counter);
export const ClientStatusChange = mongoose.model('ClientStatusChange', statusChange);
export const clientModels = [Client, ClientContact, ClientDeal, ClientInvoice, ClientActivity, ClientTask, ClientField, ClientPref, ClientView, ClientCounter, ClientStatusChange];
