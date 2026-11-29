import mongoose from 'mongoose';

/*
 * A boundary alert: tell the owner (in-app) when someone sharing their live location enters
 * or leaves one of the drawn areas. Only people who chose to share can ever trigger one.
 */

const { ObjectId } = mongoose.Schema.Types;
export const ALERT_TRIGGERS = ['enter', 'leave', 'both'];

const mapAlertSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    ownerId: { type: ObjectId, ref: 'User', required: true },
    drawingId: { type: ObjectId, ref: 'MapItem', required: true }, // an area (polygon) drawing
    subjectId: { type: ObjectId, ref: 'User', default: null }, // null: anyone sharing (except the owner)
    trigger: { type: String, enum: ALERT_TRIGGERS, default: 'both' },
    active: { type: Boolean, default: true },
    lastFiredAt: { type: Date, default: null },
  },
  { timestamps: true }
);

mapAlertSchema.index({ tenantId: 1, active: 1 });
mapAlertSchema.index({ tenantId: 1, ownerId: 1 });
mapAlertSchema.index({ drawingId: 1 });

export default mongoose.model('MapAlert', mapAlertSchema);
