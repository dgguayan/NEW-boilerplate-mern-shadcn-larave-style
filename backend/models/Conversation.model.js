import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * A chat: either two people (direct) or a named group. Messages are numbered per conversation
 * (`seq`), which is what read receipts, unread counts and catching up after a reconnect use.
 * Who is in it, and each person's own settings, live in ConversationMember.
 */
const conversationSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    type: { type: String, enum: ['direct', 'group'], required: true },
    // Direct chats only: the two user ids, sorted and joined, so a pair has exactly one chat.
    directKey: { type: String },
    name: { type: String, trim: true, maxlength: 80 },
    photoFileId: { type: ObjectId },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    seq: { type: Number, default: 0 },
    lastMessage: {
      messageId: ObjectId,
      seq: Number,
      senderId: ObjectId,
      senderName: String,
      kind: String,
      preview: String,
      unsent: Boolean,
    },
    lastMessageAt: { type: Date },
  },
  { timestamps: true }
);

conversationSchema.index({ tenantId: 1, directKey: 1 }, { unique: true, partialFilterExpression: { directKey: { $type: 'string' } } });

export default mongoose.model('Conversation', conversationSchema);
