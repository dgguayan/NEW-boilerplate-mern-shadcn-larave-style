import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/** Someone a person has blocked: no direct messages either way, no presence or typing shown. */
const blockSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    blockerId: { type: ObjectId, ref: 'User', required: true },
    blockedId: { type: ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

blockSchema.index({ tenantId: 1, blockerId: 1, blockedId: 1 }, { unique: true });
blockSchema.index({ tenantId: 1, blockedId: 1 });

export default mongoose.model('UserBlock', blockSchema);
