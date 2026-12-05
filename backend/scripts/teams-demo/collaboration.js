import crypto from 'node:crypto';
import CalendarEvent from '../../models/CalendarEvent.model.js';
import CalendarRsvp from '../../models/CalendarRsvp.model.js';
import Conversation from '../../models/Conversation.model.js';
import ConversationMember from '../../models/ConversationMember.model.js';
import DocActivity from '../../models/DocActivity.model.js';
import DocItem from '../../models/DocItem.model.js';
import Message from '../../models/Message.model.js';
import Notification from '../../models/Notification.model.js';
import Project from '../../models/Project.model.js';
import { TeamAdmission, TeamLink, TeamNotice, TeamPost, TeamTask } from '../../models/Team.model.js';
import { streams, streamSettings } from './scenario.js';

const conversations = {
  storefront: [
    ['mateo', 'Pilot stores can switch from delivery to pickup without restarting checkout. I need confirmation on the reservation expiry copy.'],
    ['mika', 'Use “Your pickup reservation ended” and keep the cart contents. The empty-state spec has the keyboard order.'],
    ['lia', 'The staging pass is green for single-store orders. Multi-store carts still need a recovery test after a payment decline.'],
    ['elena', 'Keep the next rollout at three pilot stores until the recovery case has evidence. I will cover the partner call.'],
  ],
  bridge: [
    ['enzo', 'Harbor East and Cedar Point are ready. Riverside is waiting for a clean stock-feed backfill before joining the pilot.'],
    ['sofia', 'I’ve removed Riverside from launch copy and marked the slide for partner review. The webinar can still use the pilot workflow.'],
    ['alma', 'Settlement samples match for both ready stores. I’ll add the variance evidence to the go/no-go notes.'],
    ['noemi', 'Tuesday’s council should decide whether Riverside moves to the next wave. Support needs the call before training begins.'],
  ],
  platform: [
    ['lina', 'Recovery stayed under fifteen minutes in the regional rehearsal. We still need an isolated queue replay with the carrier sandbox.'],
    ['owen', 'I moved the sandbox trial to the next maintenance window. The first retry is now in the incident runbook.'],
    ['priya', 'Hold partner-facing readiness sign-off until the replay can complete twice without duplicate events.'],
  ],
};

function resource(f, teamKey, record, kind, owner, day, extra = {}) {
  const entry = f.put(TeamLink, `${teamKey}:${kind}:${record._id}`, {
    teamId: f.team(teamKey)._id, targetId: record._id, kind, createdBy: f.user(owner)._id, ...extra,
  }, day, 11);
  f.audit(teamKey, owner, kind === 'event' ? 'meeting.scheduled' : 'resource.linked',
    entry._id, { kind, targetId: record._id, pinned: Boolean(extra.pinned) }, day, 11, kind !== 'event');
  return entry;
}

function post(f, key, suffix, actor, day, values) {
  const entry = f.put(TeamPost, `${key}:${suffix}`, {
    teamId: f.team(key)._id, createdBy: f.user(actor)._id, authorName: f.user(actor).name, ...values,
  }, day, 13);
  f.audit(key, actor, 'post.created', entry._id, { kind: entry.kind, title: entry.title }, day, 13);
  return entry;
}

function addDoc(f, key, owner, title, description, topics, day, share) {
  const text = [
    title.toUpperCase(),
    'Meridian Works | Fictional training workspace',
    '',
    'Purpose',
    description,
    '',
    'Evidence checklist',
    ...topics.slice(0, 5).map((topic) => `- ${topic}: attach a short decision and name the reviewer.`),
    '',
    'Escalation',
    'Record exceptions in the team discussion. Keep test evidence, owner names, and follow-up dates in the checklist.',
    'This file contains fictional operational information.',
  ].join('\n');
  return uploadDoc(f, key, owner, { suffix: 'handbook', title, description, text, day, share, ext: 'txt' });
}

