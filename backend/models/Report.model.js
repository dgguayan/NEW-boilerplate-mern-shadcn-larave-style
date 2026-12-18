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

export const SavedReport = mongoose.model('SavedReport', savedReport);
export const ReportFavorite = mongoose.model('ReportFavorite', favorite);
export const ReportDashboard = mongoose.model('ReportDashboard', dashboard);
export const ReportPref = mongoose.model('ReportPref', pref);
export const ReportNote = mongoose.model('ReportNote', note);
export const reportModels = [SavedReport, ReportFavorite, ReportDashboard, ReportPref, ReportNote];
