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

export const putFields = (fields) => api.put(`${base}/fields`, { fields })

export const listContacts = (id, { archived = false } = {}) => api.get(`${base}/${id}/contacts`, { params: archived ? { archived: true } : undefined })
export const addContact = (id, data) => api.post(`${base}/${id}/contacts`, data)
export const updateContact = (id, itemId, data) => api.patch(`${base}/${id}/contacts/${itemId}`, data)
export const deleteContact = (id, itemId) => api.delete(`${base}/${id}/contacts/${itemId}`)

export const listActivity = (id, params) => api.get(`${base}/${id}/activity`, { params })
export const addActivity = (id, data) => api.post(`${base}/${id}/activity`, data)
export const updateActivity = (id, itemId, data) => api.patch(`${base}/${id}/activity/${itemId}`, data)
export const deleteActivity = (id, itemId) => api.delete(`${base}/${id}/activity/${itemId}`)

export const listTasks = (id, status) => api.get(`${base}/${id}/tasks`, { params: status ? { status } : undefined })
export const addTask = (id, data) => api.post(`${base}/${id}/tasks`, data)
export const updateTask = (id, itemId, data) => api.patch(`${base}/${id}/tasks/${itemId}`, data)
export const deleteTask = (id, itemId) => api.delete(`${base}/${id}/tasks/${itemId}`)

export const listClientInvoices = (id) => api.get(`${base}/${id}/invoices`)

export const dealBoard = (params, signal) => api.get(`${base}/deals`, { params, signal })
export const listClientDeals = (id) => api.get(`${base}/${id}/deals`)
export const addDeal = (id, data) => api.post(`${base}/${id}/deals`, data)
export const updateDeal = (dealId, data) => api.patch(`${base}/deals/${dealId}`, data)
export const deleteDeal = (dealId) => api.delete(`${base}/deals/${dealId}`)

export const listInvoices = (params, signal) => api.get(`${base}/invoices`, { params, signal })
export const addInvoice = (id, data) => api.post(`${base}/${id}/invoices`, data)
export const updateInvoice = (invoiceId, data) => api.patch(`${base}/invoices/${invoiceId}`, data)
export const deleteInvoice = (invoiceId) => api.delete(`${base}/invoices/${invoiceId}`)
export const sendInvoice = (invoiceId) => api.post(`${base}/invoices/${invoiceId}/send`)
export const voidInvoice = (invoiceId) => api.post(`${base}/invoices/${invoiceId}/void`)
export const addPayment = (invoiceId, data) => api.post(`${base}/invoices/${invoiceId}/payments`, data)

export const listClientProjects = (id) => api.get(`${base}/${id}/projects`)
export const listClientDocuments = (id) => api.get(`${base}/${id}/documents`)
export const listClientEvents = (id) => api.get(`${base}/${id}/events`)

export const importClients = (rows, dryRun) => api.post(`${base}/import`, { rows, dryRun }, { timeout: 120000 })
export const mergeClient = (id, intoId) => api.post(`${base}/${id}/merge`, { intoId })
