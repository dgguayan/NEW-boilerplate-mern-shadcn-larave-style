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
