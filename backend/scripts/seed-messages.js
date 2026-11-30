/**
 * Messages seed
 * Usage: npm run seed:messages   (run `npm run seed` first — it creates the Acme tenant and users)
 *
 * Replaces the Acme tenant's conversations with a sample that shows every messaging feature.
 * Sign in as admin@acme.com to see most of it; user@acme.com shows blocking and the
 * member's side of a group.
 *
 *  Direct chats (Admin User with…)
 *   - Regular User (pinned): emoji, a link, replies, reactions, an edit, an unsent message,
 *     a photo, a PDF, a voice message and a forwarded message; read ticks; 2 unread for Admin
 *   - Juan Dela Cruz: an audio file; Admin's last message is delivered but not read, the one
 *     after it only sent; Juan hides his online status
 *   - Maria Santos (archived, 1 unread): a CSV, and a message Admin deleted for himself
 *   - Super Admin (muted for a week): a long multi-line message
 *  Groups
 *   - Launch team (pinned, photo, 5 unread with the unread divider): renamed, photo set,
 *     people added, a member made admin; a video, several photos in one message, a PDF,
 *     a text file, a voice message; reactions from several people; a message removed by an
 *     administrator after a report; read by some members and not others
 *   - Office chatter (muted): 140 messages, for loading older messages while scrolling up;
 *     one open report and one dismissed report
 *   - Weekend volunteers (Admin is the group admin): someone left, someone was removed,
 *     another member made admin
 *   - Q3 offsite (Admin left): read-only history, "Remove from my list"
 *  Also: Regular User has blocked Juan; "last seen" times for everyone; bell notifications for
 *  being added to groups and for reports (administrators).
 *
 * Every file is drawn or generated here, except the PDFs (frontend/public/docs) and a short
 * video (scripts/assets). Nothing else (users, documents, calendar, map) is touched.
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import Tenant from '../models/Tenant.model.js';
import User from '../models/User.model.js';
import Conversation from '../models/Conversation.model.js';
import ConversationMember from '../models/ConversationMember.model.js';
import Message from '../models/Message.model.js';
import MessageUpload from '../models/MessageUpload.model.js';
import MessageReport from '../models/MessageReport.model.js';
import MessagingPrefs from '../models/MessagingPrefs.model.js';
import UserBlock from '../models/UserBlock.model.js';
import Notification from '../models/Notification.model.js';
import * as messaging from '../services/messaging.service.js';
import * as uploads from '../services/messaging-uploads.service.js';
import * as moderation from '../services/messaging-moderation.service.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
let counter = 0;
const cid = () => `seed${Date.now().toString(36)}${(++counter).toString(36)}`;

/* ── Files drawn or generated here ────────────────────── */

function png(width, height, paint) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) raw.set(paint(x, y), y * (width * 3 + 1) + 1 + x * 3);
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

const IMAGES = {
  floorPlan: () =>
    png(480, 300, (x, y) => {
      const wall = x < 6 || y < 6 || x > 473 || y > 293 || (x > 200 && x < 206 && y < 180) || (y > 150 && y < 156 && x < 200) || (x > 330 && x < 336 && y > 120);
      if (wall) return [55, 65, 81];
      if (x < 200 && y < 150) return [219, 234, 254];
      if (x < 200) return [220, 252, 231];
      if (x > 336 && y > 120) return [254, 243, 199];
      return [248, 250, 252];
    }),
  banner: () =>
    png(640, 240, (x, y) => {
      const base = mix([79, 70, 229], [236, 72, 153], x / 640);
      const stripe = (x + y) % 80 < 6;
      const block = y > 90 && y < 150 && x > 120 && x < 520;
      return block ? [255, 255, 255] : stripe ? mix(base, [255, 255, 255], 0.25) : base;
    }),
  venue: () =>
    png(400, 300, (x, y) => {
      if (y > 200) return mix([34, 197, 94], [21, 128, 61], (y - 200) / 100); // lawn
      const sun = (x - 300) ** 2 + (y - 80) ** 2 < 900;
      if (sun) return [253, 224, 71];
      const roof = y > 110 && y < 140 && Math.abs(x - 140) < (y - 100) * 2;
      const hall = y >= 140 && y <= 200 && x > 70 && x < 210;
      if (roof) return [185, 28, 28];
      if (hall) return (x - 70) % 35 < 6 ? [120, 53, 15] : [254, 215, 170];
      return mix([125, 211, 252], [224, 242, 254], y / 200); // sky
    }),
  sunset: () =>
    png(400, 260, (x, y) => {
      if (y > 180) return mix([30, 58, 138], [15, 23, 42], (y - 180) / 80);
      const sun = (x - 200) ** 2 + (y - 180) ** 2 < 2500;
      return sun ? [251, 146, 60] : mix([251, 113, 133], [253, 186, 116], y / 180);
    }),
  badge: (from, to) =>
    png(160, 160, (x, y) => {
      const d = Math.hypot(x - 80, y - 80);
      return d < 46 ? [255, 255, 255] : mix(from, to, (x + y) / 320);
    }),
};

