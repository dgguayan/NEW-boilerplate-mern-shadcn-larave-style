import { describe, expect, it } from "vitest"
import {
  boundsOf,
  circleGeometry,
  closeRing,
  formatArea,
  formatCoords,
  formatDistance,
  formatDuration,
  measureGeometry,
  overlap,
  parseCoordinates,
  placesInside,
  placesWithin,
  rectangleGeometry,
} from "./geo.js"
import { detectFormat, parseCsvText, parseImport, toCsv, toGeoJson, toGpx, toKml } from "./formats.js"
import { readMapUrl, writeMapUrl } from "./url-state.js"
import { profileStats, terrariumElevation } from "./elevation.js"

const empire = { lng: -73.9857, lat: 40.7484 }
const centralPark = { lng: -73.9654, lat: 40.7829 }

describe("units", () => {
  it("formats distances in both systems", () => {
    expect(formatDistance(850)).toBe("850 m")
    expect(formatDistance(12_400)).toBe("12.4 km")
    expect(formatDistance(1609.344, "imperial")).toBe("1.00 mi")
    expect(formatDistance(30, "imperial")).toBe("98 ft")
  })
  it("formats areas and durations", () => {
    expect(formatArea(2_500_000)).toBe("2.5 km²")
    expect(formatArea(4046.8564224, "imperial")).toBe("1 acre")
    expect(formatArea(8093.7, "imperial")).toBe("2 acres")
    expect(formatDuration(45 * 60)).toBe("45 min")
    expect(formatDuration(130 * 60)).toBe("2 h 10 min")
    expect(formatCoords(-73.9857, 40.7484)).toBe("40.74840, -73.98570")
  })
})

describe("parseCoordinates", () => {
  it("reads decimal latitude, longitude", () => {
    expect(parseCoordinates("40.7484, -73.9857")).toEqual(empire)
    expect(parseCoordinates("40.7484 -73.9857")).toEqual(empire)
  })
  it("reads degrees, minutes and seconds", () => {
    const p = parseCoordinates(`40°44'54.2"N 73°59'08.5"W`)
    expect(p.lat).toBeCloseTo(40.7484, 3)
    expect(p.lng).toBeCloseTo(-73.9857, 3)
  })
  it("rejects things that aren't positions", () => {
    expect(parseCoordinates("Empire State")).toBeNull()
    expect(parseCoordinates("95, 10")).toBeNull()
    expect(parseCoordinates("10, 200")).toBeNull()
  })
})

describe("measuring and analysis", () => {
  it("measures a line and a square", () => {
    const line = measureGeometry({ type: "LineString", coordinates: [[empire.lng, empire.lat], [centralPark.lng, centralPark.lat]] })
    expect(line.length).toBeGreaterThan(4000)
    expect(line.length).toBeLessThan(4300)
    const box = rectangleGeometry({ lng: 0, lat: 0 }, { lng: 0.01, lat: 0.01 })
    expect(measureGeometry(box).area / 1_000_000).toBeCloseTo(1.236, 2)
  })

  it("finds places inside a shape and within a distance", () => {
    const places = [
      { id: "a", ...empire },
      { id: "b", ...centralPark },
    ]
    const box = rectangleGeometry({ lng: -74, lat: 40.74 }, { lng: -73.97, lat: 40.76 })
    expect(placesInside(places, box).map((p) => p.id)).toEqual(["a"])
    const near = placesWithin(places, empire, 5000)
    expect(near.map((p) => p.id)).toEqual(["a", "b"])
    expect(near[0].distance).toBe(0)
    expect(placesWithin(places, empire, 1000).map((p) => p.id)).toEqual(["a"])
  })

  it("measures how two areas overlap", () => {
    const a = rectangleGeometry({ lng: 0, lat: 0 }, { lng: 2, lat: 2 })
    const b = rectangleGeometry({ lng: 1, lat: 0 }, { lng: 3, lat: 2 })
    const o = overlap(a, b)
    expect(o.shareOfA).toBeCloseTo(0.5, 1)
    expect(overlap(a, rectangleGeometry({ lng: 5, lat: 5 }, { lng: 6, lat: 6 })).area).toBe(0)
  })

  it("builds circles, closes rings and bounds", () => {
    const c = circleGeometry(empire, 1000)
    expect(c.type).toBe("Polygon")
    expect(c.coordinates[0].length).toBe(65)
    expect(closeRing([[0, 0], [1, 0], [1, 1]])).toEqual([[0, 0], [1, 0], [1, 1], [0, 0]])
    expect(boundsOf([empire, centralPark])).toEqual([-73.9857, 40.7484, -73.9654, 40.7829])
    expect(boundsOf([])).toBeNull()
  })
})