function uploadDoc(f, key, owner, { suffix, title, description, text, day, share, ext }) {
  const author = f.user(owner);
  const project = f.data(Project, `${key}:current`);
  const docName = title.replace(/[^a-zA-Z0-9 ]/g, '').trim().toLowerCase().replaceAll(' ', '-');
  const fileName = `${docName}.${ext}`;
  const content = Buffer.from(text, 'utf8');
  const fileId = f.addBlob(`${key}:${suffix}`, { fileName, content, ext, ownerId: author._id, at: f.at(day, 10) });
  const doc = f.put(DocItem, `${key}:${suffix}`, {
    kind: 'file', name: title, description, ownerId: author._id, visibility: 'private',
    tags: ['meridian-demo', 'handoff', f.team(key).category.toLowerCase()], projectIds: [project._id],
    versions: [{
      no: 1, fileId, size: content.byteLength, ext, mimeType: ext === 'csv' ? 'text/csv' : 'text/plain', originalName: fileName,
      sha256: crypto.createHash('sha256').update(content).digest('hex'), uploadedAt: f.at(day, 10), uploadedBy: author._id,
    }], contentText: text, derivedVersion: 1, demo: true,
  }, day, 10);
  f.put(DocActivity, `${key}:${suffix}-created`, {
    docId: doc._id, actor: { userId: author._id, name: author.name },
    action: 'created', detail: 'Uploaded the workstream evidence checklist', versionNo: 1,
  }, day, 10);
  resource(f, key, doc, 'document', owner, day, {
    pinned: share, grantsDocumentView: share, ...(share && { documentGrantOwner: author._id }),
  });
  return doc;
}

function addMeeting(f, key, lead, assistant, title, description, doc, day, options = {}) {
  const past = day < 0;
  const start = f.at(day, 6);
  const scheduled = past ? day - 8 : -9;
  const recurrence = options.weekly ? {
    freq: 'weekly', interval: 1, byWeekday: [start.getUTCDay() || 7], end: { type: 'count', count: 5 },
  } : null;
  const event = f.put(CalendarEvent, `${key}:review`, {
    title, slug: `meridian-demo-${key}-review`, summary: description, teamId: f.team(key)._id,
    start, end: f.at(day, 6, 45), timeZone: 'Asia/Manila', status: 'published', visibility: 'private',
    organizer: { name: f.user(lead).name, email: f.user(lead).email },
    location: { name: options.room || 'Meridian HQ · Project room' },
    color: f.team(key).color, createdBy: f.user(lead)._id, recurrence,
    tags: ['meridian-demo', 'team-review'], capacity: key === 'testing' ? 1 : 12,
    attachments: [{ name: doc.name, documentId: doc._id }],
  }, scheduled, 10);
  resource(f, key, event, 'event', lead, scheduled, { pinned: key === 'bridge' });
  const rsvpChoices = key === 'testing' ? ['going', 'waitlist'] : ['going', 'maybe'];
  const attendees = [...new Map([lead, assistant].map((actor) => [String(f.user(actor)._id), actor])).values()];
  for (const [index, actor] of attendees.entries()) {
    f.put(CalendarRsvp, `${key}:${actor}`, {
      eventId: event._id, userId: f.user(actor)._id, status: rsvpChoices[index],
      occurrenceKey: recurrence ? start.toISOString().slice(0, 10) : null,
      queuedAt: f.at(past ? day - 5 : -4, 11, index * 15),
      note: index === 1 ? 'Please keep the decision notes with the project checklist.' : '',
    }, past ? day - 5 : -4, 11, index * 15);
  }
  return event;
}

