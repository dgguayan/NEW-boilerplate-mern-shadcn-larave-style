import { Bookmark, ChevronsLeft, ChevronsRight, Compass, Database, Layers, PencilRuler, Radio, Route } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useMapWorkspace } from "./MapContext"
import { SearchBox } from "./SearchBox"
import { ExplorePanel } from "./panels/ExplorePanel"
import { DirectionsPanel } from "./panels/DirectionsPanel"
import { DrawPanel } from "./panels/DrawPanel"
import { LayersPanel } from "./panels/LayersPanel"
import { SavedPanel } from "./panels/SavedPanel"
import { DataPanel } from "./panels/DataPanel"
import { LivePanel } from "./panels/LivePanel"

export const PANELS = [
  { id: "explore", label: "Explore", icon: Compass, Component: ExplorePanel },
  { id: "directions", label: "Directions", icon: Route, Component: DirectionsPanel },
  { id: "draw", label: "Draw & measure", icon: PencilRuler, Component: DrawPanel },
  { id: "layers", label: "Layers", icon: Layers, Component: LayersPanel },
  { id: "saved", label: "Saved", icon: Bookmark, Component: SavedPanel },
  { id: "live", label: "Live & alerts", icon: Radio, Component: LivePanel },
  { id: "data", label: "Import, export & offline", icon: Database, Component: DataPanel },
]

/**
 * Search on top, a tab per kind of work, and the active panel. On phones it is a bottom sheet the
 * person can raise and lower, so the map stays usable.
 */
export function MapSidebar() {
  const { panel, setPanel, sidebarOpen, setSidebarOpen } = useMapWorkspace()
  const active = PANELS.find((p) => p.id === panel) || PANELS[0]

  return (
    <>
      {/* Tab rail: always visible on desktop; a strip at the bottom on phones. */}
      <nav
        aria-label="Map tools"
        className="z-20 flex shrink-0 border-t bg-background max-md:absolute max-md:inset-x-0 max-md:bottom-0 max-md:justify-around md:w-16 md:flex-col md:items-center md:gap-1 md:border-t-0 md:border-r md:py-2"
      >
        {PANELS.map((p) => {
          const current = p.id === active.id && sidebarOpen
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={current}
              title={p.label}
              aria-label={p.label}
              onClick={() => {
                if (current) setSidebarOpen(false)
                else {
                  setPanel(p.id)
                  setSidebarOpen(true)
                }
              }}
              className={cn(
                "flex flex-col items-center gap-0.5 rounded-lg px-1.5 py-1.5 text-[0.65rem] leading-tight text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 md:w-14",
                current && "bg-accent text-foreground"
              )}
            >
              <p.icon className="size-5" aria-hidden="true" />
              <span className="max-w-14 truncate">{p.label.split(" ")[0]}</span>
            </button>
          )
        })}
        <button
          type="button"
          onClick={() => setSidebarOpen((v) => !v)}
          className="mt-auto hidden rounded-lg p-2 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 md:block"
          aria-label={sidebarOpen ? "Hide panel" : "Show panel"}
          title={sidebarOpen ? "Hide panel" : "Show panel"}
        >
          {sidebarOpen ? <ChevronsLeft className="size-5" /> : <ChevronsRight className="size-5" />}
        </button>
      </nav>

      <aside
        aria-label={active.label}
        className={cn(
          "z-10 flex min-h-0 flex-col bg-background",
          "md:w-[22rem] md:shrink-0 md:border-r lg:w-96",
          !sidebarOpen && "md:hidden",
          // Phone: a sheet over the lower part of the map, above the tab strip.
          "max-md:absolute max-md:inset-x-0 max-md:bottom-14 max-md:rounded-t-2xl max-md:border-t max-md:shadow-lg",
          sidebarOpen ? "max-md:h-[55svh]" : "max-md:hidden"
        )}
      >
        <div className="flex items-center gap-2 border-b p-3">
          <SearchBox />
          <Button variant="ghost" size="icon" className="shrink-0 md:hidden" aria-label="Hide panel" onClick={() => setSidebarOpen(false)}>
            <ChevronsLeft className="-rotate-90" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <h2 className="sr-only">{active.label}</h2>
          <active.Component />
        </div>
      </aside>
    </>
  )
}
