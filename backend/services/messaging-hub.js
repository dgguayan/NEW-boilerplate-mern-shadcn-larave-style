/*
 * Where messaging pushes changes to connected browsers. The Socket.IO server registers itself
 * here (messaging-realtime.js); services call emitToUsers without knowing about sockets, and
 * nothing is sent when no server is attached (tests, scripts).
 *
 * Presence is kept in this process's memory: one backend instance. Running several instances
 * would need the Socket.IO Redis adapter and a shared presence store.
 */

let io = null;
const connections = new Map(); // `${tenantId}:${userId}` → open sockets

export const userRoom = (userId) => `user:${userId}`;
export const tenantRoom = (tenantId) => `tenant:${tenantId}`;

export function setIo(server) {
  io = server;
}

/** Sends an event to every open tab of each person. */
export function emitToUsers(userIds, event, payload) {
  if (!io) return;
  const rooms = [...new Set(userIds.map(String))].map(userRoom);
  if (rooms.length) io.to(rooms).emit(event, payload);
}

/** Sends to everyone in a workspace except the listed people. */
export function emitToTenant(tenantId, event, payload, exceptUserIds = []) {
  if (!io) return;
  let target = io.to(tenantRoom(tenantId));
  if (exceptUserIds.length) target = target.except(exceptUserIds.map((id) => userRoom(id)));
  target.emit(event, payload);
}

/** @returns true when this is the person's first open connection */
export function addConnection(tenantId, userId) {
  const key = `${tenantId}:${userId}`;
  const n = (connections.get(key) || 0) + 1;
  connections.set(key, n);
  return n === 1;
}

/** @returns true when the person has no open connection left */
export function removeConnection(tenantId, userId) {
  const key = `${tenantId}:${userId}`;
  const n = (connections.get(key) || 1) - 1;
  if (n <= 0) connections.delete(key);
  else connections.set(key, n);
  return n <= 0;
}

export const isConnected = (tenantId, userId) => connections.has(`${tenantId}:${userId}`);
