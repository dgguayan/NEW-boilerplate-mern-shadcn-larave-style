import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * A file uploaded for a message that hasn't been sent yet. Sending moves its details into the
 * message and removes this record; uploads never sent are deleted (with their bytes) after a day.
 */
const uploadSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    uploaderId: { type: ObjectId, ref: 'User', required: true },
    conversationId: { type: ObjectId, ref: 'Conversation', required: true },
    fileId: { type: ObjectId, required: true },
    kind: { type: String, enum: ['image', 'video', 'audio', 'voice', 'file'], required: true },
    name: String,
    size: Number,
    mimeType: String,
    width: Number,
    height: Number,
    durationMs: Number,
    claim: { type: String }, // set while a send is attaching it
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

uploadSchema.index({ createdAt: 1 });

export default mongoose.model('MessageUpload', uploadSchema);
