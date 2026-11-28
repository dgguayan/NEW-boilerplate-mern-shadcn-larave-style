import { DateTime } from "luxon"
import { CloudOff } from "lucide-react"

import { Button } from "@/components/ui/button"
import { inSavedArea } from "./lib/offline"
import { useMapWorkspace } from "./MapContext"

/** Always-visible notices over the map: "you are sharing your location", and "you are offline". */
export function LiveBanner() {
  const { liveSharing, online, offlineAreas, center, basemap, setPanel, setSidebarOpen } = useMapWorkspace()
  const mine = liveSharing.live?.me
  if (!mine && online) return null
  const covered = inSavedArea(offlineAreas, center)
  const vectorBase = ["streets", "light", "dark", "bright"].includes(basemap)
  return (
    <div className="pointer-events-none absolute top-3 left-1/2 z-[3] flex w-max max-w-[calc(100%-7rem)] -translate-x-1/2 flex-col items-center gap-1.5">
      {mine && (
        <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-emerald-600/30 bg-background py-1 pr-1 pl-3 text-xs font-medium shadow-md">
          <span className="size-2 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" aria-hidden="true" />
          <span role="status">Sharing your location until {DateTime.fromISO(mine.expiresAt).toFormat("t")}</span>
          <Button size="xs" variant="ghost" className="h-6 rounded-full" onClick={() => { setPanel("live"); setSidebarOpen(true) }}>
            Manage
          </Button>
          <Button size="xs" variant="destructive" className="h-6 rounded-full" onClick={liveSharing.stop}>
            Stop
          </Button>
        </div>
      )}
      {!online && (
        <p className="pointer-events-auto flex items-center gap-2 rounded-full border bg-background px-3 py-1 text-xs shadow-md" role="status">
          <CloudOff className="size-3.5 text-muted-foreground" aria-hidden="true" />
          {covered && vectorBase
            ? "Offline: this saved area still draws. Search, directions and weather need a connection."
            : "Offline: only parts of the map already loaded or saved for offline can show."}
        </p>
      )}
    </div>
  )
}
