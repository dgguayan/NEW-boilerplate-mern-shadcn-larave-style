import axios from "axios"
import api from "./axios.js"

const base = "/reports"

export { errorMessage } from "./calendar.api.js"

/** The report tabs this viewer sees, and the datasets they may build from. */
export const getCatalog = ({ signal } = {}) => api.get(`${base}/catalog`, { signal }).then((res) => res.data.data)

/** Runs one report: `{ dataset, measure, groupBy?, interval?, range, compare?, filters?, zone }`. */
export const runReport = (query, { signal } = {}) => api.post(`${base}/query`, query, { signal }).then((res) => res.data.data)

/** The headline figures on the Overview tab. `params` are the flat Reports URL params plus `zone`. */
export const getOverview = (params, { signal } = {}) => api.get(`${base}/overview`, { params, signal }).then((res) => res.data.data)

/** A request that was cancelled on purpose (the view changed) is not an error to show. */
export const wasCancelled = (err) => err?.code === "ERR_CANCELED" || err?.name === "CanceledError"

const data = (promise) => promise.then((res) => res.data.data)

/** Saved reports. `scope` is `mine`, `shared` or `favorites`. */
export const listSaved = ({ scope = "mine", q } = {}, { signal } = {}) => data(api.get(`${base}/saved`, { params: { scope, ...(q && { q }) }, signal }))
export const getSaved = (id, { signal } = {}) => data(api.get(`${base}/saved/${id}`, { signal }))
export const createSaved = (body) => data(api.post(`${base}/saved`, body))
export const updateSaved = (id, body) => data(api.patch(`${base}/saved/${id}`, body))
export const deleteSaved = (id) => data(api.delete(`${base}/saved/${id}`))
export const duplicateSaved = (id) => data(api.post(`${base}/saved/${id}/duplicate`))
export const setFavorite = (id, favorite) => data(api.put(`${base}/saved/${id}/favorite`, { favorite }))
/** Runs a saved report as this viewer with the page's range and filters: `{ range, filters, zone }`. May answer `{ unavailable, reason }`. */
export const runSaved = (id, body, { signal } = {}) => data(api.post(`${base}/saved/${id}/run`, body, { signal }))

export const listNotes = (id, { signal } = {}) => data(api.get(`${base}/saved/${id}/notes`, { signal }))
export const createNote = (id, body) => data(api.post(`${base}/saved/${id}/notes`, body))
export const deleteNote = (noteId) => data(api.delete(`${base}/notes/${noteId}`))

/** Dashboards: the list, one with its widgets, create, and a patch (`widgets` replaces the whole list; `expectedUpdatedAt` refuses the save with 409 if another one came first). */
export const listDashboards = ({ signal } = {}) => data(api.get(`${base}/dashboards`, { signal }))
export const getDashboard = (id, { signal } = {}) => data(api.get(`${base}/dashboards/${id}`, { signal }))
export const createDashboard = (body) => data(api.post(`${base}/dashboards`, body))
export const updateDashboard = (id, body) => data(api.patch(`${base}/dashboards/${id}`, body))
export const deleteDashboard = (id) => data(api.delete(`${base}/dashboards/${id}`))
/** Sets (or, with `false`, clears) this person's default dashboard. */
export const setDefaultDashboard = (id, on = true) => data(api.put(`${base}/dashboards/${id}/default`, { default: on }))

/** Goals. The list gives each goal's `current` only; one goal by id also gives the past periods (`history`). */
export const listGoals = ({ signal } = {}) => data(api.get(`${base}/goals`, { signal }))
export const getGoal = (id, { signal } = {}) => data(api.get(`${base}/goals/${id}`, { signal }))
export const createGoal = (body) => data(api.post(`${base}/goals`, body))
export const updateGoal = (id, body) => data(api.patch(`${base}/goals/${id}`, body))
export const deleteGoal = (id) => data(api.delete(`${base}/goals/${id}`))

/** Schedules: the owner's (an administrator sees all). `runScheduleNow` answers `{ sent, skipped: [names], failed, paused, pausedReason }`; a body is a subset on PATCH (`{ active }` pauses or resumes). */
export const listSchedules = ({ signal } = {}) => data(api.get(`${base}/schedules`, { signal }))
export const createSchedule = (body) => data(api.post(`${base}/schedules`, body))
export const updateSchedule = (id, body) => data(api.patch(`${base}/schedules/${id}`, body))
export const deleteSchedule = (id) => data(api.delete(`${base}/schedules/${id}`))
export const runScheduleNow = (id) => data(api.post(`${base}/schedules/${id}/run-now`, undefined, { timeout: 120000 }))

/** Alerts (a single number and a condition), same owner rules as schedules. */
export const listAlerts = ({ signal } = {}) => data(api.get(`${base}/alerts`, { signal }))
export const createAlert = (body) => data(api.post(`${base}/alerts`, body))
export const updateAlert = (id, body) => data(api.patch(`${base}/alerts/${id}`, body))
export const deleteAlert = (id) => data(api.delete(`${base}/alerts/${id}`))

/** The reports delivered to this person: the newest 50 without their figures, and one with its stored data. */
export const listSnapshots = ({ signal } = {}) => data(api.get(`${base}/snapshots`, { signal }))
export const getSnapshot = (id, { signal } = {}) => data(api.get(`${base}/snapshots/${id}`, { signal }))

/** Share links: the creator's (an administrator sees all). `url` and `token` come only on one's own, and the full link is shown once. */
export const listShareLinks = ({ signal } = {}) => data(api.get(`${base}/share-links`, { signal }))
export const createShareLink = (body) => data(api.post(`${base}/share-links`, body, { timeout: 120000 }))
export const revokeShareLink = (id) => data(api.post(`${base}/share-links/${id}/revoke`))

// The page behind a share link has no account: this client sends no sign-in token and no cookie, and never retries
// through the refresh flow. The token goes only to this one endpoint.
const open = axios.create({ baseURL: import.meta.env.VITE_API_URL || "/api", timeout: 20000, withCredentials: false })
export const getPublicReport = (token, { signal } = {}) => open.get(`/public/reports/${encodeURIComponent(token)}`, { signal }).then((res) => res.data.data)
