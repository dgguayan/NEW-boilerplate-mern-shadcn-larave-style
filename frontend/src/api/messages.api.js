import api from './axios.js';

const base = '/messaging';

/** Where the API lives; file links and the live connection are built from it. */
export const API_BASE = import.meta.env.VITE_API_URL || '/api';

export const listConversations = () => api.get(`${base}/conversations`);
export const getConversation = (id) => api.get(`${base}/conversations/${id}`);
export const openDirect = (userId) => api.post(`${base}/conversations`, { type: 'direct', userId });
export const createGroup = (name, memberIds) => api.post(`${base}/conversations`, { type: 'group', name, memberIds });
export const renameGroup = (id, name) => api.put(`${base}/conversations/${id}`, { name });
export const updateSettings = (id, settings) => api.put(`${base}/conversations/${id}/settings`, settings);
export const clearConversation = (id) => api.post(`${base}/conversations/${id}/clear`);
export const removeFromList = (id) => api.delete(`${base}/conversations/${id}`);
export const leaveGroup = (id) => api.post(`${base}/conversations/${id}/leave`);
export const addMembers = (id, userIds) => api.post(`${base}/conversations/${id}/members`, { userIds });
export const removeMember = (id, userId) => api.delete(`${base}/conversations/${id}/members/${userId}`);
export const setMemberRole = (id, userId, role) => api.put(`${base}/conversations/${id}/members/${userId}`, { role });
export const removeGroupPhoto = (id) => api.delete(`${base}/conversations/${id}/photo`);

export const listMessages = (id, params) => api.get(`${base}/conversations/${id}/messages`, { params });
export const sendMessage = (id, body) => api.post(`${base}/conversations/${id}/messages`, body, { timeout: 20000 });
export const markRead = (id, seq) => api.post(`${base}/conversations/${id}/read`, { seq });
export const editMessage = (messageId, text) => api.put(`${base}/messages/${messageId}`, { text });
export const unsendMessage = (messageId) => api.post(`${base}/messages/${messageId}/unsend`);
export const hideMessage = (messageId) => api.post(`${base}/messages/${messageId}/hide`);
export const addReaction = (messageId, emoji) => api.put(`${base}/messages/${messageId}/reactions`, { emoji });
export const removeReaction = (messageId, emoji) => api.delete(`${base}/messages/${messageId}/reactions`, { params: { emoji } });
export const forwardMessage = (messageId, clientId, conversationIds) => api.post(`${base}/messages/${messageId}/forward`, { clientId, conversationIds });
export const reportMessage = (messageId, reason, note) => api.post(`${base}/messages/${messageId}/report`, { reason, note });

export const listPeople = (q) => api.get(`${base}/people`, { params: q ? { q } : {} });
export const search = (q, { conversationId, signal } = {}) => api.get(`${base}/search`, { params: { q, ...(conversationId && { conversationId }) }, signal });
export const unread = () => api.get(`${base}/unread`);

/** Streams a file as the request body; details go in the query string. */
const sendFile = (path, file, params, { onProgress, signal } = {}) =>
  api.post(path, file, {
    params: { fileName: file.name, ...params },
    headers: { 'Content-Type': 'application/octet-stream' },
    timeout: 0,
    signal,
    onUploadProgress: (e) => onProgress?.(e.total ? e.loaded / e.total : 0),
  });

export const uploadAttachment = (conversationId, file, params, options) => sendFile(`${base}/conversations/${conversationId}/uploads`, file, params, options);
export const cancelUpload = (uploadId) => api.delete(`${base}/uploads/${uploadId}`);
export const uploadGroupPhoto = (conversationId, file) => sendFile(`${base}/conversations/${conversationId}/photo`, file, {});
export const fileLinks = (fileIds) => api.post(`${base}/files/links`, { fileIds });

export const getPrefs = () => api.get(`${base}/prefs`);
export const updatePrefs = (changes) => api.put(`${base}/prefs`, changes);
export const listBlocked = () => api.get(`${base}/blocks`);
export const block = (userId) => api.put(`${base}/blocks/${userId}`);
export const unblock = (userId) => api.delete(`${base}/blocks/${userId}`);

export const listReports = (status, extra) => api.get(`${base}/reports`, { params: { status, ...extra } });
export const resolveReport = (id, action) => api.put(`${base}/reports/${id}`, { action });

export { errorMessage } from './calendar.api.js';
