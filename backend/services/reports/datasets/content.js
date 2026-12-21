import DocItem from '../../../models/DocItem.model.js';
import DocActivity, { DOC_ACTIONS } from '../../../models/DocActivity.model.js';
import DocShareLink from '../../../models/DocShareLink.model.js';
import Conversation from '../../../models/Conversation.model.js';
import Message from '../../../models/Message.model.js';
import MessageReport, { REPORT_REASONS } from '../../../models/MessageReport.model.js';
import AuditLog, { LOG_CATEGORIES } from '../../../models/AuditLog.model.js';
import { accessContext, canView } from '../../documents.service.js';
import { register } from '../catalog.js';
import { datesOf, drillPath, NONE, pickFrom } from '../drill.js';
import { aggregate, MAX_TIME_MS, TEXT_KEY, TIMEOUT_MESSAGE } from '../engine.js';
import { fail, labels, oid } from './shared.js';

const ADMINS = ['admin', 'superadmin'];
const HEX_ID = /^[0-9a-f]{24}$/i;

// ---- Documents the viewer may open ----
// Access is judged by the library's own canView; the aggregation only ever sees the ids it allows.
// One query asks for it several times (cells, totals, previous period), so it is kept for a moment.
const VISIBLE_TTL = 5000;
const visibleCache = new WeakMap();

async function loadVisible(user) {
  let ctx;
  let items;
  try {
    ctx = await accessContext(user);
    items = await DocItem.find({ tenantId: user.tenantId, deleted: false })
      .select('kind ownerId visibility access ancestors parentId').maxTimeMS(MAX_TIME_MS).lean();
  } catch (err) {
    if (err?.code === 50 || err?.codeName === 'MaxTimeMSExpired') throw fail(TIMEOUT_MESSAGE);
    throw err;
  }
  const visible = items.filter((item) => canView(item, ctx));
  return { files: visible.filter((i) => i.kind === 'file').map((i) => i._id), all: visible.map((i) => i._id), folders: [...ctx.view].map(oid) };
}

export function visibleDocs(user) {
  const hit = visibleCache.get(user);
  if (hit && Date.now() - hit.at < VISIBLE_TTL) return hit.value;
  const value = loadVisible(user);
  visibleCache.set(user, { at: Date.now(), value });
  value.catch(() => visibleCache.delete(user));
  return value;
}

