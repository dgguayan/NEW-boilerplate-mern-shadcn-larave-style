import mongoose from 'mongoose';

const { Schema } = mongoose;
const { ObjectId } = Schema.Types;
const id = (ref, required = true) => ({ type: ObjectId, ref, required });
const tenant = { tenantId: id('Tenant') };

export const VISIBILITIES = ['private', 'team', 'tenant'];

// A saved report: a query config (no zone) plus a chart type, shared privately, with a team or the workspace.
const savedReport = new Schema({
  ...tenant,
  ownerId: id('User'),
  name: { type: String, required: true, maxlength: 80 },
  description: { type: String, default: '', maxlength: 300 },
  config: { type: Schema.Types.Mixed, required: true },
  chart: { type: String, default: 'bar' },
  visibility: { type: String, enum: VISIBILITIES, default: 'private' },
  teamId: { ...id('Team', false), default: null },
  deletedAt: { type: Date, default: null },
}, { timestamps: true });
// Lists: "mine" and the shared lists, newest edit first.
savedReport.index({ tenantId: 1, deletedAt: 1, ownerId: 1, updatedAt: -1 }, { name: 'saved_mine' });
savedReport.index({ tenantId: 1, deletedAt: 1, visibility: 1, teamId: 1, updatedAt: -1 }, { name: 'saved_shared' });

// One row per user who starred a saved report.
const favorite = new Schema({ ...tenant, userId: id('User'), savedReportId: id('SavedReport') });
favorite.index({ tenantId: 1, userId: 1, savedReportId: 1 }, { unique: true, name: 'favorite_unique' });
favorite.index({ tenantId: 1, savedReportId: 1 }, { name: 'favorite_by_report' });

const widget = new Schema({
  id: { type: String, required: true, maxlength: 40 },
  savedReportId: { ...id('SavedReport', false), default: undefined },
  config: { type: Schema.Types.Mixed, default: undefined },
  chart: { type: String, default: 'bar' },
  title: { type: String, maxlength: 80 },
  x: { type: Number, min: 0, max: 11, required: true },
  y: { type: Number, min: 0, required: true },
  w: { type: Number, min: 1, max: 12, required: true },
  h: { type: Number, min: 1, max: 8, required: true },
}, { _id: false });

const dashboard = new Schema({
  ...tenant,
  ownerId: id('User'),
  name: { type: String, required: true, maxlength: 80 },
  visibility: { type: String, enum: VISIBILITIES, default: 'private' },
  teamId: { ...id('Team', false), default: null },
  widgets: { type: [widget], validate: (v) => v.length <= 24 },
  range: { type: Schema.Types.Mixed, default: null },
  filters: { type: Schema.Types.Mixed, default: {} },
  deletedAt: { type: Date, default: null },
}, { timestamps: true });
dashboard.index({ tenantId: 1, deletedAt: 1, ownerId: 1, updatedAt: -1 }, { name: 'dashboard_mine' });
dashboard.index({ tenantId: 1, deletedAt: 1, visibility: 1, teamId: 1, updatedAt: -1 }, { name: 'dashboard_shared' });

// Each user's default dashboard.
const pref = new Schema({ ...tenant, userId: id('User'), defaultDashboardId: { ...id('ReportDashboard', false), default: null } });
pref.index({ tenantId: 1, userId: 1 }, { unique: true, name: 'pref_unique' });

// A dated note pinned to a saved report's chart.
const note = new Schema({
  ...tenant,
  savedReportId: id('SavedReport'),
  date: { type: Date, required: true },
  text: { type: String, required: true, maxlength: 200 },
  createdBy: id('User'),
}, { timestamps: true });
note.index({ tenantId: 1, savedReportId: 1, date: 1 }, { name: 'note_by_report' });

