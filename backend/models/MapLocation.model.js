import mongoose from 'mongoose';

export const MAP_CATEGORIES = [
  'landmark', 'museum', 'park', 'transit', 'venue', 'food', 'education', 'office', 'sports', 'airport', 'service', 'other',
];

const { ObjectId } = mongoose.Schema.Types;

// A place in the workspace's shared map catalog. Saved places and personal notes live in collections.
const mapLocationSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    category: { type: String, enum: MAP_CATEGORIES, default: 'other' },
    // GeoJSON point, [longitude, latitude]; indexed for "near" and "within" queries.
    location: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: {
        type: [Number],
        required: true,
        validate: (c) => c.length === 2 && c[0] >= -180 && c[0] <= 180 && c[1] >= -90 && c[1] <= 90,
      },
    },
    address: { type: String, trim: true, maxlength: 300 },
    description: { type: String, trim: true, maxlength: 4000 },
    imageUrl: { type: String, trim: true, maxlength: 2048 },
    website: { type: String, trim: true, maxlength: 2048 },
    tags: [{ type: String, trim: true, lowercase: true, maxlength: 40 }],
    details: [{ _id: false, label: { type: String, trim: true, maxlength: 60 }, value: { type: String, trim: true, maxlength: 300 } }],
    // demo: sample content (fictional details are labelled as such); import / manual: added by people.
    source: { type: String, enum: ['demo', 'import', 'manual'], default: 'manual' },
    fictional: { type: Boolean, default: false }, // a made-up place, never presented as real
    createdBy: { type: ObjectId, ref: 'User', required: true },
    updatedBy: { type: ObjectId, ref: 'User' },
    deleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

mapLocationSchema.index({ location: '2dsphere' });
mapLocationSchema.index({ tenantId: 1, deleted: 1, category: 1 });

export default mongoose.model('MapLocation', mapLocationSchema);
