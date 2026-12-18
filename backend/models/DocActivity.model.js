import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const DOC_ACTIONS = [
  'created', // folder created or file uploaded
  'version_added',
  'version_restored',
  'version_deleted',
  'renamed',
  'moved',
  'edited', // description or tags
  'visibility_changed',
  'copied',
  'trashed',
  'restored',
  'viewed',
  'downloaded',
  'shared', // people added, removed or their role changed
  'link_created',
  'link_revoked',
  'linked', // attached to a project or an event
  'unlinked',
];

/** What happened to a document, shown on its Activity tab. Kept for a year. */
const docActivitySchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    docId: { type: ObjectId, ref: 'DocItem', required: true },
    actor: {
      userId: { type: ObjectId, ref: 'User' },
      name: { type: String, maxlength: 120 },
    },
    action: { type: String, enum: DOC_ACTIONS, required: true },
    detail: { type: String, maxlength: 300 },
    versionNo: { type: Number },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

docActivitySchema.index({ tenantId: 1, docId: 1, createdAt: -1 });
docActivitySchema.index({ tenantId: 1, 'actor.userId': 1, createdAt: -1 });
// Reports count activity by date across a workspace.
docActivitySchema.index({ tenantId: 1, createdAt: -1 }, { name: 'reports_tenant_created' });
docActivitySchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 24 * 3600 });

export default mongoose.model('DocActivity', docActivitySchema);
