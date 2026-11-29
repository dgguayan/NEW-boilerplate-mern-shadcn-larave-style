import api from './axios.js';

const base = '/map';

// Workspace locations
export const getLocations = () => api.get(`${base}/locations`);
export const createLocation = (data) => api.post(`${base}/locations`, data);
export const updateLocation = (id, data) => api.put(`${base}/locations/${id}`, data);
export const deleteLocation = (id) => api.delete(`${base}/locations/${id}`);
export const importLocations = (items) => api.post(`${base}/locations/import`, { items }, { timeout: 60000 });

// Collections, routes and drawings: kind = 'collections' | 'routes' | 'drawings'
export const listItems = (kind) => api.get(`${base}/${kind}`);
export const createItem = (kind, data) => api.post(`${base}/${kind}`, data);
export const updateItem = (kind, id, data) => api.put(`${base}/${kind}/${id}`, data);
export const deleteItem = (kind, id) => api.delete(`${base}/${kind}/${id}`);
export const copyItem = (kind, id) => api.post(`${base}/${kind}/${id}/copy`);
export const addPlace = (collectionId, place) => api.post(`${base}/collections/${collectionId}/places`, place);
export const updatePlace = (collectionId, placeId, note) => api.put(`${base}/collections/${collectionId}/places/${placeId}`, { note });
export const removePlace = (collectionId, placeId) => api.delete(`${base}/collections/${collectionId}/places/${placeId}`);

// Geo services (through the server)
export const search = (params, signal) => api.get(`${base}/geo/search`, { params, signal });
export const reverse = (lat, lng) => api.get(`${base}/geo/reverse`, { params: { lat, lng } });
export const route = (body, signal) => api.post(`${base}/geo/route`, body, { signal, timeout: 20000 });
export const weather = (lat, lng) => api.get(`${base}/geo/weather`, { params: { lat, lng } });
export const isochrone = (body, signal) => api.post(`${base}/geo/isochrone`, body, { signal, timeout: 25000 });

// Live location sharing and boundary alerts
export const getLive = () => api.get(`${base}/live`);
export const shareLocation = (data) => api.put(`${base}/live/share`, data, { timeout: 20000 });
export const stopSharing = () => api.delete(`${base}/live/share`);
export const createAlert = (data) => api.post(`${base}/alerts`, data);
export const updateAlert = (id, data) => api.put(`${base}/alerts/${id}`, data);
export const deleteAlert = (id) => api.delete(`${base}/alerts/${id}`);

export { errorMessage } from './calendar.api.js';
