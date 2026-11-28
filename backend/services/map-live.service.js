/*
 * Live location sharing and boundary alerts.
 *
 * Sharing is opt-in per person and temporary: a share has an end time the person chose, and it
 * stops showing to others when updates stop (the page closed) for SHARE_STALE_MS. Alerts are
 * checked here, on the server, each time a sharing person's position arrives, and land in the
 * alert owner's in-app notifications. Only people who chose to share can trigger an alert, and
 * they can see which alerts watch them.
 */
import mongoose from 'mongoose';
import MapPresence from '../models/MapPresence.model.js';
import MapAlert from '../models/MapAlert.model.js';
import MapItem from '../models/MapItem.model.js';
import User from '../models/User.model.js';
import Notification from '../models/Notification.model.js';
import { notify, quietly } from './notification.service.js';

const httpError = (status, message) => Object.assign(new Error(message), { status });
const same = (a, b) => String(a) === String(b);

export const SHARE_STALE_MS = 10 * 60 * 1000; // no update for 10 min → no longer shown
export const LAST_SEEN_MS = 2 * 60 * 1000; // older than this is shown as "last seen"
export const MAX_ALERT_ACCURACY = 250; // metres: rougher fixes never trigger alerts
const ALERT_COOLDOWN_MS = 5 * 60 * 1000; // the same alert, person and change notifies at most once in this time
const MAX_ALERTS = 50;
const MAX_SHARE_MS = 8 * 60 * 60 * 1000; // no share runs longer than 8 hours from now

/* ── Geometry ─────────────────────────────────────────── */

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Point inside a GeoJSON Polygon (holes respected). Other geometry types are never "inside". */
export function pointInPolygon(point, geometry) {
  if (geometry?.type !== 'Polygon') return false;
  const [outer, ...holes] = geometry.coordinates;
  const p = [point.lng, point.lat];
  return inRing(p, outer) && !holes.some((h) => inRing(p, h));
}

/* ── Reading ──────────────────────────────────────────── */

const isLive = (doc, now = Date.now()) => doc && doc.expiresAt > now && now - doc.seenAt < SHARE_STALE_MS;

const toShare = (doc, now = Date.now()) => ({
  userId: String(doc.userId?._id ?? doc.userId),
  name: doc.userId?.name,
  lng: doc.point.lng,
  lat: doc.point.lat,
  accuracy: doc.accuracy ?? null,
  seenAt: doc.seenAt,
  startedAt: doc.startedAt,
  expiresAt: doc.expiresAt,
  lastSeen: now - doc.seenAt > LAST_SEEN_MS,
});

const visibleDrawing = (drawing, userId) => drawing && (same(drawing.ownerId, userId) || drawing.visibility === 'workspace');

/** Everything the Live panel shows: my share, others sharing, my alerts, and alerts watching me. */
export async function getLive({ user }) {
  const now = Date.now();
  const tenantId = user.tenantId;
  const [shares, alerts, watching, members] = await Promise.all([
    MapPresence.find({ tenantId, expiresAt: { $gt: new Date(now) }, seenAt: { $gt: new Date(now - SHARE_STALE_MS) } })
      .populate('userId', 'name isActive')
      .lean(),
    MapAlert.find({ tenantId, ownerId: user.userId }).sort({ createdAt: -1 }).populate('drawingId', 'name ownerId visibility drawing.shape kind').populate('subjectId', 'name').lean(),
    MapAlert.find({ tenantId, active: true, $or: [{ subjectId: user.userId }, { subjectId: null, ownerId: { $ne: user.userId } }] })
      .populate('ownerId', 'name')
      .populate('drawingId', 'name ownerId visibility')
      .lean(),
    User.find({ tenantId, isActive: { $ne: false } }).select('name').sort({ name: 1 }).limit(500).lean(),
  ]);
  const live = shares.filter((s) => s.userId && s.userId.isActive !== false);
  const mine = live.find((s) => same(s.userId._id, user.userId));
  return {
    me: mine ? toShare(mine, now) : null,
    people: live.filter((s) => s !== mine).map((s) => toShare(s, now)),
    alerts: alerts.map((a) => ({
      id: String(a._id),
      drawingId: String(a.drawingId?._id ?? a.drawingId),
      areaName: a.drawingId?.name ?? null,
      // The area was deleted or is no longer shared with the alert's owner.
      areaAvailable: visibleDrawing(a.drawingId, user.userId),
      subjectId: a.subjectId ? String(a.subjectId._id) : null,
      subjectName: a.subjectId ? (same(a.subjectId._id, user.userId) ? 'You' : a.subjectId.name) : null,
      trigger: a.trigger,
      active: a.active,
      lastFiredAt: a.lastFiredAt,
    })),
    watchingMe: watching
      .filter((a) => visibleDrawing(a.drawingId, a.ownerId?._id))
      .map((a) => ({ owner: same(a.ownerId?._id, user.userId) ? 'You' : a.ownerId?.name || 'Someone', area: a.drawingId.name, trigger: a.trigger, anyone: !a.subjectId })),
    members: members.map((m) => ({ id: String(m._id), name: same(m._id, user.userId) ? `${m.name} (you)` : m.name })),
    staleAfterMinutes: SHARE_STALE_MS / 60000,
  };
}

