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
