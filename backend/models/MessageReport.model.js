import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const REPORT_REASONS = ['harassment', 'spam', 'inappropriate', 'other'];

const snapshotSchema = new mongoose.Schema(
  {
    messageId: ObjectId,
    senderId: ObjectId,
    senderName: String,
    text: String,
    attachments: [{ _id: false, name: String, kind: String }],
    createdAt: Date,
  },
  { _id: false }
);

/**
 * A message someone reported. Administrators review reports without access to the conversation:
 * the report keeps a copy of the message and the few messages before it, as they were when reported.
 */
const reportSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    reporterId: { type: ObjectId, ref: 'User', required: true },
    conversationId: { type: ObjectId, ref: 'Conversation', required: true },
    messageId: { type: ObjectId, ref: 'Message', required: true },
    reportedUserId: { type: ObjectId, ref: 'User', required: true },
    reason: { type: String, enum: REPORT_REASONS, required: true },
    note: { type: String, maxlength: 1000 },
    message: snapshotSchema,
    context: [snapshotSchema],
    status: { type: String, enum: ['open', 'dismissed', 'removed'], default: 'open' },
    resolvedBy: { type: ObjectId, ref: 'User' },
    resolvedAt: { type: Date },
  },
  { timestamps: true }
);

reportSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
// Reports count message reports by date.
reportSchema.index({ tenantId: 1, createdAt: -1 }, { name: 'reports_tenant_created' });
reportSchema.index({ messageId: 1, reporterId: 1 }, { unique: true });

export default mongoose.model('MessageReport', reportSchema);