// Type groups by the extension of the current version.
const TYPE_GROUPS = {
  document: ['docx', 'doc', 'txt', 'md', 'rtf'],
  spreadsheet: ['xlsx', 'xls', 'csv'],
  presentation: ['pptx', 'ppt'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'],
  pdf: ['pdf'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz'],
};
const currentExt = { $toLower: { $ifNull: [{ $arrayElemAt: ['$versions.ext', -1] }, ''] } };
const typeOfExt = {
  $switch: {
    branches: Object.entries(TYPE_GROUPS).map(([type, exts]) => ({ case: { $in: ['$_ext', exts] }, then: type })),
    default: 'other',
  },
};

register({
  key: 'documents',
  label: 'Documents',
  module: 'documents',
  kind: 'dataset',
  source: async (user) => {
    const { files, folders } = await visibleDocs(user);
    return {
      model: DocItem,
      match: { tenantId: user.tenantId, kind: 'file', deleted: false, _id: { $in: files } },
      pre: [{
        $addFields: {
          _ext: currentExt,
          bytes: { $ifNull: [{ $arrayElemAt: ['$versions.size', -1] }, 0] },
          // A folder the viewer cannot open is not named: its files group as "Shared with you".
          folderKey: {
            $cond: [
              { $in: [{ $ifNull: ['$parentId', null] }, folders] },
              '$parentId',
              { $cond: [{ $eq: [{ $ifNull: ['$parentId', null] }, null] }, null, `${TEXT_KEY}Shared with you`] },
            ],
          },
        },
      }, { $addFields: { fileType: typeOfExt } }],
    };
  },
  earlyDate: { createdAt: 'createdAt' },
  dateFields: ['createdAt'],
  defaultDateField: 'createdAt',
  dimensions: {
    type: { label: 'Type', kind: 'enum', path: 'fileType', labels: labels([...Object.keys(TYPE_GROUPS), 'other']) },
    folder: { label: 'Folder', kind: 'ref', path: 'folderKey', ref: 'DocItem', nullLabel: 'Library root' },
    owner: { label: 'Owner', kind: 'ref', path: 'ownerId', ref: 'User' },
  },
  measures: {
    count: { label: 'Files', op: 'count', format: 'number' },
    bytes: { label: 'Size', op: 'sum', path: 'bytes', format: 'bytes' },
  },
  filters: ['type', 'folder', 'owner'],
  drill: (keys, query = {}) => {
    const pick = pickFrom(keys, query);
    const folder = pick('folder');
    const known = HEX_ID.test(String(folder ?? ''));
    return drillPath('/documents', {
      // A report counts files, never folders.
      files: 1, type: pick('type'), ownerId: pick('owner'), ...(known && { folder }),
      ...datesOf({ createdAt: 'created' }, 'createdAt', keys, query),
      // The page lists the library root and files shared from a folder the reader can't open together.
    }, [folder && !known && 'folder']);
  },
});

register({
  key: 'docActivity',
  label: 'Document activity',
  module: 'documents',
  kind: 'dataset',
  source: async (user) => {
    const { all } = await visibleDocs(user);
    return { model: DocActivity, match: { tenantId: user.tenantId, docId: { $in: all } } };
  },
  earlyDate: { createdAt: 'createdAt' },
  dateFields: ['createdAt'],
  defaultDateField: 'createdAt',
  dimensions: {
    action: { label: 'Action', kind: 'enum', path: 'action', labels: labels(DOC_ACTIONS) },
    doc: { label: 'Document', kind: 'ref', path: 'docId', ref: 'DocItem' },
  },
  measures: { count: { label: 'Events', op: 'count', format: 'number' } },
  filters: ['action', 'doc'],
  drill: (keys, query = {}) => {
    const doc = String(pickFrom(keys, query)('doc') ?? '');
    return drillPath('/documents', { doc: HEX_ID.test(doc) ? doc : null }, ['activity']);
  },
});

// ---- docShares: public links on documents the viewer may open, as they stand now ----
const LINK_STATES = [['active', 'Active'], ['expired', 'Expired'], ['revoked', 'Revoked']];

register({
  key: 'docShares',
  label: 'Document links',
  module: 'documents',
  kind: 'special',
  dateFields: [],
  filters: [],
  run: async ({ user, now }) => {
    const { files } = await visibleDocs(user);
    const rows = await aggregate(DocShareLink, [
      { $match: { tenantId: oid(user.tenantId), docId: { $in: files } } },
      { $group: { _id: { $cond: [{ $ne: [{ $ifNull: ['$revokedAt', null] }, null] }, 'revoked', { $cond: [{ $gt: ['$expiresAt', now] }, 'active', 'expired'] }] }, n: { $sum: 1 } } },
    ]);
    const counts = Object.fromEntries(rows.map((r) => [r._id, r.n]));
    const out = LINK_STATES.map(([key, label]) => ({ key, label, value: counts[key] || 0, count: counts[key] || 0, drill: drillPath('/documents', {}, ['linkStatus']) }));
    return { rows: out, drills: { active: out[0].drill }, totals: { value: out.reduce((n, r) => n + r.count, 0), active: counts.active || 0, expired: counts.expired || 0, revoked: counts.revoked || 0 }, meta: {} };
  },
});

// ---- messages: counts only, admins only, no text and no per-person field anywhere ----
register({
  key: 'messages',
  label: 'Messages',
  module: 'messaging',
  kind: 'dataset',
  roles: ADMINS,
  // The conversation type is only worked out when the report groups or filters by it. Group chats are
  // few, so their ids are read once and every other conversation is direct (no per-message join).
  source: async (user, { dims = [], filters = {} } = {}) => {
    const byType = dims.includes('conversationType') || filters.conversationType;
    let groupIds = [];
    if (byType) {
      try {
        groupIds = (await Conversation.find({ tenantId: user.tenantId, type: 'group' }).select('_id').maxTimeMS(MAX_TIME_MS).lean()).map((c) => c._id);
      } catch (err) {
        if (err?.code === 50 || err?.codeName === 'MaxTimeMSExpired') throw fail(TIMEOUT_MESSAGE);
        throw err;
      }
    }
    return {
      model: Message,
      // Join notices and the like are not messages anyone wrote.
      match: { tenantId: user.tenantId, kind: 'text' },
      pre: byType ? [{ $addFields: { conversationType: { $cond: [{ $in: ['$conversationId', groupIds] }, 'group', 'direct'] } } }] : [],
    };
  },
  earlyDate: { createdAt: 'createdAt' },
  dateFields: ['createdAt'],
  defaultDateField: 'createdAt',
  dimensions: {
    conversationType: { label: 'Conversation type', kind: 'enum', path: 'conversationType', labels: labels(['direct', 'group', 'channel']) },
  },
  measures: {
    count: { label: 'Messages', op: 'count', format: 'number' },
    activeConversations: { label: 'Active conversations', op: 'distinct', path: 'conversationId', format: 'number' },
  },
  filters: ['conversationType'],
});

register({
  key: 'messageReports',
  label: 'Message reports',
  module: 'messaging',
  kind: 'dataset',
  roles: ADMINS,
  source: async (user) => ({ model: MessageReport, match: { tenantId: user.tenantId } }),
  earlyDate: { createdAt: 'createdAt' },
  dateFields: ['createdAt'],
  defaultDateField: 'createdAt',
  dimensions: {
    status: { label: 'Status', kind: 'enum', path: 'status', labels: labels(['open', 'dismissed', 'removed']) },
    reason: { label: 'Reason', kind: 'enum', path: 'reason', labels: labels(REPORT_REASONS) },
  },
  measures: { count: { label: 'Reports', op: 'count', format: 'number' } },
  filters: ['status', 'reason'],
  drill: (keys, query = {}) => {
    const pick = pickFrom(keys, query);
    return drillPath('/message-reports', { status: pick('status'), reason: pick('reason'), ...datesOf({ createdAt: '' }, 'createdAt', keys, query) });
  },
});

// ---- audit trail ----
register({
  key: 'audit',
  label: 'Audit trail',
  module: 'activity',
  kind: 'dataset',
  roles: ADMINS,
  source: async (user) => ({ model: AuditLog, match: { tenantId: user.tenantId } }),
  earlyDate: { createdAt: 'createdAt' },
  dateFields: ['createdAt'],
  defaultDateField: 'createdAt',
  dimensions: {
    category: { label: 'Category', kind: 'enum', path: 'category', labels: labels(LOG_CATEGORIES) },
    status: { label: 'Status', kind: 'enum', path: 'status', labels: labels(['success', 'failure']) },
    user: { label: 'User', kind: 'ref', path: 'actor.userId', ref: 'User' },
  },
  measures: { count: { label: 'Events', op: 'count', format: 'number' } },
  filters: ['category', 'status', 'user'],
  drill: (keys, query = {}) => {
    const pick = pickFrom(keys, query);
    const user = pick('user');
    return drillPath('/audit-trail', {
      category: pick('category'), status: pick('status'), ...(user !== NONE && { user }), ...datesOf({ createdAt: '' }, 'createdAt', keys, query),
    }, [user === NONE && 'user']);
  },
});
