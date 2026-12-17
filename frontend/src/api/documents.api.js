import axios from 'axios';
import api from './axios.js';

const base = '/documents';

export const listItems = () => api.get(base);
export const getItem = (id) => api.get(`${base}/${id}`);
export const listRecent = () => api.get(`${base}/recent`);
export const searchContent = (q, signal) => api.get(`${base}/search`, { params: { q }, signal });
export const listActivity = (id) => api.get(`${base}/${id}/activity`);

export const createFolder = (data) => api.post(`${base}/folders`, data);
export const updateItem = (id, data) => api.put(`${base}/${id}`, data);
export const copyItem = (id, data = {}) => api.post(`${base}/${id}/copy`, data);
export const setDerived = (id, data) => api.put(`${base}/${id}/derived`, data, { timeout: 30000 });
export const star = (id, starred) => (starred ? api.put(`${base}/${id}/star`) : api.delete(`${base}/${id}/star`));

export const trashItem = (id) => api.delete(`${base}/${id}`);
export const listTrash = () => api.get(`${base}/trash`);
export const restoreItem = (id) => api.post(`${base}/${id}/restore`);
export const purgeItem = (id) => api.delete(`${base}/${id}/purge`);
export const emptyTrash = () => api.delete(`${base}/trash`);

export const restoreVersion = (id, no) => api.post(`${base}/${id}/versions/${no}/restore`);
export const deleteVersion = (id, no) => api.delete(`${base}/${id}/versions/${no}`);

/** Streams the file itself as the request body; details go in the query string. */
function sendFile(path, file, params, { onProgress, signal } = {}) {
  return api.post(path, file, {
    params: { fileName: file.name, ...params },
    headers: { 'Content-Type': 'application/octet-stream' },
    timeout: 0,
    signal,
    onUploadProgress: (e) => onProgress?.(e.total ? e.loaded / e.total : null),
  });
}
export const uploadFile = (file, params, opts) => sendFile(`${base}/files`, file, params, opts);
export const uploadVersion = (id, file, params, opts) => sendFile(`${base}/${id}/versions`, file, params, opts);

/** The bytes of a file (current version unless `version`), as a Blob. */
export const fetchContent = (id, { version, download, signal } = {}) =>
  api.get(`${base}/${id}/content`, { params: { version, download: download ? 1 : undefined }, responseType: 'blob', timeout: 120000, signal });
export const fetchThumbnail = (id, signal) => api.get(`${base}/${id}/thumbnail`, { responseType: 'blob', signal });

// Sharing with people, links for anyone, projects and events
export const listMembers = () => api.get(`${base}/members`);
export const setAccess = (id, entries) => api.put(`${base}/${id}/access`, { entries });
export const listLinks = (id) => api.get(`${base}/${id}/links`);
export const createLink = (id, data) => api.post(`${base}/${id}/links`, data);
export const revokeLink = (id, linkId) => api.delete(`${base}/${id}/links/${linkId}`);
export const usedIn = (id) => api.get(`${base}/${id}/used-in`);
export const linkProject = (id, projectId) => api.put(`${base}/${id}/projects/${projectId}`);
export const unlinkProject = (id, projectId) => api.delete(`${base}/${id}/projects/${projectId}`);
export const linkClient = (id, clientId) => api.put(`${base}/${id}/clients/${clientId}`);
export const unlinkClient = (id, clientId) => api.delete(`${base}/${id}/clients/${clientId}`);
export const forProject = (projectId) => api.get(`${base}/for-project/${projectId}`);

// A link for anyone: no sign-in, so not through the app's client (which sends a 401 to the login page).
const open = axios.create({ baseURL: import.meta.env.VITE_API_URL || '/api', timeout: 120000 });
export const getSharedFile = (token) => open.get(`/share/${token}`);
export const fetchSharedContent = (token, password, download) =>
  open.post(`/share/${token}/content`, { password: password || undefined }, { params: { download: download ? 1 : undefined }, responseType: 'blob' });

export { errorMessage } from './calendar.api.js';
