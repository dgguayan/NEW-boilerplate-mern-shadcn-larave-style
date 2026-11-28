import {
  BookOpen,
  Building2,
  Bus,
  Landmark,
  MapPin,
  Palette,
  Plane,
  Theater,
  Trees,
  Trophy,
  Truck,
  Utensils,
} from "lucide-react"

/*
 * Marker categories. Eleven categories share the eight validated categorical hues in related
 * pairs (transit/airport, office/service, education/sports); the icon is the primary identity,
 * the colour supports it, and lists always show the name. "Other" is neutral grey.
 * Light/dark steps come from the reference palette (dataviz references/palette.md).
 */
const HUE = {
  blue: ["#257de0", "#338ced"],
  orange: ["#f47230", "#e76624"],
  aqua: ["#00b894", "#00a888"],
  yellow: ["#f2a600", "#d28e05"],
  magenta: ["#ee7fac", "#e24d8b"],
  green: ["#008a17", "#0aac23"],
  violet: ["#6a4ce2", "#9887ef"],
  red: ["#ec4647", "#eb6263"],
  grey: ["#6b7280", "#9ca3af"],
}

export const CATEGORIES = {
  landmark: { label: "Landmark", icon: Landmark, hue: "blue" },
  museum: { label: "Museum", icon: Palette, hue: "violet" },
  park: { label: "Park", icon: Trees, hue: "green" },
  transit: { label: "Transit", icon: Bus, hue: "orange" },
  airport: { label: "Airport", icon: Plane, hue: "orange" },
  venue: { label: "Venue", icon: Theater, hue: "magenta" },
  food: { label: "Food", icon: Utensils, hue: "yellow" },
  education: { label: "Education", icon: BookOpen, hue: "aqua" },
  sports: { label: "Sports", icon: Trophy, hue: "aqua" },
  office: { label: "Office", icon: Building2, hue: "red" },
  service: { label: "Service", icon: Truck, hue: "red" },
  other: { label: "Other", icon: MapPin, hue: "grey" },
}

export const CATEGORY_KEYS = Object.keys(CATEGORIES)
export const categoryOf = (key) => CATEGORIES[key] || CATEGORIES.other
export const categoryColor = (key, dark = false) => HUE[categoryOf(key).hue][dark ? 1 : 0]
export const markerImageId = (key, dark) => `cat-${key}-${dark ? "d" : "l"}`