describe("import", () => {
  it("detects formats", () => {
    expect(detectFormat("places.csv", "")).toBe("csv")
    expect(detectFormat("x.json", "")).toBe("geojson")
    expect(detectFormat("data", "<gpx version")).toBe("gpx")
  })

  it("reads CSV with quotes and reports bad rows", () => {
    expect(parseCsvText('name,lat\n"Smith, J ""Jr""",1\n')).toEqual([["name", "lat"], ['Smith, J "Jr"', "1"]])
    const rows = parseImport("csv", "name,latitude,longitude,category\nEmpire,40.7484,-73.9857,Landmark\nNowhere,,\nFar,95,10")
    expect(rows[0]).toMatchObject({ name: "Empire", kind: "point", lat: 40.7484, lng: -73.9857, category: "landmark" })
    expect(rows[1].problem).toMatch(/Row 3: missing latitude/)
    expect(rows[2].problem).toMatch(/Row 4: .*isn't a valid position/)
    expect(() => parseImport("csv", "name,city\nA,B")).toThrow(/latitude/)
  })

  it("reads GeoJSON points, lines and areas", () => {
    const text = toGeoJson([
      { name: "P", geometry: { type: "Point", coordinates: [1, 2] } },
      { name: "L", geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } },
      { name: "A", geometry: rectangleGeometry({ lng: 0, lat: 0 }, { lng: 1, lat: 1 }) },
    ])
    expect(parseImport("geojson", text).map((r) => [r.name, r.kind])).toEqual([["P", "point"], ["L", "line"], ["A", "area"]])
    expect(() => parseImport("geojson", "{oops")).toThrow(/valid GeoJSON/)
    expect(() => parseImport("geojson", '{"type":"FeatureCollection","features":[]}')).toThrow(/no places/)
  })
})

describe("export", () => {
  const items = [
    { name: "Empire <State>", description: "Tower & views", geometry: { type: "Point", coordinates: [empire.lng, empire.lat] } },
    { name: "Walk", geometry: { type: "LineString", coordinates: [[empire.lng, empire.lat], [centralPark.lng, centralPark.lat]] } },
  ]
  it("writes CSV points only, with spreadsheet-safe cells", () => {
    const csv = toCsv([...items, { name: "=SUM(A1)", geometry: { type: "Point", coordinates: [1, 2] } }])
    expect(csv.split("\n")).toHaveLength(3)
    expect(csv).toContain('"\'=SUM(A1)"')
  })
  it("escapes XML in KML and GPX", () => {
    expect(toKml(items)).toContain("<name>Empire &lt;State&gt;</name>")
    expect(toKml(items)).toContain("<LineString>")
    const gpx = toGpx(items)
    expect(gpx).toContain('<wpt lat="40.7484" lon="-73.9857">')
    expect(gpx).toContain("<trkpt")
  })
})

describe("map links", () => {
  it("round-trips the view and choices", () => {
    const params = writeMapUrl({ view: { lat: 40.748441, lng: -73.985664, zoom: 14.234, bearing: 20, pitch: 45 }, style: "dark", layers: ["heatmap", "cycling"], place: "abc", cat: ["park"] })
    expect(params.get("at")).toBe("40.74844,-73.98566,14.23,20,45")
    expect(readMapUrl(params)).toEqual({ view: { lat: 40.74844, lng: -73.98566, zoom: 14.23, bearing: 20, pitch: 45 }, style: "dark", layers: ["heatmap", "cycling"], place: "abc", cat: ["park"] })
  })
  it("ignores impossible views", () => {
    expect(readMapUrl(new URLSearchParams("at=100,0,5"))).toEqual({})
    expect(readMapUrl(new URLSearchParams("at=a,b,c"))).toEqual({})
  })
})

describe("elevation", () => {
  it("decodes terrarium pixels and sums climbs", () => {
    expect(terrariumElevation(128, 0, 0)).toBe(0)
    expect(terrariumElevation(128, 100, 128)).toBe(100.5)
    const stats = profileStats([{ elevation: 10 }, { elevation: 30 }, { elevation: 20 }, { elevation: 25 }])
    expect(stats).toEqual({ min: 10, max: 30, gain: 25, loss: 10 })
  })
})

describe("offline tiles", () => {
  it("finds the standard tile for a point and counts every zoom level", async () => {
    const { tilesFor, countTiles, tileUrl } = await import("./tiles.js")
    const esb = [-73.9857, 40.7484, -73.9857, 40.7484]
    const tiles = tilesFor(esb)
    expect(tiles).toHaveLength(15) // one tile per zoom, 0–14
    expect(tiles.at(-1)).toEqual([14, 4824, 6157])
    expect(countTiles(esb)).toBe(15)
    const midtown = [-74.0, 40.74, -73.97, 40.76]
    expect(countTiles(midtown)).toBe(tilesFor(midtown).length)
    expect(tileUrl("https://t/{z}/{x}/{y}.pbf", [14, 4824, 6157])).toBe("https://t/14/4824/6157.pbf")
  })
  it("clamps to the world at the poles and the antimeridian", async () => {
    const { tilesFor } = await import("./tiles.js")
    const world = tilesFor([-180, -90, 180, 90], 2)
    expect(world).toHaveLength(1 + 4 + 16)
  })
})

describe("multi-part polygons", () => {
  it("counts places inside any part and picks the largest part", async () => {
    const { largestPolygon } = await import("./geo.js")
    const small = [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]
    const big = [[[10, 10], [14, 10], [14, 14], [10, 14], [10, 10]]]
    const multi = { type: "MultiPolygon", coordinates: [small, big] }
    expect(placesInside([{ lng: 0.5, lat: 0.5 }, { lng: 12, lat: 12 }, { lng: 5, lat: 5 }], multi)).toHaveLength(2)
    expect(largestPolygon(multi)).toEqual({ type: "Polygon", coordinates: big })
    expect(largestPolygon({ type: "Polygon", coordinates: small })).toEqual({ type: "Polygon", coordinates: small })
  })
})