// A target for a single number (no groupBy) over the current month, quarter or year, shown to each viewer with their own figures.
export const GOAL_PERIODS = ['month', 'quarter', 'year'];
const goal = new Schema({
  ...tenant,
  ownerId: id('User'),
  name: { type: String, required: true, maxlength: 80 },
  config: { type: Schema.Types.Mixed, required: true },
  target: { type: Number, required: true, min: Number.MIN_VALUE },
  period: { type: String, enum: GOAL_PERIODS, required: true },
  timeZone: { type: String, default: 'UTC' },
  visibility: { type: String, enum: VISIBILITIES, default: 'private' },
  teamId: { ...id('Team', false), default: null },
  deletedAt: { type: Date, default: null },
}, { timestamps: true });
goal.index({ tenantId: 1, deletedAt: 1, ownerId: 1, updatedAt: -1 }, { name: 'goal_mine' });
goal.index({ tenantId: 1, deletedAt: 1, visibility: 1, teamId: 1, updatedAt: -1 }, { name: 'goal_shared' });

// A saved report or dashboard sent to its recipients on a schedule, each snapshot computed as that recipient.
export const FREQUENCIES = ['daily', 'weekly', 'monthly'];
export const MAX_SCHEDULES = 20;
const schedule = new Schema({
  ...tenant,
  ownerId: id('User'),
  savedReportId: { ...id('SavedReport', false), default: undefined },
  dashboardId: { ...id('ReportDashboard', false), default: undefined },
  frequency: { type: String, enum: FREQUENCIES, required: true },
  weekday: { type: Number, min: 1, max: 7 },
  monthDay: { type: Number, min: 1, max: 28 },
  hour: { type: Number, min: 0, max: 23, default: 8 },
  timeZone: { type: String, default: 'UTC' },
  recipients: { type: [{ type: ObjectId, ref: 'User' }], validate: (v) => v.length >= 1 && v.length <= 50 },
  active: { type: Boolean, default: true },
  pausedReason: { type: String, default: null },
  lastRunAt: { type: Date, default: null },
  nextRunAt: { type: Date, default: null },
  claimedAt: { type: Date, default: null },
  claimToken: { type: String, default: null }, // who holds the claim: only that run may finish it
  runKey: { type: String, default: null }, // the run in flight, kept by whoever takes over a stale claim
  tries: { type: Number, default: 0 }, // failed tries of the run that is due (see MAX_TRIES)
  rev: { type: Number, default: 0 }, // bumped by every edit, so a run that started before an edit doesn't overwrite it
  lastError: { type: String, default: null, maxlength: 200 },
}, { timestamps: true });
// The job's due scan (across workspaces) and each claim by { tenantId, _id }; lists by workspace and owner.
schedule.index({ active: 1, nextRunAt: 1 }, { name: 'schedule_due' });
schedule.index({ tenantId: 1, ownerId: 1, createdAt: -1 }, { name: 'schedule_by_owner' });