/** A WAV file: 16 kHz mono, built from a function of time. */
function wav(seconds, sample) {
  const rate = 16000;
  const n = Math.floor(seconds * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, sample(i / rate)));
    buf.writeInt16LE(Math.round(v * 32767 * 0.6), 44 + i * 2);
  }
  return buf;
}

/** Something voice-like: syllables of a gliding tone with a soft envelope. */
const voiceNote = (seconds, pitch = 170) =>
  wav(seconds, (t) => {
    const syllable = (t * 3.2) % 1;
    const env = syllable < 0.7 ? Math.sin((syllable / 0.7) * Math.PI) : 0;
    const f = pitch * (1 + 0.15 * Math.sin(t * 2.3));
    return env * (0.6 * Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t) + 0.1 * Math.sin(6 * Math.PI * f * t));
  });

/** A short tune (hold music). */
const jingle = () => {
  const notes = [523.25, 659.25, 783.99, 659.25, 698.46, 880, 783.99, 523.25];
  return wav(4, (t) => {
    const i = Math.min(notes.length - 1, Math.floor(t * 2));
    const local = (t * 2) % 1;
    return Math.exp(-local * 3) * Math.sin(2 * Math.PI * notes[i] * t);
  });
};

const text = (s) => Buffer.from(`${s.trim()}\n`, 'utf8');

/* ── Seeding helpers ──────────────────────────────────── */

/**
 * Gives each conversation a believable history: actions run in order, and every message they
 * create gets the clock's time, which moves forward by the gap given (in minutes).
 */
