/**
 * Messages seed
 * Usage: npm run seed:messages   (run `npm run seed` first — it creates the Acme tenant and users)
 *
 * Replaces the Acme tenant's conversations with a small sample: two direct chats and a group,
 * with replies, reactions, an edited message, a forwarded one and a system history. Messages are
 * spread over the last few days. Nothing else (users, documents, calendar, map) is touched.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import Tenant from '../models/Tenant.model.js';
import User from '../models/User.model.js';
import Conversation from '../models/Conversation.model.js';
import ConversationMember from '../models/ConversationMember.model.js';
import Message from '../models/Message.model.js';
import MessageUpload from '../models/MessageUpload.model.js';
import MessageReport from '../models/MessageReport.model.js';
import * as messaging from '../services/messaging.service.js';
import { removeMessageFiles } from '../services/messaging-uploads.service.js';

const id = () => `seed${new mongoose.Types.ObjectId()}`;

async function main() {
  await mongoose.connect(process.env.MONGO_URI);
  const tenant = await Tenant.findOne({ slug: 'acme' });
  if (!tenant) throw new Error('Run `npm run seed` first: the Acme tenant was not found.');
  const users = await User.find({ tenantId: tenant._id, isActive: { $ne: false } }).lean();
  const by = Object.fromEntries(users.map((u) => [u.email, { userId: String(u._id), tenantId: String(tenant._id), role: u.role, name: u.name }]));
  const admin = by['admin@acme.com'];
  const manager = by['manager@acme.com'];
  const maria = by['manager2@acme.com'];
  const user = by['user@acme.com'];
  const juan = by['user2@acme.com'];
  if (![admin, manager, maria, user, juan].every(Boolean)) throw new Error('Some Acme sample users are missing. Run `npm run seed` again.');

  // Start over: this tenant's conversations, their messages and files.
  const old = await Conversation.find({ tenantId: tenant._id }).select('_id photoFileId').lean();
  const ids = old.map((c) => c._id);
  const files = (await Message.find({ conversationId: { $in: ids } }).select('attachments.fileId').lean()).flatMap((m) => m.attachments.map((a) => a.fileId));
  const uploads = await MessageUpload.find({ tenantId: tenant._id }).lean();
  await removeMessageFiles([...files, ...uploads.map((u) => u.fileId), ...old.map((c) => c.photoFileId).filter(Boolean)]).catch(() => {});
  await Promise.all([
    Message.deleteMany({ conversationId: { $in: ids } }),
    ConversationMember.deleteMany({ conversationId: { $in: ids } }),
    Conversation.deleteMany({ _id: { $in: ids } }),
    MessageUpload.deleteMany({ tenantId: tenant._id }),
    MessageReport.deleteMany({ tenantId: tenant._id }),
  ]);

  const say = async (who, conv, text, extra = {}) => (await messaging.sendMessage({ user: who, id: conv.id, clientId: id(), text, ...extra })).message;

  // Direct: Admin ↔ Regular User
  const dm = await messaging.openDirect({ user: admin, userId: user.userId });
  const hi = await say(admin, dm, 'Hi! Welcome to the new Messages page 👋');
  await say(user, dm, 'Thanks! This is much faster than email.');
  const q = await say(admin, dm, 'Could you review the onboarding checklist before Friday? It’s in Documents → HR.');
  await say(user, dm, 'Sure, I’ll have comments by Thursday.', { replyToId: q.id });
  await messaging.react({ user: admin, messageId: hi.id, emoji: '👍', on: true });

  // Direct: Manager ↔ Maria
  const dm2 = await messaging.openDirect({ user: manager, userId: maria.userId });
  await say(manager, dm2, 'Are we still on for the site visit at 10?');
  const reply = await say(maria, dm2, 'Yes — meet at the main entrance. I’ll bring the floor plans.');
  await messaging.editMessage({ user: maria, messageId: reply.id, text: 'Yes — meet at the main entrance. I’ll bring the updated floor plans.' });

  // Group with history
  const group = await messaging.createGroup({ user: manager, name: 'Launch team', memberIds: [maria.userId, user.userId, juan.userId] });
  const kickoff = await say(manager, group, 'Kick-off notes are up. Please add your tasks to the project board by end of day.');
  await say(juan, group, 'Done ✅ I took the landing page copy.');
  await say(maria, group, 'I’ll handle the venue and catering.');
  await messaging.react({ user: user, messageId: kickoff.id, emoji: '🙏', on: true });
  await messaging.react({ user: juan, messageId: kickoff.id, emoji: '👍', on: true });
  await messaging.addMembers({ user: manager, id: group.id, userIds: [admin.userId] });
  await say(admin, group, 'Thanks for adding me. Shout if you need anything from IT.');
  await messaging.forwardMessage({ user: user, messageId: q.id, conversationIds: [group.id], clientId: id() });
  await say(user, group, 'Forwarding this in case anyone else wants to review the checklist too.');

  // Spread the history over the last three days, oldest first, keeping the order.
  for (const c of [dm, dm2, group]) {
    const list = await Message.find({ conversationId: c.id }).sort({ seq: 1 }).lean();
    const start = Date.now() - 3 * 24 * 3600e3 + Math.random() * 3600e3;
    const step = (3 * 24 * 3600e3 - 2 * 3600e3) / Math.max(list.length, 1);
    for (const [i, m] of list.entries()) {
      const at = new Date(start + i * step);
      await Message.collection.updateOne({ _id: m._id }, { $set: { createdAt: at, ...(m.editedAt && { editedAt: new Date(at.getTime() + 60_000) }) } });
    }
    const last = list.at(-1);
    await Conversation.collection.updateOne({ _id: new mongoose.Types.ObjectId(c.id) }, { $set: { lastMessageAt: new Date(start + (list.length - 1) * step) } });
    if (last) await ConversationMember.updateMany({ conversationId: c.id }, { $max: { lastDeliveredSeq: last.seq } });
  }

  console.log('✓ Sample conversations created for Acme: 2 direct chats and the “Launch team” group.');
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(`✗ ${err.message}`);
  await mongoose.disconnect();
  process.exit(1);
});