/* ── Sharing ──────────────────────────────────────────── */

/**
 * Starts (minutes given) or updates (minutes omitted) the person's share, then checks alerts.
 * Returns the share and whether it just started.
 */
export async function share({ user, data }, retry = true) {
  const now = new Date();
  let doc = await MapPresence.findOne({ tenantId: user.tenantId, userId: user.userId });
  const running = isLive(doc, now.getTime());
  if (!running && data.extend) throw httpError(409, 'Sharing has already stopped. Start it again to share.');
  if (!running && !data.minutes) throw httpError(422, 'Choose how long to share your location.');
  if (!running) {
    // A new share (or one that lapsed): start afresh, without a known "outside".
    if (doc) await doc.deleteOne();
    doc = new MapPresence({ tenantId: user.tenantId, userId: user.userId, inside: null });
  }
  doc.point = { lng: data.lng, lat: data.lat };
  doc.accuracy = data.accuracy ?? null;
  doc.seenAt = now;
  if (data.minutes) {
    // Extending adds to the time left; starting counts from now.
    const from = running && data.extend ? Math.max(doc.expiresAt.getTime(), now.getTime()) : now.getTime();
    doc.expiresAt = new Date(Math.min(from + data.minutes * 60000, now.getTime() + MAX_SHARE_MS));
  }
  // An alert problem must never lose the position update.
  await quietly('map_boundary', () => checkAlerts(user, doc));
  try {
    await doc.save();
  } catch (err) {
    // Two tabs starting at the same moment: the other one created it; update that one.
    if (err?.code === 11000 && retry) return share({ user, data: { ...data, extend: false } }, false);
    throw err;
  }
  return { share: toShare({ ...doc.toObject(), userId: user.userId }, now.getTime()), started: !running };
}

/** Ends any share of this person (used on sign-out too). */
export const stopSharingFor = (userId) => MapPresence.deleteMany({ userId });

export async function stopSharing({ user }) {
  const res = await MapPresence.deleteOne({ tenantId: user.tenantId, userId: user.userId });
  return res.deletedCount > 0;
}

/* ── Alerts ───────────────────────────────────────────── */

