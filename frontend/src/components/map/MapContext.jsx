import { createContext, useContext } from "react"

/** Everything the map page's panels share: the map, data, selection, tools and actions. */
export const MapContext = createContext(null)

export function useMapWorkspace() {
  const ctx = useContext(MapContext)
  if (!ctx) throw new Error("useMapWorkspace must be used inside the map page")
  return ctx
}

const PREFS_KEY = "map:prefs"

/** Per-viewer conveniences, kept in this browser; the page works without them. */
export function loadPrefs() {
  try {
    return JSON.parse(window.localStorage.getItem(PREFS_KEY) || "{}") || {}
  } catch {
    return {}
  }
}

export function savePrefs(prefs) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // preferences are optional
  }
}

const RECENT_KEY = "map:recent-searches"

export function loadRecent() {
  try {
    const list = JSON.parse(window.localStorage.getItem(RECENT_KEY) || "[]")
    return Array.isArray(list) ? list.slice(0, 8) : []
  } catch {
    return []
  }
}

export function pushRecent(entry) {
  try {
    const list = loadRecent().filter((e) => e.label !== entry.label)
    window.localStorage.setItem(RECENT_KEY, JSON.stringify([entry, ...list].slice(0, 8)))
  } catch {
    // optional
  }
}

export function clearRecent() {
  try {
    window.localStorage.removeItem(RECENT_KEY)
  } catch {
    // optional
  }
}
