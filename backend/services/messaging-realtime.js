/*
 * The Socket.IO server for messaging. Browsers connect with their access token; each socket
 * joins its person's room and their workspace's room. Changes are pushed by the services through
 * messaging-hub; the socket itself carries only typing signals and "delivered" acknowledgements.
 *
 * Access tokens are short-lived: when a socket's token expires the server tells the tab
 * ("auth:expired") and disconnects it; the app refreshes its token and reconnects. A deactivated
 * person therefore drops off within one token lifetime.
 */
import { Server } from 'socket.io';
import corsOptions from '../config/cors.js';
import User from '../models/User.model.js';
import { verifyAccessToken } from '../utils/jwt.js';
import logger from '../utils/logger.js';
import { addConnection, emitToTenant, emitToUsers, removeConnection, setIo, tenantRoom, userRoom } from './messaging-hub.js';
import { blockedWith, canType, markDelivered } from './messaging.service.js';
import { showsOnline, touchLastSeen } from './messaging-moderation.service.js';

const TYPING_EVERY_MS = 2000; // at most one "typing" signal per chat in this time
const EVENTS_PER_10S = 60; // anything beyond this from one socket is ignored
const MEMBERS_CACHE_MS = 30_000;

export function attachMessaging(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: corsOptions.origin, credentials: true },
    maxHttpBufferSize: 16 * 1024, // the socket carries small signals only
    pingInterval: 20_000,
    pingTimeout: 20_000,
  });

  io.use(async (socket, next) => {
    try {
      const decoded = verifyAccessToken(socket.handshake.auth?.token);
      const user = await User.findOne({ _id: decoded.userId, tenantId: decoded.tenantId, isActive: { $ne: false } }).select('_id').lean();
      if (!user) return next(new Error('unauthorized'));
      socket.data.user = { userId: String(decoded.userId), tenantId: String(decoded.tenantId), role: decoded.role, name: decoded.name };
      socket.data.exp = decoded.exp;
      next();
    } catch (err) {
      next(new Error(err.name === 'TokenExpiredError' ? 'token_expired' : 'unauthorized'));
    }
  });

  io.on('connection', async (socket) => {
    const { user } = socket.data;
    socket.join([userRoom(user.userId), tenantRoom(user.tenantId)]);

    const expiry = setTimeout(() => {
      socket.emit('auth:expired');
      socket.disconnect(true);
    }, Math.max(0, socket.data.exp * 1000 - Date.now()));

    // Simple flood guard: a socket sending too many events has the extras ignored.
    let windowStart = Date.now();
    let count = 0;
    const allowed = () => {
      const now = Date.now();
      if (now - windowStart > 10_000) {
        windowStart = now;
        count = 0;
      }
      return ++count <= EVENTS_PER_10S;
    };

    const typingAt = new Map();
    const membersCache = new Map(); // conversationId → { ids, at }
    const membersOf = async (conversationId) => {
      const hit = membersCache.get(conversationId);
      if (hit && Date.now() - hit.at < MEMBERS_CACHE_MS) return hit.ids;
      const ids = await canType(user, conversationId);
      membersCache.set(conversationId, { ids, at: Date.now() });
      return ids;
    };

    socket.on('typing', async (payload) => {
      try {
        if (!allowed()) return;
        const conversationId = String(payload?.conversationId || '');
        const typing = Boolean(payload?.typing);
        const last = typingAt.get(conversationId) || 0;
        if (typing && Date.now() - last < TYPING_EVERY_MS) return;
        typingAt.set(conversationId, typing ? Date.now() : 0);
        const ids = await membersOf(conversationId);
        if (!ids) return;
        const blocked = await blockedWith(user);
        const to = ids.filter((id) => id !== user.userId && !blocked.has(id));
        emitToUsers(to, 'typing', { conversationId, userId: user.userId, name: user.name, typing });
      } catch (err) {
        logger.error(`Socket typing failed: ${err.message}`);
      }
    });

    socket.on('delivered', async (payload) => {
      try {
        if (!allowed()) return;
        const seq = Number(payload?.seq);
        if (!Number.isInteger(seq) || seq < 1) return;
        await markDelivered({ user, id: String(payload?.conversationId || ''), seq });
      } catch (err) {
        if (err.status !== 404) logger.error(`Socket delivered failed: ${err.message}`);
      }
    });

    socket.on('disconnect', async () => {
      clearTimeout(expiry);
      if (!removeConnection(user.tenantId, user.userId)) return;
      try {
        const when = new Date();
        await touchLastSeen(user.tenantId, user.userId, when);
        if (await showsOnline(user.tenantId, user.userId)) {
          emitToTenant(user.tenantId, 'presence', { userId: user.userId, online: false, lastSeenAt: when }, [...(await blockedWith(user))]);
        }
      } catch (err) {
        logger.error(`Socket presence failed: ${err.message}`);
      }
    });

    if (addConnection(user.tenantId, user.userId)) {
      try {
        if (await showsOnline(user.tenantId, user.userId)) {
          emitToTenant(user.tenantId, 'presence', { userId: user.userId, online: true, lastSeenAt: null }, [user.userId, ...(await blockedWith(user))]);
        }
      } catch (err) {
        logger.error(`Socket presence failed: ${err.message}`);
      }
    }
    socket.emit('ready', { userId: user.userId });
  });

  setIo(io);
  return io;
}
