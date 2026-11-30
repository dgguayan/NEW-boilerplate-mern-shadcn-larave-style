import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * One person in one conversation, with their own view of it.
 * They see messages numbered above max(joinedSeq, clearedSeq) and, once they have left or been
 * removed, up to leftSeq (read-only history).
 */
const memberSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    conversationId: { type: ObjectId, ref: 'Conversation', required: true },
    userId: { type: ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['admin', 'member'], default: 'member' },
    joinedAt: { type: Date, default: Date.now },
    joinedSeq: { type: Number, default: 0 },
    leftSeq: { type: Number, default: null },
    leftAt: { type: Date },
    clearedSeq: { type: Number, default: 0 },
    lastDeliveredSeq: { type: Number, default: 0 },
    lastReadSeq: { type: Number, default: 0 },
    pinnedAt: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
    mutedUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

memberSchema.index({ conversationId: 1, userId: 1 }, { unique: true });
memberSchema.index({ tenantId: 1, userId: 1 });

export default mongoose.model('ConversationMember', memberSchema);
