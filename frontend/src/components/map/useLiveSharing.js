import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"

import * as mapApi from "@/api/map.api"
import { distanceBetween } from "./lib/geo"

const POLL_MS = 15_000 // how often the page asks who is sharing
const SEND_EVERY_MS = 15_000 // a position at least this often while sharing…
const SEND_MOVED_M = 30 // …or sooner after moving this far
const SEND_MIN_MS = 5_000 // never more often than this
const GEO_OPTIONS = { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 }

/** Tells the server to stop sharing even while the tab is closing. */
function stopOnUnload() {
  try {
    const token = localStorage.getItem("accessToken")
    const base = import.meta.env.VITE_API_URL || "/api"
    fetch(`${base}/map/live/share`, { method: "DELETE", keepalive: true, credentials: "include", headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    /* best effort: the share also disappears for others after a few minutes without updates */
  }
}

/**
 * Who is sharing a live location in the workspace, and this person's own share.
 * Sharing runs while the Map page is open: leaving the page (or closing the tab) stops it.
 * `onPosition` receives this device's fixes while sharing, so the "you are here" dot follows.
 */
export function useLiveSharing({ onPosition, enabled = true }) {
  const [live, setLive] = useState(null) // GET /map/live
  const [error, setError] = useState(null)
  const [starting, setStarting] = useState(false)
  const [lastSent, setLastSent] = useState(null) // { at, accuracy } of this device's last update
  const watchRef = useRef(null)
  const sentRef = useRef(null) // { at, lng, lat }
  const sharingRef = useRef(false)
  const mountedRef = useRef(true) // the Map page is still open
  const onPositionRef = useRef(onPosition)
  onPositionRef.current = onPosition

  const refresh = useCallback(async () => {
    try {
      const res = await mapApi.getLive()
      setLive(res.data.data)
      setError(null)
      return res.data.data
    } catch (err) {
      setError(mapApi.errorMessage(err, "Live locations couldn't be loaded."))
      return null
    }
  }, [])

  const stopWatching = useCallback(() => {
    if (watchRef.current != null) navigator.geolocation?.clearWatch(watchRef.current)
    watchRef.current = null
    sharingRef.current = false
  }, [])

  const send = useCallback(
    async (pos, minutes, { extend = false } = {}) => {
      const fix = { lng: pos.coords.longitude, lat: pos.coords.latitude, accuracy: Math.round(pos.coords.accuracy) }
      sentRef.current = { at: Date.now(), lng: fix.lng, lat: fix.lat }
      const res = await mapApi.shareLocation({ ...fix, ...(minutes && { minutes }), ...(extend && { extend: true }) })
      // An update or extension that lands after "Stop" must not bring the share back on screen.
      if ((!minutes || extend) && !sharingRef.current) return res.data.data.share
      setLastSent({ at: new Date(), accuracy: fix.accuracy })
      setLive((l) => (l ? { ...l, me: res.data.data.share } : l))
      return res.data.data.share
    },
    []
  )

  const startWatching = useCallback(() => {
    if (watchRef.current != null || !("geolocation" in navigator)) return
    sharingRef.current = true
    watchRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        onPositionRef.current?.(pos)
        const last = sentRef.current
        const since = last ? Date.now() - last.at : Infinity
        const moved = last ? distanceBetween(last, { lng: pos.coords.longitude, lat: pos.coords.latitude }) : Infinity
        if (since < SEND_MIN_MS || (since < SEND_EVERY_MS && moved < SEND_MOVED_M)) return
        send(pos).catch((err) => {
          // The share ended (time ran out, or stopped from another tab): stop here too.
          if (err?.response?.status === 422) {
            stopWatching()
            refresh()
          }
        })
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          toast.error("Location permission was turned off, so sharing stopped.")
          stopWatching()
          mapApi.stopSharing().catch(() => {})
          refresh()
        }
      },
      GEO_OPTIONS
    )
  }, [send, stopWatching, refresh])

  const start = useCallback(
    (minutes) =>
      new Promise((resolve, reject) => {
        if (!("geolocation" in navigator)) {
          toast.error("This browser can't share its location.")
          return reject(new Error("unavailable"))
        }
        setStarting(true)
        navigator.geolocation.getCurrentPosition(
          async (pos) => {
            try {
              onPositionRef.current?.(pos)
              const share = await send(pos, minutes)
              if (!mountedRef.current) {
                // The person left the Map page while sharing was starting: end it.
                mapApi.stopSharing().catch(() => {})
                return resolve(null)
              }
              startWatching()
              await refresh()
              resolve(share)
            } catch (err) {
              toast.error(mapApi.errorMessage(err, "Sharing couldn't start."))
              // A slow answer may still have started it: show what the server says.
              refresh()
              reject(err)
            } finally {
              setStarting(false)
            }
          },
          (err) => {
            setStarting(false)
            toast.error(err.code === err.PERMISSION_DENIED ? "Location permission was denied, so your location can't be shared." : "Your location couldn't be found. Try again outdoors or near a window.")
            reject(err)
          },
          GEO_OPTIONS
        )
      }),
    [send, startWatching, refresh]
  )

  const extend = useCallback(
    (minutes) =>
      new Promise((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(
          (pos) => send(pos, minutes, { extend: true }).then(resolve, (err) => (toast.error(mapApi.errorMessage(err, "Couldn't extend sharing.")), reject(err))),
          (err) => (toast.error("Your location couldn't be found."), reject(err)),
          GEO_OPTIONS
        )
      ),
    [send]
  )

  const stop = useCallback(async () => {
    stopWatching()
    try {
      await mapApi.stopSharing()
      setLive((l) => (l ? { ...l, me: null } : l))
      toast.success("Stopped sharing your location")
    } catch (err) {
      toast.error(mapApi.errorMessage(err, "Couldn't stop sharing. Try again."))
    }
    setLastSent(null)
    await refresh()
  }, [stopWatching, refresh])

  // Poll while the tab is visible; refresh as soon as it comes back.
  useEffect(() => {
    if (!enabled) return
    refresh()
    const tick = () => document.visibilityState === "visible" && refresh()
    const timer = setInterval(tick, POLL_MS)
    document.addEventListener("visibilitychange", tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [enabled, refresh])

  // A share already running (another tab, or before a reload) keeps going here.
  const mine = live?.me
  useEffect(() => {
    if (mine && !sharingRef.current) startWatching()
    if (!mine && sharingRef.current && !starting) stopWatching()
  }, [mine, starting, startWatching, stopWatching])

  // When the chosen time is up, stop locally too.
  useEffect(() => {
    if (!mine) return
    const left = new Date(mine.expiresAt) - Date.now()
    const timer = setTimeout(() => {
      stopWatching()
      toast.info("Your location sharing time is up.")
      refresh()
    }, Math.max(0, left) + 500)
    return () => clearTimeout(timer)
  }, [mine?.expiresAt]) // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the Map page or closing the tab stops sharing.
  useEffect(() => {
    mountedRef.current = true
    const onHide = () => sharingRef.current && stopOnUnload()
    window.addEventListener("pagehide", onHide)
    return () => {
      mountedRef.current = false
      window.removeEventListener("pagehide", onHide)
      if (sharingRef.current) {
        stopWatching()
        mapApi.stopSharing().catch(() => {})
      }
    }
  }, [stopWatching])

  return { live, error, refresh, start, extend, stop, starting, lastSent, sharing: Boolean(mine) }
}
