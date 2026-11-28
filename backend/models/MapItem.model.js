import mongoose from 'mongoose';

/*
 * A person's own map work: collections of saved places, planned routes and drawn shapes.
 * Private to the owner unless they share it with the workspace (read-only for others).
 */

const { ObjectId } = mongoose.Schema.Types;
export const MAP_ITEM_KINDS = ['collection', 'route', 'drawing'];
export const ROUTE_MODES = ['car', 'bike', 'foot'];
export const DRAWING_SHAPES = ['point', 'line', 'polygon', 'rectangle', 'circle'];

const point = {
  _id: false,
  lng: { type: Number, min: -180, max: 180, required: true },
  lat: { type: Number, min: -90, max: 90, required: true },
};

const savedPlaceSchema = new mongoose.Schema(
  {
    locationId: { type: ObjectId, ref: 'MapLocation' }, // a catalog place, or none for a dropped pin
    name: { type: String, required: true, trim: true, maxlength: 160 },
    point: { type: point, required: true },
    note: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: { createdAt: 'addedAt', updatedAt: false } }
);

const stopSchema = new mongoose.Schema(
  { name: { type: String, trim: true, maxlength: 160 }, point: { type: point, required: true }, locationId: { type: ObjectId, ref: 'MapLocation' } },
  { _id: false }
);

const mapItemSchema = new mongoose.Schema(
  {
    tenantId: { type: ObjectId, ref: 'Tenant', required: true },
    ownerId: { type: ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: MAP_ITEM_KINDS, required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 2000 },
    color: { type: String, match: /^#[0-9a-fA-F]{6}$/, default: '#2563eb' },
    visibility: { type: String, enum: ['private', 'workspace'], default: 'private' },
    demo: { type: Boolean, default: false },

    // collection
    places: { type: [savedPlaceSchema], default: undefined },

    // route
    route: {
      type: new mongoose.Schema(
        {
          mode: { type: String, enum: ROUTE_MODES, default: 'car' },
          roundTrip: { type: Boolean, default: false },
          stops: { type: [stopSchema], validate: (s) => s.length >= 2 && s.length <= 25 },
          // Last computed totals, for lists; the line itself is fetched from the router when opened.
          distance: { type: Number },
          duration: { type: Number },
        },
        { _id: false }
      ),
      default: undefined,
    },

    // drawing: GeoJSON geometry in [lng, lat]; circles keep their centre and radius too
    drawing: {
      type: new mongoose.Schema(
        {
          shape: { type: String, enum: DRAWING_SHAPES, required: true },
          geometry: { type: mongoose.Schema.Types.Mixed, required: true },
          radius: { type: Number, min: 0 },
          fillOpacity: { type: Number, min: 0, max: 1, default: 0.2 },
          hidden: { type: Boolean, default: false },
        },
        { _id: false }
      ),
      default: undefined,
    },
  },
  { timestamps: true }
);

mapItemSchema.index({ tenantId: 1, kind: 1, ownerId: 1 });
mapItemSchema.index({ tenantId: 1, kind: 1, visibility: 1 });

export default mongoose.model('MapItem', mapItemSchema);
