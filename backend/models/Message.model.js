import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

const attachmentSchema = new mongoose.Schema(
  {
    fileId: { type: ObjectId, required: true }, // GridFS bucket "messages"
    kind: { type: String, enum: ['image', 'video', 'audio', 'voice', 'file'], required: true },
    name: { type: String, maxlength: 255 },
    size: Number,
    mimeType: String,
    width: Number,
    height: Number,
    durationMs: Number,
  },
  { _id: false }
);

/**
 * A message in a conversation. `clientId` is chosen by the sender's app, so sending the same
 * message twice (a retry after a dropped connection) stores it once.
 * Unsent messages keep their place but lose their text, attachments and reactions.
 */
const messageSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    conversationId: { type: ObjectId, ref: 'Conversation', required: true },
    seq: { type: Number, required: true },
    senderId: { type: ObjectId, ref: 'User', required: true },
    clientId: { type: String },
    kind: { type: String, enum: ['text', 'system'], default: 'text' },
    text: { type: String, default: '', maxlength: 4000 },
    // System messages (group changes): what happened and to whom, with names as they were then.
    system: {
      action: String,
      actorName: String,
      targets: [{ _id: false, id: ObjectId, name: String }],
      name: String,
    },
    attachments: { type: [attachmentSchema], default: [] },
    replyToId: { type: ObjectId, ref: 'Message' },
    forwarded: { type: Boolean, default: false },
    reactions: { type: [{ _id: false, emoji: String, userId: ObjectId }], default: [] },
    editedAt: { type: Date },
    unsentAt: { type: Date },
    moderated: { type: Boolean }, // removed by an administrator after a report
    hiddenFor: { type: [ObjectId], default: [] }, // "delete for me"
  },
  { timestamps: true }
);

messageSchema.index({ conversationId: 1, seq: 1 }, { unique: true });
messageSchema.index({ conversationId: 1, senderId: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } });
// Reports count messages by date across a workspace.
messageSchema.index({ tenantId: 1, createdAt: -1 }, { name: 'reports_tenant_created' });
messageSchema.index({ 'attachments.fileId': 1 }, { partialFilterExpression: { 'attachments.0': { $exists: true } } });

export default mongoose.model('Message', messageSchema);
