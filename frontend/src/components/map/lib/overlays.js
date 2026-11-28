import { TERRAIN_ATTRIBUTION, TERRAIN_TILES } from "./elevation"

/*
 * Optional layers. `available: false` entries are shown with the reason, never as working
 * switches: they need a provider, key or data source this app doesn't have.
 */

/** People sharing their live location: one hue, distinct from the category markers' role. */
export const PEOPLE_COLOR = "#6a4ce2"

export const DATA_LAYERS = [
  { id: "locations", label: "Workspace locations", group: "Your data", legend: "category", description: "Category markers; nearby markers group into numbered clusters.", defaultOn: true },
  { id: "heatmap", label: "Location density (heatmap)", group: "Your data", legend: "heat", description: "Where workspace locations concentrate. Derived from the locations, not from live activity." },
  { id: "areas", label: "Drawn areas", group: "Your data", legend: "areas", description: "Your drawings and those shared with the workspace.", defaultOn: true },
  { id: "coverage", label: "Locations per area (color-coded)", group: "Your data", legend: "coverage", description: "Shades each drawn area by how many workspace locations fall inside it." },
  { id: "saved", label: "Saved places", group: "Your data", legend: "saved", description: "Places in your collections.", defaultOn: true },
  { id: "people", label: "People sharing their location", group: "Your data", legend: "people", description: "Workspace members who chose to share their live location. Faded: no update in the last 2 minutes.", defaultOn: true },
  { id: "routes", label: "Saved routes (straight-line preview)", group: "Your data", legend: "routes", description: "Each saved route's stops joined in order. Open a route for its road path." },
]

export const MAP_LAYERS = [
  {
    id: "cycling",
    label: "Cycling routes",
    group: "Outdoors",
    kind: "raster",
    tiles: ["https://tile.waymarkedtrails.org/cycling/{z}/{x}/{y}.png"],
    attribution: 'Cycling routes: © <a href="https://cycling.waymarkedtrails.org" target="_blank" rel="noopener">Waymarked Trails</a> (CC-BY-SA)',
    description: "Signed cycle routes from OpenStreetMap.",
    defaultOpacity: 0.9,
  },
  {
    id: "hiking",
    label: "Hiking trails",
    group: "Outdoors",
    kind: "raster",
    tiles: ["https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png"],
    attribution: 'Hiking routes: © <a href="https://hiking.waymarkedtrails.org" target="_blank" rel="noopener">Waymarked Trails</a> (CC-BY-SA)',
    description: "Signed walking and hiking routes from OpenStreetMap.",
    defaultOpacity: 0.9,
  },
  {
    id: "hillshade",
    label: "Elevation shading",
    group: "Terrain",
    kind: "hillshade",
    tiles: [TERRAIN_TILES],
    attribution: TERRAIN_ATTRIBUTION,
    description: "Relief shading from elevation data.",
    defaultOpacity: 0.5,
  },
  { id: "boundaries", label: "Administrative boundaries", group: "Reference", kind: "style", needsVector: true, description: "Country, state and city borders from the base map." },
  { id: "buildings3d", label: "3D buildings", group: "Reference", kind: "style", needsVector: true, description: "Building heights from OpenStreetMap. Tilt the map to see them." },
]

export const UNAVAILABLE_LAYERS = [
  { id: "traffic", label: "Live traffic", reason: "Needs a traffic provider (for example Mapbox or Google) and an API key." },
  { id: "transit", label: "Public transit lines and directions", reason: "Needs a transit routing provider; the free router covers driving, cycling and walking only." },
  { id: "streetview", label: "Street-level imagery", reason: "Needs a Mapillary access token or Google Street View (API key with billing)." },
  { id: "weather-radar", label: "Weather radar tiles", reason: "Needs a weather tile provider. Current conditions for any point are available in Layers." },
]
