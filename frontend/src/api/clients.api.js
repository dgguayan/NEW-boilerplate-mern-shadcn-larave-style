import api from "./axios.js"

const base = "/clients"

export const listClients = ({ trash = false } = {}, signal) => api.get(base, { params: trash ? { trash: true } : undefined, signal })
export const getClient = (id) => api.get(`${base}/${id}`)
export const createClient = (data) => api.post(base, data)
export const updateClient = (id, data) => api.patch(`${base}/${id}`, data)
export const trashClient = (id) => api.post(`${base}/${id}/trash`)
export const restoreClient = (id) => api.post(`${base}/${id}/restore`)
export const purgeClient = (id) => api.delete(`${base}/${id}`)
export const setClientPrefs = (id, prefs) => api.patch(`${base}/${id}/prefs`, prefs)
export const bulkClients = (data) => api.post(`${base}/bulk`, data)

export const listViews = () => api.get(`${base}/views`)
export const createView = (data) => api.post(`${base}/views`, data)
export const deleteView = (id) => api.delete(`${base}/views/${id}`)
export const listFields = () => api.get(`${base}/fields`)

// Workspace members for owner pickers (names only, open to every role).
export const listMembers = () => api.get("/documents/members")

export { errorMessage } from "./calendar.api.js"