/** Compares the new position with the last one for every alert that watches this person. */
async function checkAlerts(user, presence) {
  if (presence.accuracy != null && presence.accuracy > MAX_ALERT_ACCURACY) return; // too rough to tell
  const alerts = await MapAlert.find({
    tenantId: user.tenantId,
    active: true,
    $or: [{ subjectId: user.userId }, { subjectId: null, ownerId: { $ne: user.userId } }],
  }).lean();
  if (!alerts.length) {
    presence.inside = [];
    return;
  }
  const drawings = await MapItem.find({ _id: { $in: [...new Set(alerts.map((a) => String(a.drawingId)))] }, tenantId: user.tenantId, kind: 'drawing' })
    .select('name ownerId visibility drawing.geometry')
    .lean();
  const byId = new Map(drawings.map((d) => [String(d._id), d]));
  const nowInside = new Set(drawings.filter((d) => pointInPolygon(presence.point, d.drawing?.geometry)).map((d) => String(d._id)));
  const before = presence.inside ? new Set(presence.inside.map(String)) : null;
  presence.inside = [...nowInside].map((id) => new mongoose.Types.ObjectId(id));
  if (!before) return; // first usable position of this share: it only sets the baseline

  const now = Date.now();
  // Changes already reported in the last few minutes (someone walking along the edge of an area).
  // (By the owners' recent notifications, which the tenant + user + date index serves.)
  const recent = await Notification.find({
    tenantId: user.tenantId,
    userId: { $in: [...new Set(alerts.map((a) => String(a.ownerId)))] },
    type: 'map_boundary',
    createdAt: { $gt: new Date(now - ALERT_COOLDOWN_MS) },
  })
    .select('dedupeKey')
    .lean();
  const reported = new Set(recent.filter((n) => n.dedupeKey?.startsWith('map:')).map((n) => n.dedupeKey.split(':').slice(1, 4).join(':')));
  const subject = await User.findById(user.userId).select('name').lean();
  const items = [];
  const fired = [];
  for (const alert of alerts) {
    const id = String(alert.drawingId);
    const drawing = byId.get(id);
    if (!visibleDrawing(drawing, alert.ownerId)) continue;
    const change = !before.has(id) && nowInside.has(id) ? 'enter' : before.has(id) && !nowInside.has(id) ? 'leave' : null;
    if (!change || (alert.trigger !== 'both' && alert.trigger !== change)) continue;
    if (reported.has(`${alert._id}:${user.userId}:${change}`)) continue;
    const self = same(alert.ownerId, user.userId);
    const who = self ? 'You' : subject?.name || 'Someone';
    items.push({
      userId: alert.ownerId,
      type: 'map_boundary',
      title: `${who} ${change === 'enter' ? 'entered' : 'left'} “${drawing.name}”`,
      body: `From ${self ? 'your' : 'their'} shared live location.`,
      // No coordinates: notifications are kept for weeks, a shared location only while it's shared.
      link: '/map?panel=live',
      // Unique per change and time, so two requests at the same moment can't both send it.
      dedupeKey: `map:${alert._id}:${user.userId}:${change}:${Math.floor(now / 10000)}`,
    });
    fired.push(alert._id);
  }
  if (!items.length) return;
  await notify(user.tenantId, items);
  await MapAlert.updateMany({ _id: { $in: fired } }, { $set: { lastFiredAt: new Date(now) } });
}

async function findAlert(user, id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Alert not found');
  const doc = await MapAlert.findOne({ _id: id, tenantId: user.tenantId, ownerId: user.userId });
  if (!doc) throw httpError(404, 'Alert not found');
  return doc;
}

export async function createAlert({ user, data }) {
  const drawing = mongoose.isValidObjectId(data.drawingId) ? await MapItem.findOne({ _id: data.drawingId, tenantId: user.tenantId, kind: 'drawing' }).lean() : null;
  if (!visibleDrawing(drawing, user.userId)) throw httpError(404, 'That area was not found.');
  if (drawing.drawing?.geometry?.type !== 'Polygon') throw httpError(422, 'Choose an area: a polygon, rectangle or circle.');
  if (data.subjectId) {
    const member = await User.exists({ _id: data.subjectId, tenantId: user.tenantId, isActive: { $ne: false } });
    if (!member) throw httpError(422, 'Choose someone in this workspace.');
  }
  const subjectId = data.subjectId || null;
  if (await MapAlert.exists({ tenantId: user.tenantId, ownerId: user.userId, drawingId: drawing._id, subjectId })) {
    throw httpError(409, 'You already have this alert. Change it instead.');
  }
  if ((await MapAlert.countDocuments({ tenantId: user.tenantId, ownerId: user.userId })) >= MAX_ALERTS) {
    throw httpError(422, `You can have at most ${MAX_ALERTS} alerts. Delete some first.`);
  }
  const doc = await MapAlert.create({ tenantId: user.tenantId, ownerId: user.userId, drawingId: drawing._id, subjectId, trigger: data.trigger || 'both' });
  return { id: String(doc._id), areaName: drawing.name };
}

export async function updateAlert({ user, id, data }) {
  const doc = await findAlert(user, id);
  if (data.trigger) doc.trigger = data.trigger;
  if (typeof data.active === 'boolean') doc.active = data.active;
  await doc.save();
  return { id: String(doc._id) };
}

export async function deleteAlert({ user, id }) {
  const doc = await findAlert(user, id);
  await doc.deleteOne();
}

/** A drawing was deleted: its alerts go with it. */
export const removeAlertsFor = (drawingId) => MapAlert.deleteMany({ drawingId });