function addConversation(f, key, owner, name, lines) {
  const last = lines.at(-1);
  const group = f.put(Conversation, key, {
    type: 'group', name, createdBy: f.user(owner)._id, seq: lines.length,
    lastMessageAt: f.at(-1, 9, lines.length - 1),
    lastMessage: { messageId: f.id(Message, `${key}:${lines.length}`), seq: lines.length, kind: 'text',
      senderId: f.user(last[0])._id, senderName: f.user(last[0]).name, preview: last[1],
    },
  }, -18);
  const members = new Map([owner, 'nia', ...lines.map(([actor]) => actor)]
    .map((actor) => [String(f.user(actor)._id), actor]));
  for (const [accountId, person] of members) {
    const isOwner = accountId === String(f.user(owner)._id);
    f.put(ConversationMember, `${key}:${person}`, {
      conversationId: group._id, userId: f.user(person)._id, role: isOwner ? 'admin' : 'member',
      joinedAt: f.at(-18), lastDeliveredSeq: lines.length, lastReadSeq: isOwner ? lines.length : 1,
    }, -18);
  }
  lines.forEach(([actor, text], index) => f.put(Message, `${key}:${index + 1}`, {
    conversationId: group._id, senderId: f.user(actor)._id, kind: 'text', text, seq: index + 1,
    ...(index === 1 && { replyToId: f.id(Message, `${key}:1`) }),
  }, -1, 9, index));
  resource(f, key, group, 'conversation', owner, -18, { pinned: key === 'bridge' });
}

export function addCollaboration(f) {
  for (const [key, name, , owner, lead, assistant, , title, description, topics] of streams) {
    const settings = streamSettings[key] || {};
    const date = settings.archived ? -53 : -11;
    const decision = post(f, key, 'announcement', owner, date, {
      kind: 'announcement', title: `${title} · decision and next steps`,
      body: `${description}\n\n${settings.wave === 'delayed' ? 'Review the blocked items before accepting any new scope. Escalate dated exceptions in the team thread.' :
        settings.archived ? 'The workstream is closed. The decision evidence and final checklist remain available with the archived team.' :
          `Use the evidence checklist for ${topics[0].toLowerCase()}. Capture any unresolved exceptions in the next review.`}`,
      pinned: true, mentions: [f.user(lead)._id],
    });
    post(f, key, 'note', lead, date + 2, {
      kind: 'note', title: `${name} handoff notes`,
      body: `Review ${topics[1].toLowerCase()} with ${f.user(assistant).name}. Keep the working checklist alongside the linked project, including the owner, evidence, and target review date.\n\nFor the next review, pull out anything carried over from the pilot and record the decision separately.`,
    });
    const topic = post(f, key, 'discussion', assistant, date + 4, {
      kind: 'discussion', title: `Review thread · ${topics[2]}`,
      body: `Before the next checkpoint, what evidence is still missing on ${topics[2].toLowerCase()}? Please reply with the affected release or retailer and the next owner.`,
    });
    post(f, key, 'reply-1', lead, date + 5, {
      kind: 'comment', parentId: topic._id, mentions: [f.user(assistant)._id],
      body: `The first pass is recorded. Follow up on ${topics[3].toLowerCase()} before marking the review complete.`,
    });
    post(f, key, 'reply-2', owner, date + 6, {
      kind: 'comment', parentId: topic._id, body: 'I’ve added this to the next decision review. Keep open exceptions in Work so the weekly report reflects the actual handoff.',
    });
    const restrictedDoc = key === 'purchasing';
    const handbook = addDoc(f, key, owner, `${name} evidence and handoff`, description, topics, date + 1, !restrictedDoc);
    if (conversations[key]) addConversation(f, key, owner, `${name} working group`, conversations[key]);
    if (!restrictedDoc && !settings.inactive) {
      const day = settings.archived ? -40 : key === 'bridge' ? 3 : key === 'storefront' ? 2 : 4 + streams.findIndex(([id]) => id === key) % 12;
      addMeeting(f, key, lead, assistant, `${name} decision review`, `Review ${topics[0].toLowerCase()} and confirm ownership of open items.`,
        handbook, day, { weekly: key === 'bridge' });
    }
    if (['storefront', 'bridge', 'testing', 'platform'].includes(key)) {
      notify(f, `${key}:announcement`, 'nia', key, lead, 'team_announcement', decision.title, 'A pinned team announcement is ready for review.',
        `/teams/${f.team(key)._id}?tab=collaboration&post=${decision._id}`, -11, { read: key === 'testing' });
    }
  }
  post(f, 'event-archive', 'closeout', 'maren', -23, {
    kind: 'note', title: 'Roadshow handoff and event follow-up',
    body: 'The event pack and intake process moved to the launch studio. Recover this archived team to review the original operating notes.',
  });
  f.put(TeamLink, 'bridge:checklist', {
    teamId: f.team('bridge')._id, kind: 'resource', title: 'Retail pickup pilot checklist',
    url: '/teams-demo/pilot-checklist.txt', pinned: true, createdBy: f.user('noemi')._id,
  }, -7);
  const key = 'storefront';
  const tasks = [...f.details.get(TeamTask.collection.name).rows.values()]
    .filter((task) => String(task.teamId) === String(f.team(key)._id) && !task.deletedAt);
  const csv = [['Task', 'Status', 'Priority', 'Due (UTC)'],
    ...tasks.map((task) => [task.title, task.status, task.priority, task.dueAt.toISOString().slice(0, 10)])]
    .map((line) => line.map((value) => `"${value.replaceAll('"', '""')}"`).join(',')).join('\n');
  uploadDoc(f, key, 'elena', {
    suffix: 'work-register', title: 'Storefront work register', description: 'A dated snapshot of task statuses and deadlines for the checkout review.',
    text: csv, day: -1, share: true, ext: 'csv',
  });
}

