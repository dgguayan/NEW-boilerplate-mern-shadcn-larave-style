import mongoose from 'mongoose';
import MapLocation from '../models/MapLocation.model.js';
import MapItem from '../models/MapItem.model.js';
import { removeAlertsFor } from './map-live.service.js';

const RANK = { user: 1, manager: 2, admin: 3, superadmin: 4 };
const rank = (role) => RANK[role] || 0;
const httpError = (status, message) => Object.assign(new Error(message), { status });

export const canManageLocations = (user) => rank(user.role) >= RANK.manager;
const canEditLocation = (user, loc) =>
  rank(user.role) >= RANK.admin || (rank(user.role) >= RANK.manager && String(loc.createdBy) === String(user.userId));

/* ── Workspace locations ──────────────────────────────── */

const toLocation = (doc, user) => ({
  id: String(doc._id),
  name: doc.name,
  category: doc.category,
  lng: doc.location.coordinates[0],
  lat: doc.location.coordinates[1],
  address: doc.address || '',
  description: doc.description || '',
  imageUrl: doc.imageUrl || null,
  website: doc.website || null,
  tags: doc.tags || [],
  details: doc.details || [],
  source: doc.source,
  fictional: Boolean(doc.fictional),
  updatedAt: doc.updatedAt,
  canEdit: canEditLocation(user, doc),
});

/** Every location in the workspace, or those inside a bounding box [west, south, east, north]. */
export async function listLocations({ user, bbox }) {
  const filter = { tenantId: user.tenantId, deleted: false };
  if (bbox) {
    const [w, s, e, n] = bbox;
    filter.location = { $geoWithin: { $box: [[w, s], [e, n]] } };
  }
  const docs = await MapLocation.find(filter).sort({ name: 1 }).limit(5000).lean();
  return docs.map((d) => toLocation(d, user));
}

const locationFields = (data) => {
  const out = { ...data };
  if (data.lng !== undefined || data.lat !== undefined) out.location = { type: 'Point', coordinates: [data.lng, data.lat] };
  delete out.lng;
  delete out.lat;
  return out;
};

export async function createLocation({ user, data }) {
  if (!canManageLocations(user)) throw httpError(403, 'Only managers and administrators can add workspace locations.');
  const doc = await MapLocation.create({ ...locationFields(data), source: data.source || 'manual', tenantId: user.tenantId, createdBy: user.userId });
  return toLocation(doc.toObject(), user);
}

export async function importLocations({ user, items }) {
  if (!canManageLocations(user)) throw httpError(403, 'Only managers and administrators can import workspace locations.');
  const docs = await MapLocation.insertMany(
    items.map((data) => ({ ...locationFields(data), source: 'import', tenantId: user.tenantId, createdBy: user.userId }))
  );
  return docs.map((d) => toLocation(d.toObject(), user));
}

async function findLocation(user, id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Location not found');
  const doc = await MapLocation.findOne({ _id: id, tenantId: user.tenantId, deleted: false });
  if (!doc) throw httpError(404, 'Location not found');
  if (!canEditLocation(user, doc)) throw httpError(403, 'You can only change locations you added.');
  return doc;
}

export async function updateLocation({ user, id, data }) {
  const doc = await findLocation(user, id);
  Object.assign(doc, locationFields(data), { updatedBy: user.userId });
  await doc.save();
  return toLocation(doc.toObject(), user);
}

export async function deleteLocation({ user, id }) {
  const doc = await findLocation(user, id);
  doc.deleted = true;
  doc.updatedBy = user.userId;
  await doc.save();
}

/* ── People's own collections, routes and drawings ────── */

const toItem = (doc, user) => ({
  id: String(doc._id),
  kind: doc.kind,
  name: doc.name,
  description: doc.description || '',
  color: doc.color,
  visibility: doc.visibility,
  demo: Boolean(doc.demo),
  owner: doc.ownerId?.name ? { id: String(doc.ownerId._id), name: doc.ownerId.name } : { id: doc.ownerId ? String(doc.ownerId._id ?? doc.ownerId) : null, name: doc.ownerId ? undefined : 'A former member' },
  isMine: Boolean(doc.ownerId) && String(doc.ownerId._id ?? doc.ownerId) === String(user.userId),
  places: doc.places?.map((p) => ({ id: String(p._id), locationId: p.locationId ? String(p.locationId) : null, name: p.name, lng: p.point.lng, lat: p.point.lat, note: p.note || '', addedAt: p.addedAt })),
  route: doc.route,
  drawing: doc.drawing,
  updatedAt: doc.updatedAt,
});

