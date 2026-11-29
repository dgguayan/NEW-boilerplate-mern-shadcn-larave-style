import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const LINK_DAYS = [1, 7, 30, 90];

/**
 * A link that lets anyone who has it view and download one file, without signing in.
 * It stops working when it expires, is turned off, or the file goes to the trash.
 * The token is a 32-byte random value; only people who can manage the file ever see it again.
 */
const docShareLinkSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    docId: { type: ObjectId, ref: 'DocItem', required: true },
    token: { type: String, required: true, unique: true, select: false },
    passwordHash: { type: String, select: false },
    createdBy: { type: ObjectId, ref: 'User' },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date },
    views: { type: Number, default: 0 },
    lastViewedAt: { type: Date },
  },
  { timestamps: true }
);

docShareLinkSchema.index({ tenantId: 1, docId: 1 });
// Expired links are removed a week after they stop working.
docShareLinkSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });

export default mongoose.model('DocShareLink', docShareLinkSchema);
