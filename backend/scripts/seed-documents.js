/**
 * Documents seed
 * Usage: npm run seed:documents   (run `npm run seed` first — it creates the Acme tenant and users)
 *
 * Replaces the Acme tenant's document library with a sample that shows every feature:
 *  - the three PDFs that used to be the static Documents page (frontend/public/docs)
 *  - folders shared for viewing, shared for editing, private, and nested two levels deep
 *  - text, Markdown, CSV and image files; a document with several versions (one restored)
 *  - tags, stars, something in the trash, and a private file only its owner sees
 *  - a private folder shared by name with one person (as an editor), and documents attached to a project
 * Every item is marked as sample content. Projects, calendar, map and users are not touched.
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import Tenant from '../models/Tenant.model.js';
import User from '../models/User.model.js';
import DocItem from '../models/DocItem.model.js';
import DocActivity from '../models/DocActivity.model.js';
import Project from '../models/Project.model.js';
import { FILE_TYPES, removeFiles, storeBuffer } from '../services/doc-storage.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDocs = path.resolve(here, '../../frontend/public/docs');

/* A small PNG drawn here, so the sample needs no image files: a simple floor plan. */
function png(width, height, paint) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) raw.set(paint(x, y), y * (width * 3 + 1) + 1 + x * 3);
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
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

const floorPlan = () =>
  png(480, 300, (x, y) => {
    const wall = x < 6 || y < 6 || x > 473 || y > 293 || (x > 200 && x < 206 && y < 180) || (y > 150 && y < 156 && x < 200) || (x > 330 && x < 336 && y > 120);
    if (wall) return [55, 65, 81];
    if (x < 200 && y < 150) return [219, 234, 254]; // meeting room
    if (x < 200) return [220, 252, 231]; // kitchen
    if (x > 336 && y > 120) return [254, 243, 199]; // quiet room
    return [248, 250, 252];
  });

const text = (s) => Buffer.from(s.trim() + '\n', 'utf8');

const TRAVEL_V1 = `# Travel policy (sample)

Book travel through the company account at least 14 days ahead.
Economy class for flights under 6 hours.`;
const TRAVEL_V2 = `# Travel policy (sample)

Book travel through the company account at least 14 days ahead.
Economy class for flights under 6 hours; premium economy above that.
Keep receipts for every expense over $25 and submit them within 30 days.`;
const TRAVEL_V3 = `# Travel policy (sample)

Book travel through the company account at least 21 days ahead.
Economy class for all flights.`;

const BUDGET = `Team,Quarter,Planned,Spent
Engineering,Q1,120000,112500
Engineering,Q2,125000,131200
Design,Q1,40000,38150
Design,Q2,42000,39900
Marketing,Q1,60000,61800
Marketing,Q2,65000,58400`;

const NOTES = `Kickoff meeting notes (sample)

Attendees: product, design, engineering.
Decisions: launch the customer portal beta in March; weekly demo on Thursdays.
Next steps: draft the onboarding checklist and share it in the Projects folder.`;

const HIRING = `# Hiring plan (sample)

Two engineers and one designer in the first half of the year.
Interview loops: screening call, take-home exercise, team interview.`;

const PRIVATE = `Personal to-do list (sample)

- Review the Q3 product report before Friday
- Renew the conference badge
- Ask about the encryption section in the security overview`;