/** The viewer's own items of a kind, plus those others shared with the workspace. */
export async function listItems({ user, kind }) {
  const docs = await MapItem.find({
    tenantId: user.tenantId,
    kind,
    $or: [{ ownerId: user.userId }, { visibility: 'workspace' }],
  })
    .sort({ updatedAt: -1 })
    .populate('ownerId', 'name')
    .lean();
  return docs.map((d) => toItem(d, user));
}

async function findOwnItem(user, kind, id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Not found');
  const doc = await MapItem.findOne({ _id: id, tenantId: user.tenantId, kind });
  // Someone else's private item is "not found", never "forbidden": its existence stays private.
  if (!doc || (String(doc.ownerId) !== String(user.userId) && doc.visibility !== 'workspace')) throw httpError(404, 'Not found');
  if (String(doc.ownerId) !== String(user.userId)) throw httpError(403, 'Only its owner can change this. You can save a copy instead.');
  return doc;
}

export async function getItem({ user, kind, id }) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Not found');
  const doc = await MapItem.findOne({ _id: id, tenantId: user.tenantId, kind }).populate('ownerId', 'name').lean();
  if (!doc || (String(doc.ownerId?._id) !== String(user.userId) && doc.visibility !== 'workspace')) throw httpError(404, 'Not found');
  return toItem(doc, user);
}

export async function createItem({ user, kind, data }) {
  const count = await MapItem.countDocuments({ tenantId: user.tenantId, ownerId: user.userId, kind });
  if (count >= 500) throw httpError(422, 'You have reached the limit of 500. Delete some first.');
  const doc = await MapItem.create({
    ...(kind === 'collection' && { places: [] }),
    ...data,
    kind,
    tenantId: user.tenantId,
    ownerId: user.userId,
  });
  return toItem(doc.toObject(), user);
}

export async function updateItem({ user, kind, id, data }) {
  const doc = await findOwnItem(user, kind, id);
  for (const [key, value] of Object.entries(data)) doc.set(key, value);
  await doc.save();
  return toItem(doc.toObject(), user);
}

export async function deleteItem({ user, kind, id }) {
  const doc = await findOwnItem(user, kind, id);
  await doc.deleteOne();
  if (kind === 'drawing') await removeAlertsFor(doc._id);
}

/** Copies an item shared with the workspace (or one's own) into the viewer's private items. */
export async function copyItem({ user, kind, id }) {
  const source = await getItem({ user, kind, id });
  const { places, route, drawing, color, description } = source;
  return createItem({
    user,
    kind,
    data: {
      name: `${source.name} (copy)`.slice(0, 120),
      description,
      color,
      ...(places && { places: places.map((p) => ({ locationId: p.locationId, name: p.name, point: { lng: p.lng, lat: p.lat }, note: p.note })) }),
      ...(route && { route }),
      ...(drawing && { drawing }),
    },
  });
}

/** Adds a place to one of the viewer's collections (no duplicates of the same catalog place). */
export async function addPlace({ user, id, place }) {
  const doc = await findOwnItem(user, 'collection', id);
  if (place.locationId && doc.places.some((p) => String(p.locationId) === String(place.locationId))) {
    throw httpError(409, `It's already in “${doc.name}”.`);
  }
  if (doc.places.length >= 1000) throw httpError(422, 'A collection can hold at most 1,000 places.');
  doc.places.push({ locationId: place.locationId || undefined, name: place.name, point: { lng: place.lng, lat: place.lat }, note: place.note });
  await doc.save();
  return toItem(doc.toObject(), user);
}

export async function updatePlace({ user, id, placeId, note }) {
  const doc = await findOwnItem(user, 'collection', id);
  const place = doc.places.id(placeId);
  if (!place) throw httpError(404, 'That place is not in this collection.');
  place.note = note;
  await doc.save();
  return toItem(doc.toObject(), user);
}

export async function removePlace({ user, id, placeId }) {
  const doc = await findOwnItem(user, 'collection', id);
  const place = doc.places.id(placeId);
  if (!place) throw httpError(404, 'That place is not in this collection.');
  place.deleteOne();
  await doc.save();
  return toItem(doc.toObject(), user);
}
