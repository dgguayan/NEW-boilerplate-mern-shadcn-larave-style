import * as docs from '../services/documents.service.js';
import * as sharing from '../services/documents-sharing.service.js';
import * as apiResponse from '../utils/apiResponse.js';
import { audit } from '../utils/audit.js';
import { uploadQuery } from '../validators/documents.validators.js';

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    next(err);
  }
};

const log = (req, action, summary, item, metadata) =>
  audit(req, { action: `document.${action}`, category: 'document', summary, target: item && { type: item.kind || 'file', id: item.id || item._id, label: item.name }, metadata });

function uploadMeta(req) {
  const { value, error } = uploadQuery.validate(req.query, { stripUnknown: true });
  if (error) throw Object.assign(new Error(error.details[0].message.replace(/"/g, "'")), { status: 422 });
  return {
    ...value,
    parentId: value.parentId || null,
    tags: value.tags ? value.tags.split(',') : [],
    size: Number(req.headers['content-length']) || 0,
  };
}

export const list = handle(async (req, res) => apiResponse.success(res, await docs.listItems({ user: req.user })));
export const get = handle(async (req, res) => apiResponse.success(res, { item: await docs.getItem({ user: req.user, id: req.params.id }) }));
export const recent = handle(async (req, res) => apiResponse.success(res, { recent: await docs.listRecent({ user: req.user }) }));
export const search = handle(async (req, res) => apiResponse.success(res, { results: await docs.searchContent({ user: req.user, q: req.query.q }) }));
export const activity = handle(async (req, res) => apiResponse.success(res, { activity: await docs.listActivity({ user: req.user, id: req.params.id }) }));

export const createFolder = handle(async (req, res) => {
  const item = await docs.createFolder({ user: req.user, data: req.body });
  log(req, 'folder_created', `Created the folder “${item.name}”`, item);
  return apiResponse.created(res, { item }, 'Folder created');
});

export const upload = handle(async (req, res) => {
  const item = await docs.uploadFile({ user: req.user, stream: req, meta: uploadMeta(req) });
  log(req, 'uploaded', `Uploaded “${item.name}” (${item.file.label})`, item, { size: item.size });
  return apiResponse.created(res, { item }, 'Uploaded');
});

export const addVersion = handle(async (req, res) => {
  const item = await docs.addVersion({ user: req.user, id: req.params.id, stream: req, meta: uploadMeta(req) });
  log(req, 'version_added', `Uploaded version ${item.file.no} of “${item.name}”`, item);
  return apiResponse.created(res, { item }, `Version ${item.file.no} uploaded`);
});

export const restoreVersion = handle(async (req, res) => {
  const item = await docs.restoreVersion({ user: req.user, id: req.params.id, no: req.params.no });
  log(req, 'version_restored', `Restored version ${item.file.restoredFrom} of “${item.name}”`, item);
  return apiResponse.success(res, { item }, `Version ${item.file.restoredFrom} restored`);
});

export const deleteVersion = handle(async (req, res) => {
  const item = await docs.deleteVersion({ user: req.user, id: req.params.id, no: req.params.no });
  log(req, 'version_deleted', `Deleted version ${req.params.no} of “${item.name}”`, item);
  return apiResponse.success(res, { item }, 'Version deleted');
});

export const update = handle(async (req, res) => {
  const { item, changes } = await docs.updateItem({ user: req.user, id: req.params.id, data: req.body });
  if (changes.includes('visibility_changed')) log(req, 'visibility_changed', `Changed who can see “${item.name}” to ${item.visibility}`, item, { visibility: item.visibility });
  if (changes.includes('moved')) log(req, 'moved', `Moved “${item.name}”`, item);
  return apiResponse.success(res, { item }, 'Saved');
});

export const copy = handle(async (req, res) => {
  const item = await docs.copyItem({ user: req.user, id: req.params.id, data: req.body });
  return apiResponse.created(res, { item }, 'Copy made');
});

export const setDerived = handle(async (req, res) => apiResponse.success(res, await docs.setDerived({ user: req.user, id: req.params.id, data: req.body })));
export const star = handle(async (req, res) => apiResponse.success(res, await docs.setStar({ user: req.user, id: req.params.id, starred: true })));
export const unstar = handle(async (req, res) => apiResponse.success(res, await docs.setStar({ user: req.user, id: req.params.id, starred: false })));

const disposition = (type, name) =>
  `${type}; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

export const content = handle(async (req, res) => {
  const download = req.query.download === '1';
  const { stream, version, fileName } = await docs.openContent({ user: req.user, id: req.params.id, version: req.query.version, download });
  const textual = version.mimeType.startsWith('text/') || version.mimeType === 'application/json';
  res.set({
    // Our own type, never the uploader's; text is always shown as plain text.
    'Content-Type': textual ? `${version.mimeType === 'application/json' ? 'application/json' : 'text/plain'}; charset=utf-8` : version.mimeType,
    'Content-Length': String(version.size),
    'Content-Disposition': disposition(download ? 'attachment' : 'inline', fileName),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
  });
  stream.on('error', (err) => (res.headersSent ? res.destroy(err) : res.status(404).json({ success: false, message: 'The file is missing from storage.' })));
  stream.pipe(res);
});

export const thumbnail = handle(async (req, res) => {
  const thumb = await docs.openThumbnail({ user: req.user, id: req.params.id });
  res.set({ 'Content-Type': thumb.mimeType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400' });
  res.send(thumb.data);
});

export const trash = handle(async (req, res) => {
  const result = await docs.trashItem({ user: req.user, id: req.params.id });
  log(req, 'trashed', `Moved “${result.name}” to the trash${result.contained ? ` with ${result.contained} item(s) inside` : ''}`, result);
  return apiResponse.success(res, result, 'Moved to the trash');
});

export const listTrash = handle(async (req, res) => apiResponse.success(res, { items: await docs.listTrash({ user: req.user }), days: docs.TRASH_DAYS }));

export const restore = handle(async (req, res) => {
  const result = await docs.restoreItem({ user: req.user, id: req.params.id });
  log(req, 'restored', `Restored “${result.name}” from the trash`, result);
  return apiResponse.success(res, result, 'Restored');
});

export const purge = handle(async (req, res) => {
  const result = await docs.purgeItem({ user: req.user, id: req.params.id });
  log(req, 'purged', `Deleted “${result.name}” for good`, result);
  return apiResponse.success(res, result, 'Deleted for good');
});

export const emptyTrash = handle(async (req, res) => {
  const count = await docs.emptyTrash({ user: req.user });
  if (count) log(req, 'trash_emptied', `Emptied the document trash (${count} item${count === 1 ? '' : 's'})`);
  return apiResponse.success(res, { count }, 'Trash emptied');
});

/* Sharing */

export const members = handle(async (req, res) => apiResponse.success(res, { members: await sharing.listMembers({ user: req.user }) }));

export const setAccess = handle(async (req, res) => {
  const item = await sharing.setAccess({ user: req.user, id: req.params.id, entries: req.body.entries });
  log(req, 'shared', `Changed who “${item.name}” is shared with (${item.sharedWith.length} ${item.sharedWith.length === 1 ? 'person' : 'people'})`, item, {
    people: item.sharedWith.map((p) => ({ id: p.id, role: p.role })),
  });
  return apiResponse.success(res, { item }, 'Sharing saved');
});

export const listLinks = handle(async (req, res) => apiResponse.success(res, { links: await sharing.listLinks({ user: req.user, id: req.params.id }) }));

export const createLink = handle(async (req, res) => {
  const { item, link } = await sharing.createLink({ user: req.user, id: req.params.id, data: req.body });
  log(req, 'link_created', `Made a link for anyone to “${item.name}”, valid ${req.body.days} day(s)${req.body.password ? ', with a password' : ''}`, { id: item._id, name: item.name });
  return apiResponse.created(res, { link }, 'Link created');
});

export const revokeLink = handle(async (req, res) => {
  const { item } = await sharing.revokeLink({ user: req.user, id: req.params.id, linkId: req.params.linkId });
  log(req, 'link_revoked', `Turned off a link to “${item.name}”`, { id: item._id, name: item.name });
  return apiResponse.success(res, {}, 'Link turned off');
});

export const linkProject = handle(async (req, res) => {
  const { item, project } = await sharing.linkProject({ user: req.user, id: req.params.id, projectId: req.params.projectId });
  return apiResponse.success(res, { item }, `Attached to ${project.title}`);
});

export const unlinkProject = handle(async (req, res) => {
  const { item, project } = await sharing.unlinkProject({ user: req.user, id: req.params.id, projectId: req.params.projectId });
  return apiResponse.success(res, { item }, `Removed from ${project.title}`);
});

export const linkClient = handle(async (req, res) => {
  const { item, client } = await sharing.linkClient({ user: req.user, id: req.params.id, clientId: req.params.clientId });
  return apiResponse.success(res, { item }, `Attached to ${client.name}`);
});

export const unlinkClient = handle(async (req, res) => {
  const { item, client } = await sharing.unlinkClient({ user: req.user, id: req.params.id, clientId: req.params.clientId });
  return apiResponse.success(res, { item }, `Removed from ${client.name}`);
});

export const forProject = handle(async (req, res) => apiResponse.success(res, await sharing.listForProject({ user: req.user, projectId: req.params.projectId })));
export const usedIn = handle(async (req, res) => apiResponse.success(res, await sharing.usedIn({ user: req.user, id: req.params.id })));

/* Links for anyone (no sign-in) */

export const publicMeta = handle(async (req, res) => apiResponse.success(res, { file: await sharing.publicMeta(req.params.token) }));

export const publicContent = handle(async (req, res) => {
  const { stream, version, fileName } = await sharing.publicContent(req.params.token, req.body?.password);
  const textual = version.mimeType.startsWith('text/') || version.mimeType === 'application/json';
  res.set({
    'Content-Type': textual ? 'text/plain; charset=utf-8' : version.mimeType,
    'Content-Length': String(version.size),
    'Content-Disposition': disposition(req.query.download === '1' ? 'attachment' : 'inline', fileName),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
  });
  stream.on('error', (err) => (res.headersSent ? res.destroy(err) : res.status(404).json({ success: false, message: 'The file is missing from storage.' })));
  stream.pipe(res);
});
