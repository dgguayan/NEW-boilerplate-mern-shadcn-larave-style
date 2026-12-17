import mongoose from 'mongoose';
import { Client } from '../../models/Client.model.js';
import { ROLE_RANK } from '../../config/permissions.js';

const fail = (message, status) => Object.assign(new Error(message), { status });

export const isAdmin = (user) => user.role === 'admin' || user.role === 'superadmin';
export const canCreate = (user) => (ROLE_RANK[user.role] || 0) >= ROLE_RANK.manager;
// Edit, trash and restore: administrators, or the client's owner.
export const canEdit = (user, client) => isAdmin(user) || (!!client.ownerId && String(client.ownerId) === String(user.userId));
// Role `user` never sees deal values, invoices, payments, lifetime value or outstanding.
export const seesMoney = (user) => user.role !== 'user';

const MONEY_KEYS = ['lifetimeValue', 'outstanding', 'overdue', 'openDealValue', 'deals', 'invoices', 'payments'];
export function stripMoney(user, obj) {
  if (seesMoney(user) || !obj) return obj;
  const copy = { ...obj };
  for (const key of MONEY_KEYS) delete copy[key];
  return copy;
}

// The invoices factor (0, 12 or 25) would reveal whether invoices are overdue.
export const stripHealth = (user, health) =>
  seesMoney(user) || !health ? health : { ...health, factors: health.factors.filter((f) => f.key !== 'invoices') };

// A client other modules may link to: in this workspace and not in the trash. 422 otherwise.
export async function resolveClient(tenantId, clientId) {
  const client = clientId && mongoose.isValidObjectId(clientId)
    ? await Client.findOne({ _id: clientId, tenantId, deletedAt: null }).select('name').lean()
    : null;
  if (!client) throw fail('That client doesn’t exist in this workspace or is in the trash', 422);
  return client;
}

export async function loadClient(user, id, { trashed = false } = {}) {
  const client = await Client.findOne({ _id: id, tenantId: user.tenantId, deletedAt: trashed ? { $ne: null } : null });
  if (!client) throw fail('Client not found', 404);
  return client;
}