function timeline(conversationId, startAgoMs) {
  let now = Date.now() - startAgoMs;
  let assigned = 0;
  const stamps = [];
  return {
    async step(gapMin, action) {
      now = Math.min(now + gapMin * MIN, Date.now() - MIN);
      const result = await action();
      const fresh = await Message.find({ conversationId, seq: { $gt: assigned } }).sort({ seq: 1 }).select('seq').lean();
      fresh.forEach((m, i) => stamps.push({ id: m._id, at: new Date(now + i * 1000) }));
      if (fresh.length) assigned = fresh.at(-1).seq;
      return result;
    },
    get seq() {
      return assigned;
    },
    async apply() {
      for (const { id, at } of stamps) {
        const m = await Message.findById(id).select('editedAt unsentAt').lean();
        await Message.collection.updateOne(
          { _id: id },
          { $set: { createdAt: at, ...(m.editedAt && { editedAt: new Date(at.getTime() + 3 * MIN) }), ...(m.unsentAt && { unsentAt: new Date(at.getTime() + 2 * MIN) }) } }
        );
      }
      const last = stamps.at(-1);
      if (last) await Conversation.collection.updateOne({ _id: new mongoose.Types.ObjectId(String(conversationId)) }, { $set: { lastMessageAt: last.at } });
    },
  };
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);
  const tenant = await Tenant.findOne({ slug: 'acme' });
  if (!tenant) throw new Error('Run `npm run seed` first: the Acme tenant was not found.');
  const users = await User.find({ tenantId: tenant._id, isActive: { $ne: false } }).lean();
  const by = Object.fromEntries(users.map((u) => [u.email, { userId: String(u._id), tenantId: String(tenant._id), role: u.role, name: u.name }]));
  const sup = by['superadmin@acme.com'];
  const admin = by['admin@acme.com'];
  const manager = by['manager@acme.com'];
  const maria = by['manager2@acme.com'];
  const user = by['user@acme.com'];
  const juan = by['user2@acme.com'];
  if (![sup, admin, manager, maria, user, juan].every(Boolean)) throw new Error('Some Acme sample users are missing. Run `npm run seed` again.');

  /* Start over: this tenant's conversations, their files, reports, blocks and preferences. */
  const old = await Conversation.find({ tenantId: tenant._id }).select('_id photoFileId').lean();
  const ids = old.map((c) => c._id);
  const files = (await Message.find({ conversationId: { $in: ids } }).select('attachments.fileId').lean()).flatMap((m) => m.attachments.map((a) => a.fileId));
  const pending = await MessageUpload.find({ tenantId: tenant._id }).lean();
  await uploads.removeMessageFiles([...files, ...pending.map((u) => u.fileId), ...old.map((c) => c.photoFileId).filter(Boolean)]).catch(() => {});
  await Promise.all([
    Message.deleteMany({ conversationId: { $in: ids } }),
    ConversationMember.deleteMany({ conversationId: { $in: ids } }),
    Conversation.deleteMany({ _id: { $in: ids } }),
    MessageUpload.deleteMany({ tenantId: tenant._id }),
    MessageReport.deleteMany({ tenantId: tenant._id }),
    UserBlock.deleteMany({ tenantId: tenant._id }),
    MessagingPrefs.deleteMany({ tenantId: tenant._id }),
    Notification.deleteMany({ tenantId: tenant._id, type: { $in: ['message_group_added', 'message_report'] } }),
  ]);

  const pdf = (name) => fs.readFile(path.resolve(here, '../../frontend/public/docs', name));
  const video = await fs.readFile(path.join(here, 'assets/site-walkthrough.webm'));

  const say = async (who, conv, body, extra = {}) => (await messaging.sendMessage({ user: who, id: conv.id, clientId: cid(), text: body, ...extra })).message;
  /** Uploads files and sends them in one message. files: [{ name, data, voice?, width?, height?, durationMs? }] */
  const sendFiles = async (who, conv, body, list, extra = {}) => {
    const uploadIds = [];
    for (const f of list) {
      const up = await uploads.upload({
        user: who,
        conversationId: conv.id,
        stream: Readable.from([f.data]),
        meta: { fileName: f.name, voice: f.voice ? '1' : undefined, width: f.width, height: f.height, durationMs: f.durationMs },
      });
      uploadIds.push(up.id);
    }
    return say(who, conv, body, { uploadIds, takeUploads: uploads.takeUploads, ...extra });
  };
  const react = (who, m, emoji) => messaging.react({ user: who, messageId: m.id, emoji, on: true });
  const settings = (who, conv, s) => messaging.updateSettings({ user: who, id: conv.id, ...s });
  const memberSet = (conv, who, set) => ConversationMember.updateOne({ conversationId: conv.id, userId: who.userId }, { $set: set });
  const timelines = [];
  const track = (conv, ago) => {
    const t = timeline(conv.id, ago);
    timelines.push(t);
    return t;
  };

  /* ── Direct: Admin ↔ Regular User ───────────────────── */
  const dmUser = await messaging.openDirect({ user: admin, userId: user.userId });
  let t = track(dmUser, 3 * DAY);
  const hi = await t.step(0, () => say(admin, dmUser, 'Hi! Welcome to Messages 👋 You can chat with anyone in the workspace here.'));
  await t.step(4, () => say(user, dmUser, 'Thanks! This is much faster than email 🙌'));
  const ask = await t.step(6, () => say(admin, dmUser, 'Could you review the onboarding checklist before Friday? The handbook is attached, and the full list is at https://example.com/onboarding'));
  await t.step(1, async () => sendFiles(admin, dmUser, '', [{ name: 'employee-handbook.pdf', data: await pdf('employee-handbook.pdf') }]));
  const sure = await t.step(25, () => say(user, dmUser, 'Sure — I’ll have comments by Thursday.', { replyToId: ask.id }));
  await t.step(0, () => react(admin, hi, '👍'));
  await t.step(0, () => react(user, hi, '❤️'));
  await t.step(0, () => react(admin, sure, '🙏'));
  const typo = await t.step(18 * 60, () => say(user, dmUser, 'Quick question: is the parking pass on level 2 or 3?'));
  await t.step(0, () => messaging.editMessage({ user, messageId: typo.id, text: 'Quick question: is the visitor parking pass for level 2 or level 3?' }));
  await t.step(3, () => say(admin, dmUser, 'Level 3, near the lifts. Here’s the floor plan 👇'));
  await t.step(1, () => sendFiles(admin, dmUser, '', [{ name: 'floor-plan.png', data: IMAGES.floorPlan(), width: 480, height: 300 }]));
  const oops = await t.step(9, () => say(user, dmUser, 'Lunch at 1? (meant for the other chat)'));
  await t.step(0, () => messaging.unsendMessage({ user, messageId: oops.id, removeFiles: uploads.removeMessageFiles }));
  await t.step(1, () => say(user, dmUser, 'Got it, thank you!'));
  const adminReadDmUser = t.seq;
  await t.step(22 * 60, () => sendFiles(user, dmUser, '', [{ name: 'voice-message.wav', data: voiceNote(6), voice: true, durationMs: 6000 }]));
  await t.step(2, () => say(user, dmUser, 'Sent you a voice note about the checklist — mostly small wording fixes ✍️'));

  /* ── Direct: Admin ↔ Juan ───────────────────────────── */
  const dmJuan = await messaging.openDirect({ user: juan, userId: admin.userId });
  t = track(dmJuan, 2 * DAY + 5 * HOUR);
  await t.step(0, () => say(juan, dmJuan, 'Hey! For the phone system — here’s the hold music the vendor proposed 🎵'));
  const tune = await t.step(1, () => sendFiles(juan, dmJuan, '', [{ name: 'hold-music.wav', data: jingle(), durationMs: 4000 }]));
  await t.step(30, () => react(admin, tune, '😂'));
  await t.step(0, () => say(admin, dmJuan, 'Ha, catchy. Let’s go with it.'));
  await t.step(26 * 60, () => say(admin, dmJuan, 'Can you send me the vendor contract when you have a minute?'));
  const juanGotUpTo = t.seq;
  await t.step(14 * 60, () => say(admin, dmJuan, 'No rush — Monday is fine.'));

  /* ── Direct: Admin ↔ Maria (archived by Admin) ──────── */
  const dmMaria = await messaging.openDirect({ user: maria, userId: admin.userId });
  t = track(dmMaria, 5 * DAY);
  await t.step(0, () => say(maria, dmMaria, 'Here’s the budget for the venue options.'));
  await t.step(1, () => sendFiles(maria, dmMaria, '', [{ name: 'venue-budget.csv', data: text('Venue,Capacity,Cost (USD)\nRiverside Hall,120,4800\nThe Glasshouse,80,3900\nCity Loft,150,6200\n') }]));
  const draftNote = await t.step(40, () => say(admin, dmMaria, 'Riverside looks best. (Ignore this — notes to self: check catering)'));
  await t.step(0, () => messaging.hideMessage({ user: admin, messageId: draftNote.id }));
  await t.step(5, () => say(admin, dmMaria, 'Riverside Hall works for me 👍'));
  const adminReadDmMaria = t.seq;
  await t.step(3 * DAY, () => say(maria, dmMaria, 'Booked! Confirmation is in the shared Documents folder.'));

  /* ── Direct: Admin ↔ Super Admin (muted by Admin) ───── */
  const dmSup = await messaging.openDirect({ user: sup, userId: admin.userId });
  t = track(dmSup, 4 * DAY);
  await t.step(0, () =>
    say(
      sup,
      dmSup,
      'Reminder for this quarter’s access review:\n\n1. Remove accounts for people who left\n2. Check who has admin rights\n3. Turn off public calendar links nobody uses\n\nThe checklist is at https://example.com/access-review — thanks!'
    )
  );
  await t.step(60, () => say(admin, dmSup, 'On it. I’ll report back by Friday ✅'));

  /* ── Group: Launch team ─────────────────────────────── */
  const launch = await messaging.createGroup({ user: manager, name: 'Launch planning', memberIds: [maria.userId, user.userId, juan.userId] });
  t = track(launch, 6 * DAY);
  await t.step(0, async () => {}); // the "created" message
  const kickoff = await t.step(5, () => say(manager, launch, 'Kick-off notes are up. Please add your tasks to the project board by end of day.'));
  await t.step(20, () => say(juan, launch, 'Done ✅ I took the landing page copy.'));
  await t.step(10, () => say(maria, launch, 'I’ll handle the venue and catering 🍽️'));
  await t.step(0, () => react(user, kickoff, '👍'));
  await t.step(0, () => react(juan, kickoff, '👍'));
  await t.step(0, () => react(maria, kickoff, '👍'));
  await t.step(30, () => messaging.renameGroup({ user: manager, id: launch.id, name: 'Launch team' }));
  await t.step(2, () => uploads.uploadGroupPhoto({ user: manager, conversationId: launch.id, stream: Readable.from([IMAGES.badge([79, 70, 229], [236, 72, 153])]), meta: { fileName: 'launch-team.png' } }));
  await t.step(60, () => messaging.addMembers({ user: manager, id: launch.id, userIds: [admin.userId] }));
  await t.step(5, () => say(admin, launch, 'Thanks for adding me. Shout if you need anything from IT.'));
  await t.step(2, () => messaging.setMemberRole({ user: manager, id: launch.id, userId: maria.userId, role: 'admin' }));
  const banner = await t.step(22 * 60, () =>
    sendFiles(juan, launch, 'Two options for the launch banner — which one?', [
      { name: 'banner-option-a.png', data: IMAGES.banner(), width: 640, height: 240 },
      { name: 'banner-option-b.png', data: IMAGES.sunset(), width: 400, height: 260 },
    ])
  );
  await t.step(6, () => say(maria, launch, 'Option A, the colours match the slides.', { replyToId: banner.id }));
  await t.step(0, () => react(manager, banner, '🎉'));
  await t.step(0, () => react(admin, banner, '🔥'));
  await t.step(0, () => react(user, banner, '🔥'));
  await t.step(15, () => sendFiles(maria, launch, 'Walkthrough of the venue layout 🎥', [{ name: 'site-walkthrough.webm', data: video, width: 480, height: 270, durationMs: 5000 }]));
  await t.step(1, () => sendFiles(maria, launch, 'And a photo from the site visit', [{ name: 'riverside-hall.png', data: IMAGES.venue(), width: 400, height: 300 }]));
  const spam = await t.step(40, () => say(juan, launch, 'Unbelievable deals on watches!!! Click http://cheap-watches.example now'));
  const agenda = await t.step(20 * 60, async () =>
    sendFiles(manager, launch, 'Draft agenda and last quarter’s numbers for reference.', [
      { name: 'launch-agenda.txt', data: text('Launch day agenda (draft)\n\n09:00  Doors open, coffee\n09:30  Welcome — Manager User\n10:00  Product walkthrough\n11:30  Q&A\n12:30  Lunch\n') },
      { name: 'quarterly-report.pdf', data: await pdf('quarterly-report.pdf') },
    ])
  );
  await t.step(30, () => messaging.forwardMessage({ user: admin, messageId: ask.id, conversationIds: [launch.id], clientId: cid() }));
  await t.step(1, () => say(admin, launch, 'Forwarding this in case anyone else wants to review the onboarding checklist too.'));
  const adminReadLaunch = t.seq;
  const lunch = await t.step(18 * 60, () => say(user, launch, 'Do we have a final headcount for catering?', { replyToId: agenda.id }));
  await t.step(4, () => say(maria, launch, '112 confirmed so far, I’ll lock it on Wednesday.', { replyToId: lunch.id }));
  await t.step(2, () => sendFiles(juan, launch, '', [{ name: 'voice-message.wav', data: voiceNote(4, 130), voice: true, durationMs: 4000 }]));
  const late = await t.step(10, () => say(manager, launch, 'Rehearsal moved to 3pm on Thursday.'));
  await t.step(0, () => messaging.editMessage({ user: manager, messageId: late.id, text: 'Rehearsal moved to 3:30pm on Thursday (room B).' }));
  const wrong = await t.step(3, () => say(juan, launch, 'Can someone send me the wifi password?'));
  await t.step(0, () => messaging.unsendMessage({ user: juan, messageId: wrong.id, removeFiles: uploads.removeMessageFiles }));
  await t.step(1, () => say(maria, launch, 'Looking great everyone 🚀'));
  const launchSeq = t.seq;

  /* ── Group: Office chatter (long history, muted by Admin) ── */
  const chatter = await messaging.createGroup({ user: sup, name: 'Office chatter', memberIds: [admin.userId, manager.userId, maria.userId, user.userId, juan.userId] });
  t = track(chatter, 14 * DAY);
  await t.step(0, async () => {});
  const people = [sup, admin, manager, maria, user, juan];
  const lines = [
    'Morning all ☀️', 'Coffee machine on 3 is fixed!', 'Anyone up for lunch at 12:30?', 'Count me in 🍜', 'The printer is jammed again 🙃',
    'Reminder: fire drill at 2pm', 'Who left the cake in the kitchen? 🎂', 'That was me — help yourselves', 'Happy Friday 🎉', 'The new plants look great 🌿',
    'Does anyone have a spare charger?', 'Desk 14 has one', 'Traffic is terrible today 🚗', 'Working from home tomorrow', 'Great job on the demo yesterday 👏',
    'The meeting room screen keeps flickering', 'IT ticket filed for it', 'Thanks!', 'Bring an umbrella, rain later 🌧️', 'Pizza Friday is back 🍕',
  ];
  let reportedOpen;
  let reportedDismissed;
  for (let i = 0; i < 140; i++) {
    const who = people[(i * 7 + 3) % people.length];
    const m = await t.step(i % 9 === 0 ? 14 * 60 : 6 + (i % 5) * 4, () => say(who, chatter, lines[i % lines.length]));
    if (i % 11 === 0) await t.step(0, () => react(people[(i + 1) % people.length], m, ['😂', '👍', '❤️', '🎉'][i % 4]));
    if (i === 60) reportedDismissed = await t.step(4, () => say(juan, chatter, 'Honestly the coffee here is a crime against humanity ☕'));
    if (i === 130) reportedOpen = await t.step(4, () => say(juan, chatter, 'Whoever keeps taking my lunch from the fridge: I know who you are 😤'));
  }
  await t.step(2, () => sendFiles(sup, chatter, 'Office sunset from the roof 🌇', [{ name: 'office-sunset.png', data: IMAGES.sunset(), width: 400, height: 260 }]));

  /* ── Group: Weekend volunteers (Admin is the group admin) ── */
  const volunteers = await messaging.createGroup({ user: admin, name: 'Weekend volunteers', memberIds: [user.userId, juan.userId, maria.userId] });
  t = track(volunteers, 9 * DAY);
  await t.step(0, async () => {});
  await t.step(3, () => uploads.uploadGroupPhoto({ user: admin, conversationId: volunteers.id, stream: Readable.from([IMAGES.badge([34, 197, 94], [14, 116, 144])]), meta: { fileName: 'volunteers.png' } }));
  await t.step(10, () => say(admin, volunteers, 'Beach clean-up is on Saturday at 8am. Gloves and bags provided 🧤'));
  await t.step(30, () => say(user, volunteers, 'I’m in, bringing my kids too 🙂'));
  await t.step(60, () => say(juan, volunteers, 'Sorry, can’t make weekends anymore — good luck!'));
  await t.step(1, () => messaging.leaveGroup({ user: juan, id: volunteers.id }));
  await t.step(24 * 60, () => messaging.setMemberRole({ user: admin, id: volunteers.id, userId: user.userId, role: 'admin' }));
  await t.step(2, () => say(admin, volunteers, 'Made Regular User an admin to help organise.'));
  await t.step(3 * 24 * 60, () => messaging.removeMember({ user: admin, id: volunteers.id, userId: maria.userId }));
  await t.step(5, () => say(user, volunteers, 'Next one is the park planting day 🌱 Details soon.'));

  /* ── Group: Q3 offsite (Admin left) ─────────────────── */
  const offsite = await messaging.createGroup({ user: maria, name: 'Q3 offsite', memberIds: [admin.userId, manager.userId, user.userId] });
  t = track(offsite, 30 * DAY);
  await t.step(0, async () => {});
  await t.step(10, () => say(maria, offsite, 'Offsite is confirmed for the 14th at the lake house 🏞️'));
  await t.step(30, () => say(manager, offsite, 'Great, I’ll book the bus.'));
  await t.step(2 * 24 * 60, () => say(admin, offsite, 'Thanks for organising — I’ll leave this chat now that it’s done 👋'));
  await t.step(1, () => messaging.leaveGroup({ user: admin, id: offsite.id }));
  await t.step(60, () => say(maria, offsite, 'Photos are in the shared folder!'));

  /* ── Reports, blocking, presence ────────────────────── */
  // Regular User and Juan talked before Regular User blocked him.
  const dmBlocked = await messaging.openDirect({ user: juan, userId: user.userId });
  t = track(dmBlocked, 7 * DAY);
  await t.step(0, () => say(juan, dmBlocked, 'Did you take my parking spot again?'));
  await t.step(5, () => say(user, dmBlocked, 'No, I was on level 3 all day.'));
  await moderation.block({ user, userId: juan.userId });

  await moderation.updatePrefs({ user: juan, changes: { showOnline: false } });
  const seenAgo = { [sup.userId]: 26 * HOUR, [manager.userId]: 3 * DAY, [maria.userId]: 2 * HOUR, [user.userId]: 12 * MIN, [admin.userId]: 5 * MIN };
  for (const [userId, ago] of Object.entries(seenAgo)) await moderation.touchLastSeen(tenant._id, userId, new Date(Date.now() - ago));

  /* ── Personal settings ──────────────────────────────── */
  await settings(admin, dmUser, { pinned: true });
  await settings(admin, launch, { pinned: true });
  await settings(admin, dmMaria, { archived: true });
  await settings(admin, dmSup, { mute: '1w' });
  await settings(admin, chatter, { mute: 'always' });
  await settings(user, launch, { pinned: true });

  /* ── Times, then who has received and read what ─────── */
  for (const tl of timelines) await tl.apply();

  const all = await Conversation.find({ tenantId: tenant._id }).select('seq').lean();
  for (const c of all) {
    await ConversationMember.updateMany({ conversationId: c._id, leftSeq: null }, [{ $set: { lastReadSeq: c.seq, lastDeliveredSeq: c.seq } }]);
    await ConversationMember.updateMany({ conversationId: c._id, leftSeq: { $ne: null } }, [{ $set: { lastReadSeq: '$leftSeq', lastDeliveredSeq: '$leftSeq' } }]);
  }
  await memberSet(dmUser, admin, { lastReadSeq: adminReadDmUser }); // 2 unread
  await memberSet(dmJuan, juan, { lastReadSeq: juanGotUpTo - 1, lastDeliveredSeq: juanGotUpTo }); // delivered, not read; the last one only sent
  await memberSet(dmMaria, admin, { lastReadSeq: adminReadDmMaria }); // 1 unread in the archive
  await memberSet(launch, admin, { lastReadSeq: adminReadLaunch }); // unread divider
  await memberSet(launch, juan, { lastReadSeq: launchSeq - 6 }); // not everyone has read the latest
  await memberSet(launch, user, { lastReadSeq: launchSeq - 2 });
  await memberSet(chatter, admin, { lastReadSeq: (await Conversation.findById(chatter.id).lean()).seq - 12 }); // muted: unread doesn't count in the badge

  // Reports come last, so their copies of the messages carry the times above.
  const removed = await moderation.reportMessage({ user, messageId: spam.id, reason: 'spam', note: 'Looks like Juan’s account posted spam.' });
  await moderation.resolveReport({ user: admin, id: removed.id, action: 'remove' });
  const dismissed = await moderation.reportMessage({ user: maria, messageId: reportedDismissed.id, reason: 'inappropriate' });
  await moderation.resolveReport({ user: admin, id: dismissed.id, action: 'dismiss' });
  await moderation.reportMessage({ user, messageId: reportedOpen.id, reason: 'harassment', note: 'This felt aimed at me in front of everyone.' });

  console.log('✓ Sample conversations created for Acme:');
  console.log('  4 direct chats (pinned, archived, muted), 4 groups (photo, long history, left, read-only),');
  console.log('  photos, a video, voice and audio, documents; reactions, replies, forwards, edits, unsent');
  console.log('  and moderated messages; 3 reports (open, dismissed, removed); 1 block.');
  console.log('  Sign in as admin@acme.com (or user@acme.com) / Password123! and open Messages.');
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(`✗ ${err.stack || err.message}`);
  await mongoose.disconnect();
  process.exit(1);
});
