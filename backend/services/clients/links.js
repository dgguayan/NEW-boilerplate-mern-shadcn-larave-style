import Project from '../../models/Project.model.js';
import CalendarEvent from '../../models/CalendarEvent.model.js';
import { accessFilter } from '../calendar.service.js';
import { listItems } from '../documents.service.js';
import { loadClient } from './access.js';

const DAY = 86_400_000;
const RECENT_DAYS = 90;
const EVENT_LIMIT = 50;

// People with the "user" role only see the projects they created (as in the projects module).
const projectScope = (user) => ({ tenantId: user.tenantId, deleted: false, ...(user.role === 'user' && { createdBy: user.userId }) });

export async function clientProjects({ user, id }) {
  const client = await loadClient(user, id);
  const items = await Project.find({ ...projectScope(user), clientId: client._id })
    .select('title code status priority startDate dueDate completedAt budget spent')
    .sort({ createdAt: -1 }).lean();
  return { items };
}

// Reuses the documents module's visibility rules: only what this person can see in the library.
export async function clientDocuments({ user, id }) {
  const client = await loadClient(user, id);
  const { items } = await listItems({ user });
  return { items: items.filter((item) => item.clientIds.includes(String(client._id))) };
}

export async function clientEvents({ user, id, now = new Date() }) {
  const client = await loadClient(user, id);
  const visible = { ...(await accessFilter(user)), clientId: client._id };
  const pick = 'title start end allDay status location categoryId';
  const [upcoming, recent] = await Promise.all([
    CalendarEvent.find({ ...visible, start: { $gte: now } }).select(pick).sort({ start: 1 }).limit(EVENT_LIMIT).lean(),
    CalendarEvent.find({ ...visible, start: { $lt: now, $gte: new Date(+now - RECENT_DAYS * DAY) } }).select(pick).sort({ start: -1 }).limit(EVENT_LIMIT).lean(),
  ]);
  return { upcoming, recent };
}

// Late: past its due date and not completed. Archived projects don't count either way.
export async function projectCounts(tenantId, clientIds, now = new Date(), { maxTimeMS } = {}) {
  const query = Project.find({ tenantId, deleted: false, status: { $ne: 'archived' }, clientId: { $in: clientIds } })
    .select('clientId dueDate completedAt').lean();
  const rows = await (maxTimeMS ? query.maxTimeMS(maxTimeMS) : query);
  const counts = new Map(clientIds.map((id) => [String(id), { onTrack: 0, late: 0 }]));
  for (const p of rows) {
    const c = counts.get(String(p.clientId));
    if (!p.completedAt && p.dueDate && new Date(p.dueDate) < now) c.late += 1;
    else c.onTrack += 1;
  }
  return counts;
}
