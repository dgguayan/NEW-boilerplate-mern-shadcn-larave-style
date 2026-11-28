import mongoose from 'mongoose';

/*
 * A person sharing their live location with the workspace. One per person, opt-in, and
 * temporary: it ends when they stop, and the record removes itself when it expires.
 */

const { ObjectId } = mongoose.Schema.Types;
export const SHARE_MINUTES = [15, 60, 240, 480];

const mapPresenceSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    userId: { type: ObjectId, ref: 'User', required: true },
    point: {
      _id: false,
      lng: { type: Number, min: -180, max: 180, required: true },
      lat: { type: Number, min: -90, max: 90, required: true },
    },
    accuracy: { type: Number, min: 0 }, // metres, as the device reported it
    seenAt: { type: Date, required: true }, // last position received
    expiresAt: { type: Date, required: true },
    // Watched areas (drawing ids) the person was inside at the last usable position.
    // null until the first usable position: entering is only reported after a known "outside".
    inside: { type: [ObjectId], default: null },
  },
  { timestamps: { createdAt: 'startedAt', updatedAt: false } }
);

mapPresenceSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
mapPresenceSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('MapPresence', mapPresenceSchema);