function notify(f, key, person, teamKey, actor, type, title, body, link, day, { read = false, eventId, queued = false } = {}) {
  const recipient = f.user(person);
  const team = f.team(teamKey);
  const dedupeKey = `teams:${team._id}:demo-${key}:${recipient._id}`;
  const row = f.put(Notification, key, {
    userId: recipient._id, type, title, body, link, dedupeKey, eventId,
    readAt: read ? f.at(day, 15) : null,
  }, day, 14);
  if (queued) f.put(TeamNotice, key, {
    teamId: team._id, actorId: f.user(actor)._id, recipients: [recipient._id],
    type, title, key: `demo-${key}`, link, attempts: 1, nextAttemptAt: f.at(day, 14), deliveredAt: f.at(day, 14, 1),
  }, day, 14);
  return row;
}

export function addInbox(f) {
  const inbox = [
    ['ren', 'enablement', 'enzo', 'invitation', 'pending', -2, 7, 'Join the partner readiness crew for pilot training and evidence review.'],
    ['mateo', 'search', 'amina', 'invitation', 'pending', -3, 6, 'Review the checkout redirects before the next crawl validation.'],
    ['mateo', 'lifecycle', 'maren', 'invitation', 'pending', -14, -5, 'Review client-side events for the first-week activation report.'],
    ['iris', 'testing', 'nolan', 'invitation', 'pending', -2, 9, 'Observe checkout accessibility certification as a guest reviewer.'],
    ['rowan', 'testing', 'nolan', 'invitation', 'accepted', -19, -12, 'Observe release evidence and bring questions from pilot stores.'],
    ['ren', 'bridge', 'ren', 'request', 'pending', -1, 27, 'I’m joining the implementation rotation and need the latest pilot decisions.'],
    ['mateo', 'platform', 'mateo', 'request', 'pending', -3, 23, 'Read failover decisions before updating storefront recovery states.'],
    ['ren', 'support', 'ren', 'request', 'declined', -22, -6, 'I requested seasonal access before my implementation rotation was confirmed.'],
    ['iris', 'help', 'imani', 'invitation', 'revoked', -19, -10, 'Review the help-center walkthrough for accessibility terminology.'],
  ];
  const pending = new Set();
  for (const [person, key, actor, kind, status, day, expires, note] of inbox) {
    const tag = `${key}:${person}`;
    const account = f.user(person);
    const subject = `${key}:${account._id}`;
    const membership = f.membership(key, account._id);
    const joined = membership && !membership.leftAt && (!membership.expiresAt || membership.expiresAt > f.at(0));
    if (status === 'pending') {
      if (joined || pending.has(subject)) continue;
      if (kind === 'request' && ['admin', 'superadmin'].includes(account.role)) continue;
      pending.add(subject);
    } else if (status === 'accepted' && !joined) continue;
    const resolved = status !== 'pending';
    const owner = f.team(key).ownerId;
    const record = f.put(TeamAdmission, tag, {
      teamId: f.team(key)._id, userId: f.user(person)._id, authorId: f.user(actor)._id,
      kind, status, note, expiresAt: f.at(expires, 17),
      ...(kind === 'invitation' && { proposedMember: ['iris', 'rowan'].includes(person) ? { role: 'guest', kind: person === 'iris' ? 'external' : 'guest' } : { role: 'member', kind: 'regular' } }),
      ...(resolved && { resolvedBy: status === 'accepted' ? f.user(person)._id : owner, updatedAt: f.at(day + 4) }),
    }, day);
    f.audit(key, actor, kind === 'request' ? 'membership.requested' : 'membership.invited', record._id,
      { userId: f.user(person)._id, kind }, day, 10, true);
    if (resolved) f.audit(key, status === 'accepted' ? person : key === 'support' ? 'noemi' : actor,
      `membership.${kind}.${status}`, record._id, { userId: f.user(person)._id }, day + 4, 10, true);
    if (kind === 'invitation') notify(f, `invite-${tag}`, person, key, actor, 'team_invitation', `Invitation to join ${f.team(key).name}`,
      note, '/teams/invitations', day, { read: resolved || expires < 0, queued: day > -6 });
  }
  const storefrontPath = `/teams/${f.team('storefront')._id}`;
  const bridgePath = `/teams/${f.team('bridge')._id}`;
  const designPath = `/teams/${f.team('system')._id}`;
  const handoff = f.data(TeamTask, 'storefront:current:3');
  const meeting = f.data(CalendarEvent, 'bridge:review');
  const thread = f.data(TeamPost, 'storefront:discussion');
  for (const [key, person, team, actor, type, title, body, path, day, read, eventId] of [
    ['checkout-handoff', 'mateo', 'storefront', 'elena', 'team_assignment', `Assigned to you: ${handoff.title}`, 'Coverage was reassigned. Record pickup failure signals before the release review.', `${storefrontPath}?tab=work`, -3, false],
    ['checkout-deadline', 'mateo', 'storefront', 'elena', 'team_reminder', 'Checkout release evidence is due', 'Bring approved tracking evidence to the next review.', `${storefrontPath}?tab=work`, -2, false],
    ['checkout-mention', 'tessa', 'storefront', 'elena', 'team_mention', 'You were mentioned in Storefront Experience', 'A cross-team review thread has a new reply.', `${storefrontPath}?tab=collaboration&post=${thread._id}`, -5, true],
    ['role-reviewer', 'samira', 'system', 'ava', 'team_membership', 'Your Design Systems role was updated', 'You can run accessibility reviews and open the team report.', `${designPath}?tab=settings`, -7, true],
    ['ops-transfer', 'quinn', 'enablement', 'noemi', 'team_membership', 'You joined Partner Enablement', 'The support lead accepted the open work. Review the partner pilot checklist.', `/teams/${f.team('enablement')._id}?tab=members`, -4, false],
    ['council-review', 'nia', 'bridge', 'enzo', 'team_meeting', 'Pickup Launch Council decision review', 'The pilot council will review regional exceptions and release evidence.', `/calendar?event=${meeting._id}`, -4, false, meeting._id],
    ['council-request', 'noemi', 'bridge', 'ren', 'team_invitation', 'New Pickup Launch Council membership request', `${f.user('ren').name} requested access to pilot decisions.`, `${bridgePath}?tab=members`, -1, false],
  ]) notify(f, key, person, team, actor, type, title, body, path, day, { read, eventId, queued: day > -6 });
}
