import { randomUUID } from 'node:crypto';
import User from '../../models/User.model.js';
import { Team, TeamMember, TeamNotice, TeamPreference } from '../../models/Team.model.js';
import { notify, quietly } from '../notification.service.js';
import { allowedTeamRecipients, capabilities, currentMember, sameId, scope } from './access.js';

export async function teamNotice({ user, teamId, recipients, type, title, preference, key, link = `/teams/${teamId}` }) {
  const candidates = recipients.filter((id) => !sameId(id, user.userId));
  if (!candidates.length) return 0;
  const ids = await User.find({ tenantId: user.tenantId, _id: { $in: candidates }, isActive: true }).distinct('_id');
  const muted = preference && ids.length
    ? await TeamPreference.find({ ...scope(user, teamId), userId: { $in: ids }, [preference]: false }).distinct('userId')
    : [];
  const excluded = new Set(muted.map(String));
  return notify(user.tenantId, ids.filter((id) => !excluded.has(String(id))).map((userId) => ({
    userId, type, title: title.slice(0, 200), link, dedupeKey: `teams:${teamId}:${key}:${userId}`,
  })));
}

export async function queueNotices(user, notices, session) {
  if (!notices.length) return [];
  const jobs = await TeamNotice.insertMany(notices.map((notice) => ({
    ...notice, actorId: user.userId, tenantId: user.tenantId,
  })), { session });
  return jobs.map((job) => job._id);
}

async function deliver(job) {
  const { tenantId, actorId, teamId, audience, exclude, recipients, permission } = job;
  const user = { tenantId, userId: actorId };
  const send = (people) => teamNotice({ ...job, user, recipients: people });
  if (!audience) {
    if (permission) {
      const allowed = await allowedTeamRecipients(tenantId, teamId, recipients, permission);
      await send(recipients.filter((id) => allowed.has(String(id))));
    } else await send(recipients);
    return;
  }
  const team = await Team.findOne({ tenantId, _id: teamId, deletedAt: null }).lean();
  if (!team) return;
  const ignored = new Set(exclude.map(String));
  const cursor = TeamMember.find({ ...scope(user, teamId), ...currentMember() }).select('userId role kind allow deny').lean().cursor({ batchSize: 100 });
  let people = audience === 'approvers' ? [team.ownerId] : [];
  for await (const member of cursor) {
    if (ignored.has(String(member.userId))) continue;
    const access = capabilities({ userId: member.userId, role: 'user' }, team, member);
    if (audience === 'approvers' && (!access.approve || sameId(member.userId, team.ownerId))) continue;
    if (audience === 'members' && !access[permission || 'viewCollaboration']) continue;
    people.push(member.userId);
    if (people.length === 100) {
      await send(people);
      people = [];
    }
  }
  await send(people);
}

async function dispatch(id) {
  const now = new Date();
  const lease = randomUUID();
  const job = await TeamNotice.findOneAndUpdate({
    ...(id && { _id: id }), deliveredAt: null, nextAttemptAt: { $lte: now },
  }, { $set: { lease, nextAttemptAt: new Date(+now + 5 * 60_000) }, $inc: { attempts: 1 } },
  { sort: { nextAttemptAt: 1, _id: 1 }, new: true }).lean();
  if (!job) return false;
  const ownsLease = { _id: job._id, lease };
  try {
    await deliver(job);
    await TeamNotice.updateOne(ownsLease, { $set: { deliveredAt: new Date() }, $unset: { lease: 1 } });
  } catch (error) {
    const delay = Math.min(60, 2 ** Math.min(job.attempts, 6)) * 60_000;
    await TeamNotice.updateOne(ownsLease, { $set: { nextAttemptAt: new Date(Date.now() + delay) }, $unset: { lease: 1 } });
    throw error;
  }
  return true;
}

export const deliverNotice = (id) => quietly('team delivery', () => dispatch(id));

export function startTeamDelivery() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (let i = 0; i < 30; i += 1) if (!await deliverNotice()) break;
    } finally {
      running = false;
    }
  };
  tick();
  const timer = setInterval(tick, 30_000);
  timer.unref();
  return () => clearInterval(timer);
}