// What one recipient was sent: computed as them, kept for 90 days.
export const SNAPSHOT_DAYS = 90;
const snapshot = new Schema({
  ...tenant,
  scheduleId: { ...id('ReportSchedule', false), default: undefined },
  recipientId: id('User'),
  runKey: { type: String, default: undefined },
  title: { type: String, required: true, maxlength: 200 },
  range: { type: Schema.Types.Mixed, default: null },
  data: { type: Schema.Types.Mixed, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });
snapshot.index({ tenantId: 1, recipientId: 1, createdAt: -1 }, { name: 'snapshot_by_recipient' });
snapshot.index({ createdAt: 1 }, { name: 'snapshot_ttl', expireAfterSeconds: SNAPSHOT_DAYS * 24 * 60 * 60 });
// One snapshot per schedule run and recipient, so a retried or doubled run can't send twice.
snapshot.index({ tenantId: 1, scheduleId: 1, recipientId: 1, runKey: 1 }, { name: 'snapshot_run_unique', unique: true, partialFilterExpression: { runKey: { $type: 'string' } } });

// A single number checked on a timer, telling its recipients when a condition holds. Evaluated as its owner.
export const CONDITIONS = ['above', 'below', 'changeBy'];
const alert = new Schema({
  ...tenant,
  ownerId: id('User'),
  name: { type: String, required: true, maxlength: 80 },
  config: { type: Schema.Types.Mixed, required: true },
  condition: { type: String, enum: CONDITIONS, required: true },
  threshold: { type: Number, required: true },
  timeZone: { type: String, default: 'UTC' }, // for presets such as "this month"
  checkEvery: { type: String, enum: ['hour', 'day'], default: 'day' },
  recipients: { type: [{ type: ObjectId, ref: 'User' }], validate: (v) => v.length >= 1 && v.length <= 50 },
  cooldownHours: { type: Number, default: 24, min: 0, max: 720 },
  active: { type: Boolean, default: true },
  lastCheckedAt: { type: Date, default: null },
  lastTriggeredAt: { type: Date, default: null },
  lastValue: { type: Number, default: null },
  nextRunAt: { type: Date, default: null },
  claimedAt: { type: Date, default: null },
  claimToken: { type: String, default: null },
  tries: { type: Number, default: 0 },
  rev: { type: Number, default: 0 },
  lastError: { type: String, default: null, maxlength: 200 },
}, { timestamps: true });
alert.index({ active: 1, nextRunAt: 1 }, { name: 'alert_due' });
alert.index({ tenantId: 1, ownerId: 1, createdAt: -1 }, { name: 'alert_by_owner' });

// A frozen snapshot of a saved report or dashboard that anyone with the link can open, no sign-in. The token is a
// 32-byte random value kept like the documents module's (never selected by default; only the creator ever sees it).
// `checks` is what the creator must still be allowed to run for the link to keep working. Never sent to anyone.
export const SHARE_DAYS = [1, 7, 30];
export const SHARE_KEEP_DAYS = 90; // an expired link stays listed (and its snapshot kept) this long
const shareLink = new Schema({
  ...tenant,
  token: { type: String, required: true, select: false },
  savedReportId: { ...id('SavedReport', false), default: undefined },
  dashboardId: { ...id('ReportDashboard', false), default: undefined },
  createdBy: id('User'),
  expiresAt: { type: Date, required: true },
  revokedAt: { type: Date, default: null },
  views: { type: Number, default: 0 },
  lastViewedAt: { type: Date, default: null },
  auditedAt: { type: Date, default: null }, // the last "viewed" audit entry; one per link per hour
  checks: { type: [{ _id: false, dataset: String, measure: String, savedReportId: ObjectId }], select: false },
  snapshot: {
    title: { type: String, required: true, maxlength: 200 },
    range: { type: Schema.Types.Mixed, default: null },
    data: { type: Schema.Types.Mixed, required: true },
    takenAt: { type: Date, required: true },
  },
}, { timestamps: true });
shareLink.index({ token: 1 }, { name: 'share_token', unique: true });
shareLink.index({ tenantId: 1, createdBy: 1, createdAt: -1 }, { name: 'share_by_creator' });
shareLink.index({ tenantId: 1, createdAt: -1 }, { name: 'share_by_tenant' });
shareLink.index({ expiresAt: 1 }, { name: 'share_ttl', expireAfterSeconds: SHARE_KEEP_DAYS * 24 * 60 * 60 });

export const SavedReport = mongoose.model('SavedReport', savedReport);
export const ReportFavorite = mongoose.model('ReportFavorite', favorite);
export const ReportDashboard = mongoose.model('ReportDashboard', dashboard);
export const ReportPref = mongoose.model('ReportPref', pref);
export const ReportNote = mongoose.model('ReportNote', note);
export const ReportGoal = mongoose.model('ReportGoal', goal);
export const ReportSchedule = mongoose.model('ReportSchedule', schedule);
export const ReportSnapshot = mongoose.model('ReportSnapshot', snapshot);
export const ReportAlert = mongoose.model('ReportAlert', alert);
export const ReportShareLink = mongoose.model('ReportShareLink', shareLink);
export const reportModels = [ReportShareLink, SavedReport, ReportFavorite, ReportDashboard, ReportPref, ReportNote, ReportGoal, ReportSchedule, ReportSnapshot, ReportAlert];
