import mongoose from 'mongoose';

const { Schema } = mongoose;
const { ObjectId } = Schema.Types;
const id = (ref, required = true) => ({ type: ObjectId, ref, required });
const tenant = { tenantId: id('Tenant') };
const scoped = { ...tenant, teamId: id('Team') };
const versioned = { revision: { type: Number, default: 0 } };
const permissions = {
  allow: { type: [String], default: [] },
  deny: { type: [String], default: [] },
};

const team = new Schema({
  ...tenant,
  ...versioned,
  name: { type: String, required: true },
  nameKey: { type: String, required: true },
  description: String,
  color: String,
  imageUrl: String,
  category: String,
  kind: { type: String, enum: ['department', 'team'], default: 'team' },
  parentId: { ...id('Team', false), default: null },
  ownerId: id('User'),
  visibility: { type: String, enum: ['public', 'restricted', 'private'], required: true },
  status: { type: String, enum: ['active', 'inactive', 'archived'], default: 'active' },
  previousStatus: String,
  deletedAt: { type: Date, default: null },
  roles: [{
    _id: false,
    key: String,
    name: String,
    permissions: [String],
  }],
  ...permissions,
  mutationSerial: { type: Number, default: 0 },
}, { timestamps: true });
team.index({ tenantId: 1, nameKey: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });
team.index({ tenantId: 1, deletedAt: 1, visibility: 1, status: 1 });
team.index({ tenantId: 1, parentId: 1, deletedAt: 1 });
team.index({ tenantId: 1, ownerId: 1, deletedAt: 1 });

const member = new Schema({
  ...scoped,
  ...versioned,
  userId: id('User'),
  role: { type: String, required: true },
  kind: { type: String, enum: ['regular', 'temporary', 'guest', 'external'], default: 'regular' },
  responsibilities: String,
  availability: { type: String, enum: ['available', 'limited', 'unavailable'], default: 'available' },
  expiresAt: { type: Date, default: null },
  leftAt: { type: Date, default: null },
  joinedAt: { type: Date, required: true },
  ...permissions,
}, { timestamps: true });
member.index({ tenantId: 1, teamId: 1, userId: 1 }, { unique: true });
member.index({ tenantId: 1, userId: 1, leftAt: 1, expiresAt: 1 });
member.index({ tenantId: 1, teamId: 1, leftAt: 1, joinedAt: 1 });