async function main() {
  await mongoose.connect(process.env.MONGO_URI);
  const tenant = await Tenant.findOne({ slug: 'acme' });
  if (!tenant) throw new Error('Tenant "acme" not found. Run `npm run seed` first.');
  const admin = await User.findOne({ tenantId: tenant._id, role: 'admin' });
  const manager = await User.findOne({ tenantId: tenant._id, role: 'manager' });
  const user = await User.findOne({ tenantId: tenant._id, role: 'user' });

  const old = await DocItem.find({ tenantId: tenant._id }).select('versions.fileId').lean();
  await removeFiles(old.flatMap((i) => (i.versions || []).map((v) => v.fileId)));
  await DocItem.deleteMany({ tenantId: tenant._id });
  await DocActivity.deleteMany({ tenantId: tenant._id });

  const people = new Map([admin, manager, user].map((u) => [String(u._id), u]));
  const days = (n) => new Date(Date.now() - n * 86400_000);
  const activity = [];
  const log = (doc, who, action, detail, at, versionNo) => activity.push({ tenantId: tenant._id, docId: doc._id, actor: { userId: who._id, name: who.name }, action, detail, versionNo, createdAt: at });

  async function version(no, fileName, bytes, who, at, note, restoredFrom) {
    const ext = fileName.split('.').pop();
    const stored = await storeBuffer(bytes, { fileName, ext, metadata: { tenantId: String(tenant._id), demo: true } });
    return { no, fileId: stored.fileId, size: stored.size, sha256: stored.sha256, mimeType: FILE_TYPES[ext].mimeType, ext, originalName: fileName, uploadedBy: who._id, uploadedAt: at, note, restoredFrom };
  }

  async function folder(name, owner, visibility, parent, extra = {}) {
    const doc = await DocItem.create({
      tenantId: tenant._id, kind: 'folder', name, ownerId: owner._id, visibility, demo: true,
      parentId: parent?._id ?? null, ancestors: parent ? [...parent.ancestors, parent._id] : [], updatedBy: owner._id, ...extra,
    });
    log(doc, owner, 'created', 'Created the folder', days(40));
    return doc;
  }

  async function file(name, fileName, bytes, owner, visibility, parent, extra = {}) {
    const at = extra.at || days(30);
    const doc = await DocItem.create({
      tenantId: tenant._id, kind: 'file', name, ownerId: owner._id, visibility, demo: true,
      parentId: parent?._id ?? null, ancestors: parent ? [...parent.ancestors, parent._id] : [],
      versions: extra.versions || [await version(1, fileName, bytes, owner, at)],
      description: extra.description || '', tags: extra.tags || [], contentText: extra.contentText,
      starredBy: extra.starredBy || [], updatedBy: owner._id, access: extra.access || [], projectIds: extra.projectIds || [],
      pages: extra.pages, thumbnail: extra.thumbnail, hasThumbnail: Boolean(extra.thumbnail),
    });
    // Text files are read here; PDFs get their preview image the first time an editor opens them.
    if (extra.contentText || extra.thumbnail) await DocItem.updateOne({ _id: doc._id }, { derivedVersion: doc.versions.at(-1).no });
    for (const v of doc.versions) log(doc, people.get(String(v.uploadedBy)) || owner, v.no === 1 ? 'created' : v.restoredFrom ? 'version_restored' : 'version_added', v.no === 1 ? `Uploaded ${v.originalName}` : v.note, v.uploadedAt, v.no);
    return doc;
  }

  const pdf = (n) => fs.readFile(path.join(publicDocs, n));

  // Company-wide reading: everyone can view.
  const company = await folder('Company', admin, 'view', null, { description: 'Policies and handbooks for everyone (sample).' });
  const policies = await folder('Policies', admin, 'view', company);
  await file('Employee Handbook 2026', 'employee-handbook.pdf', await pdf('employee-handbook.pdf'), admin, 'view', company, {
    pages: 6,
    description: 'How we work: working hours, time off, device security, benefits and who to contact with questions.',
    tags: ['hr', 'onboarding'], starredBy: [user._id, manager._id],
  });
  await file('Platform Security Overview', 'security-overview.pdf', await pdf('security-overview.pdf'), admin, 'view', policies, {
    pages: 4,
    description: 'The controls that protect tenant data: authentication, tenant isolation, role-based access and monitoring.',
    tags: ['security', 'compliance'],
  });
  const travel2 = await version(2, 'travel-policy.md', text(TRAVEL_V2), manager, days(35), 'Added receipts rule and premium economy');
  await file('Travel policy', 'travel-policy.md', null, admin, 'view', policies, {
    tags: ['policy', 'finance'],
    contentText: TRAVEL_V2,
    description: 'Four versions: version 3 was rolled back by restoring version 2.',
    versions: [
      await version(1, 'travel-policy.md', text(TRAVEL_V1), admin, days(60), undefined),
      travel2,
      await version(3, 'travel-policy.md', text(TRAVEL_V3), manager, days(12), 'Stricter booking window'),
      // A restore reuses the stored file of the version it restores.
      { ...travel2, no: 4, uploadedBy: admin._id, uploadedAt: days(5), note: 'Restored from version 2', restoredFrom: 2 },
    ],
  });
  const plan = floorPlan();
  await file('Office floor plan', 'office-floor-plan.png', plan, admin, 'view', company, { thumbnail: { data: plan, mimeType: 'image/png', version: 1 }, tags: ['office'], description: 'Meeting room, kitchen and quiet room (a drawn sample, not a real office).' });

  // Shared team space: everyone can add and edit.
  const team = await folder('Team workspace', manager, 'edit', null, { description: 'Anyone can add files here (sample).' });
  // Attached to the first two projects, if the main seed made any.
  const projects = await Project.find({ tenantId: tenant._id, deleted: false }).sort({ createdAt: 1 }).limit(2).select('_id').lean();
  await file('Quarterly Product Report – Q3', 'quarterly-report.pdf', await pdf('quarterly-report.pdf'), manager, 'edit', team, {
    pages: 3,
    projectIds: projects.map((p) => p._id),
    description: 'Workspace growth, feature adoption and the focus areas planned for next quarter.',
    tags: ['report', 'product'], starredBy: [admin._id],
  });
  await file('Team budgets 2026', 'team-budgets-2026.csv', text(BUDGET), manager, 'edit', team, { tags: ['finance'], contentText: BUDGET, at: days(8), projectIds: projects.slice(0, 1).map((p) => p._id) });
  await file('Kickoff meeting notes', 'kickoff-notes.txt', text(NOTES), user, 'edit', team, { tags: ['meeting'], contentText: NOTES, at: days(3) });

  // Private, but shared by name: the manager can edit; nobody else sees it.
  const leadership = await folder('Leadership', admin, 'private', null, {
    description: 'Shared with one manager by name (sample).',
    access: [{ userId: manager._id, role: 'editor', addedBy: admin._id, addedAt: days(20) }],
  });
  log(leadership, admin, 'shared', `Shared with ${manager.name} (can edit)`, days(20));
  await file('Hiring plan', 'hiring-plan.md', text(HIRING), admin, 'private', leadership, { contentText: HIRING, tags: ['hiring'], at: days(18) });

  // Private: only the owner sees these.
  const mine = await folder('My drafts', user, 'private', null);
  await file('Personal to-do list', 'todo.txt', text(PRIVATE), user, 'private', mine, { contentText: PRIVATE, at: days(1) });

  // In the trash (restorable for 30 days from when it was trashed).
  const trashed = await file('Old org chart', 'old-org-chart.txt', text('Org chart (sample, out of date)'), manager, 'view', team, { at: days(90) });
  await DocItem.updateOne({ _id: trashed._id }, { deleted: true, deletedAt: days(4), deletedBy: manager._id, trashBatch: 'seed-trash' });
  log(trashed, manager, 'trashed', 'Moved to the trash', days(4));

  await DocActivity.insertMany(activity);
  const count = await DocItem.countDocuments({ tenantId: tenant._id });
  console.log(`Seeded ${count} document library items for ${tenant.name}. PDF page counts and previews fill in the first time someone who can edit opens them.`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
