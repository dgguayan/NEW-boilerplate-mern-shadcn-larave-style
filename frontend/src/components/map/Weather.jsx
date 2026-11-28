import { useEffect, useState } from "react"
import { DateTime } from "luxon"
import { CloudSun, LoaderCircle } from "lucide-react"

import * as mapApi from "@/api/map.api"

/** Current conditions at a point, with when they were measured and where they come from. */
export function WeatherReadout({ lng, lat, label }) {
  const [state, setState] = useState({ loading: true })

  useEffect(() => {
    let cancelled = false
    setState({ loading: true })
    mapApi
      .weather(lat, lng)
      .then((res) => !cancelled && setState({ data: res.data.data }))
      .catch((err) => !cancelled && setState({ error: mapApi.errorMessage(err, "Weather is unavailable right now.") }))
    return () => {
      cancelled = true
    }
  }, [lat, lng])

  if (state.loading)
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-busy="true">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        Checking the weather…
      </p>
    )
  if (state.error) return <p className="text-sm text-muted-foreground">{state.error}</p>
  const w = state.data
  return (
    <div className="text-sm">
      <p className="flex items-center gap-2">
        <CloudSun className="size-4 text-muted-foreground" aria-hidden="true" />
        <span className="font-medium">{Math.round(w.temperatureC)}°C</span>
        <span className="text-muted-foreground">({Math.round((w.temperatureC * 9) / 5 + 32)}°F)</span>
        <span>· {w.conditions}</span>
      </p>
      <p className="text-xs text-muted-foreground">
        Feels like {Math.round(w.feelsLikeC)}°C · wind {Math.round(w.windKmh)} km/h · {w.precipitationMm} mm rain
      </p>
      <p className="text-[0.7rem] text-muted-foreground">
        {label ? `${label} · ` : ""}Measured {DateTime.fromISO(w.observedAt).toRelative()} · {w.source}
      </p>
    </div>
  )
}