const admission = new Schema({
  ...scoped,
  userId: id('User'),
  kind: { type: String, enum: ['invitation', 'request'], required: true },
  status: { type: String, enum: ['pending', 'accepted', 'declined', 'revoked', 'expired'], default: 'pending' },
  proposedMember: new Schema({
    role: String, kind: String, responsibilities: String, expiresAt: Date,
  }, { _id: false }),
  note: String,
  authorId: id('User'),
  resolvedBy: id('User', false),
  expiresAt: { type: Date, required: true },
}, { timestamps: true });
admission.index({ tenantId: 1, teamId: 1, userId: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
admission.index({ tenantId: 1, userId: 1, status: 1, expiresAt: 1 });
admission.index({ tenantId: 1, teamId: 1, createdAt: -1 });

const preference = new Schema({
  ...scoped,
  userId: id('User'),
  favorite: { type: Boolean, default: false },
  pinned: { type: Boolean, default: false },
  announcements: { type: Boolean, default: true },
  mentions: { type: Boolean, default: true },
  assignments: { type: Boolean, default: true },
  reminders: { type: Boolean, default: true },
  meetings: { type: Boolean, default: true },
});
preference.index({ tenantId: 1, userId: 1, teamId: 1 }, { unique: true });

const notice = new Schema({
  ...scoped,
  actorId: id('User'),
  recipients: [ObjectId],
  audience: { type: String, enum: ['members', 'approvers'] },
  exclude: [ObjectId],
  type: { type: String, required: true },
  title: { type: String, required: true },
  key: { type: String, required: true },
  preference: String,
  permission: String,
  link: String,
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  deliveredAt: { type: Date, default: null },
  lease: String,
}, { timestamps: true });
notice.index({ deliveredAt: 1, nextAttemptAt: 1, _id: 1 });
notice.index({ deliveredAt: 1 }, { expireAfterSeconds: 7 * 86_400 });

const activity = new Schema({
  ...scoped,
  actorId: id('User'),
  actorName: String,
  action: { type: String, required: true },
  targetId: ObjectId,
  changes: Schema.Types.Mixed,
  administrative: { type: Boolean, default: false },
}, { timestamps: { createdAt: true, updatedAt: false } });
activity.index({ tenantId: 1, teamId: 1, createdAt: -1, _id: -1 });
activity.index({ tenantId: 1, teamId: 1, action: 1, createdAt: 1 });
activity.index({ tenantId: 1, teamId: 1, targetId: 1, createdAt: -1 });

const task = new Schema({
  ...scoped,
  ...versioned,
  title: { type: String, required: true },
  description: String,
  status: { type: String, enum: ['todo', 'in_progress', 'blocked', 'completed'], default: 'todo' },
  priority: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' },
  assigneeId: { ...id('User', false), default: null },
  projectId: { ...id('Project', false), default: null },
  dueAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  completedBy: { ...id('User', false), default: null },
  createdBy: id('User'),
  deletedAt: { type: Date, default: null },
}, { timestamps: true });
task.index({ tenantId: 1, teamId: 1, status: 1, dueAt: 1 });
task.index({ tenantId: 1, teamId: 1, assigneeId: 1, status: 1 });
task.index({ tenantId: 1, teamId: 1, updatedAt: -1, _id: -1 });
task.index({ tenantId: 1, teamId: 1, completedAt: 1 });
// Reports: date-range matches over the viewer's teams.
task.index({ tenantId: 1, teamId: 1, createdAt: 1 });
task.index({ tenantId: 1, teamId: 1, dueAt: 1 });
task.index({ status: 1, dueAt: 1, _id: 1 });

const post = new Schema({
  ...scoped,
  ...versioned,
  kind: { type: String, enum: ['announcement', 'discussion', 'note', 'comment'], required: true },
  parentId: { ...id('TeamPost', false), default: null },
  title: String,
  body: { type: String, required: true },
  pinned: { type: Boolean, default: false },
  createdBy: id('User'),
  authorName: String,
  mentions: [ObjectId],
  deletedAt: { type: Date, default: null },
}, { timestamps: true });
post.index({ tenantId: 1, teamId: 1, parentId: 1, deletedAt: 1, pinned: -1, createdAt: -1 });

const link = new Schema({
  ...scoped,
  ...versioned,
  kind: { type: String, enum: ['project', 'event', 'document', 'conversation', 'resource'], required: true },
  targetId: ObjectId,
  title: String,
  url: String,
  pinned: { type: Boolean, default: false },
  createdBy: id('User'),
  leadId: { ...id('User', false), default: null },
  grantsDocumentView: { type: Boolean, default: false },
  documentGrantOwner: id('User', false),
}, { timestamps: true });
link.index({ tenantId: 1, teamId: 1, kind: 1, targetId: 1 }, { unique: true, partialFilterExpression: { targetId: { $type: 'objectId' } } });
link.index({ tenantId: 1, teamId: 1, kind: 1, pinned: -1, createdAt: -1 });
link.index({ tenantId: 1, kind: 1, targetId: 1 });
link.index({ tenantId: 1, teamId: 1, leadId: 1 });
link.index({ tenantId: 1, teamId: 1, targetId: 1 }, { partialFilterExpression: { grantsDocumentView: true } });

const goal = new Schema({
  ...scoped,
  ...versioned,
  kind: { type: String, enum: ['goal', 'milestone', 'kpi'], required: true },
  title: { type: String, required: true },
  description: String,
  target: { type: Number, required: true },
  current: { type: Number, default: 0 },
  unit: String,
  dueAt: Date,
  ownerId: id('User', false),
}, { timestamps: true });
goal.index({ tenantId: 1, teamId: 1, dueAt: 1, _id: 1 });

export const Team = mongoose.model('Team', team);
export const TeamMember = mongoose.model('TeamMember', member);
export const TeamAdmission = mongoose.model('TeamAdmission', admission);
export const TeamPreference = mongoose.model('TeamPreference', preference);
export const TeamNotice = mongoose.model('TeamNotice', notice);
export const TeamActivity = mongoose.model('TeamActivity', activity);
export const TeamTask = mongoose.model('TeamTask', task);
export const TeamPost = mongoose.model('TeamPost', post);
export const TeamLink = mongoose.model('TeamLink', link);
export const TeamGoal = mongoose.model('TeamGoal', goal);
export const teamModels = [Team, TeamMember, TeamAdmission, TeamPreference, TeamNotice, TeamActivity, TeamTask, TeamPost, TeamLink, TeamGoal];
