/*
 * Geographic services, called through the server so the browser never talks to them directly:
 * requests are identified generically (no personal data), cached briefly, and limited per person.
 *
 *   search / reverse   Photon (komoot)                 GEO_SEARCH_URL   default https://photon.komoot.io
 *   routing            OSRM servers of FOSSGIS e.V.    GEO_ROUTER_URL   default https://routing.openstreetmap.de
 *   weather            Open-Meteo                      WEATHER_URL      default https://api.open-meteo.com
 *   travel-time areas  Valhalla servers of FOSSGIS e.V. GEO_ISOCHRONE_URL default https://valhalla1.openstreetmap.de
 *
 * All are free public services with fair-use policies, meant for light use. Point the
 * variables at your own instances (or a paid provider with the same API) for production load.
 */

const USER_AGENT = 'MERN-Multitenant-Map/1.0';
const TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;

const base = (name, fallback) => (process.env[name] || fallback).replace(/\/$/, '');
const httpError = (status, message) => Object.assign(new Error(message), { status });

const cache = new Map();
function cached(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expires) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}
function remember(key, value) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
  return value;
}
export const clearGeoCache = () => cache.clear();

async function getJson(url, service) {
  const hit = cached(url);
  if (hit) return hit;
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw httpError(502, `The ${service} service didn't respond. Please try again in a moment.`);
  }
  const body = await res.json().catch(() => null);
  if (res.status === 429) throw httpError(503, `The ${service} service is busy (rate limit reached). Please wait a minute.`);
  if (!res.ok && !body) throw httpError(502, `The ${service} service returned an error (${res.status}).`);
  const result = { status: res.status, body };
  // Only good answers are reused; a failure is asked again next time.
  return res.ok ? remember(url, result) : result;
}

/* ── Search ───────────────────────────────────────────── */

function toPlace(feature) {
  const p = feature.properties || {};
  const [lng, lat] = feature.geometry?.coordinates || [];
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  const address = [street || null, p.district || p.locality, p.city, p.state, p.postcode, p.country].filter(Boolean).join(', ');
  return {
    id: `osm:${p.osm_type}${p.osm_id}`,
    name: p.name || street || p.city || 'Unnamed place',
    kind: [p.osm_key, p.osm_value].filter(Boolean).join(':'),
    address,
    lng,
    lat,
    extent: p.extent || null, // [west, north, east, south] for areas
    source: 'OpenStreetMap via Photon',
  };
}

/** Places matching text, ranked near a point when one is given. */
export async function search({ q, lat, lng, limit = 8, bbox }) {
  const params = new URLSearchParams({ q, limit: String(limit), lang: 'en' });
  if (lat != null && lng != null) {
    params.set('lat', String(lat));
    params.set('lon', String(lng));
  }
  if (bbox) params.set('bbox', bbox.join(','));
  const { body } = await getJson(`${base('GEO_SEARCH_URL', 'https://photon.komoot.io')}/api/?${params}`, 'search');
  return (body?.features || []).filter((f) => f.geometry?.type === 'Point').map(toPlace);
}

/** What is at a point (address or place name). */
export async function reverse({ lat, lng }) {
  const params = new URLSearchParams({ lat: String(lat), lon: String(lng), limit: '1', lang: 'en' });
  const { body } = await getJson(`${base('GEO_SEARCH_URL', 'https://photon.komoot.io')}/reverse?${params}`, 'search');
  const feature = body?.features?.[0];
  return feature ? toPlace(feature) : null;
}

/* ── Routing ──────────────────────────────────────────── */

const PROFILES = { car: 'routed-car', bike: 'routed-bike', foot: 'routed-foot' };

function describeStep(step) {
  const { type, modifier } = step.maneuver || {};
  const road = step.name || step.ref || '';
  const onto = road ? ` onto ${road}` : '';
  switch (type) {
    case 'depart':
      return `Head ${modifier || 'out'}${road ? ` on ${road}` : ''}`;
    case 'arrive':
      return 'Arrive at your destination';
    case 'roundabout':
    case 'rotary':
      return `At the roundabout, take exit ${step.maneuver.exit ?? ''}${onto}`.replace(/\s+/g, ' ');
    case 'merge':
      return `Merge${onto}`;
    case 'fork':
      return `Keep ${modifier || 'ahead'} at the fork${onto}`;
    case 'end of road':
      return `At the end of the road, turn ${modifier}${onto}`;
    case 'continue':
    case 'new name':
      return `Continue${modifier && modifier !== 'straight' ? ` ${modifier}` : ''}${onto}`;
    default:
      return `${modifier ? `Turn ${modifier}` : 'Continue'}${onto}`;
  }
}

/**
 * A route through the stops in order (back to the first for a round trip), or in the best order
 * when asked (the first stop stays first). Returns up to three alternatives when asked (plain A→B only).
 */
export async function route({ mode, points, alternatives = false, roundTrip = false, optimize = false }) {
  const profile = PROFILES[mode];
  if (!profile) throw httpError(422, 'Choose driving, cycling or walking.');
  // Only "best order" may reorder stops; a plain round trip keeps them in order and returns to the first.
  const service = optimize ? 'trip' : 'route';
  const visit = service === 'route' && roundTrip ? [...points, points[0]] : points;
  const coords = visit.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const params = new URLSearchParams({ overview: 'full', geometries: 'geojson', steps: 'true' });
  if (service === 'trip') {
    params.set('roundtrip', String(roundTrip));
    params.set('source', 'first');
    if (!roundTrip) params.set('destination', 'last');
  } else if (alternatives && points.length === 2) {
    params.set('alternatives', '3');
  }
  const { body } = await getJson(`${base('GEO_ROUTER_URL', 'https://routing.openstreetmap.de')}/${profile}/${service}/v1/driving/${coords}?${params}`, 'routing');
  if (!body || body.code !== 'Ok') {
    const reason = body?.code === 'NoRoute' || body?.code === 'NoTrips' ? 'No route was found between these places.' : body?.message || 'The route could not be calculated.';
    throw httpError(422, reason);
  }
  const list = body.routes || body.trips || [];
  return {
    routes: list.map((r) => ({
      distance: r.distance, // metres
      duration: r.duration, // seconds
      geometry: r.geometry, // GeoJSON LineString
      legs: r.legs.map((leg) => ({
        distance: leg.distance,
        duration: leg.duration,
        steps: leg.steps
          .filter((s) => s.distance > 0 || s.maneuver?.type === 'arrive')
          .map((s) => ({ text: describeStep(s), distance: s.distance, duration: s.duration, lng: s.maneuver.location[0], lat: s.maneuver.location[1] })),
      })),
    })),
    // For a trip: the order the stops are visited in (index into the given points).
    order: service === 'trip' && body.waypoints ? body.waypoints.map((w, i) => ({ input: i, position: w.waypoint_index ?? i })).sort((a, b) => a.position - b.position).map((w) => w.input) : null,
    source: 'OSRM · routing.openstreetmap.de (FOSSGIS)',
  };
}

/* ── Travel-time areas (isochrones) ────────────────────── */

const COSTING = { car: 'auto', bike: 'bicycle', foot: 'pedestrian' };
const round6 = (n) => Math.round(n * 1e6) / 1e6;
const roundCoords = (c) => (typeof c[0] === 'number' ? [round6(c[0]), round6(c[1])] : c.map(roundCoords));

/**
 * Areas reachable from a point within each number of minutes (up to three, at most 60),
 * at typical speeds with no live traffic. Smallest first.
 */
export async function isochrone({ mode, lng, lat, minutes }) {
  const costing = COSTING[mode];
  if (!costing) throw httpError(422, 'Choose driving, cycling or walking.');
  const contours = [...new Set(minutes)].sort((a, b) => a - b).map((time) => ({ time }));
  const query = { locations: [{ lat: round6(lat), lon: round6(lng) }], costing, contours, polygons: true, denoise: 0.5, generalize: 25 };
  const url = `${base('GEO_ISOCHRONE_URL', 'https://valhalla1.openstreetmap.de')}/isochrone?json=${encodeURIComponent(JSON.stringify(query))}`;
  const { status, body } = await getJson(url, 'travel-time');
  if (status !== 200 || !Array.isArray(body?.features)) {
    throw httpError(422, body?.error_code === 171 || /no suitable edges/i.test(body?.error || '') ? 'No roads or paths were found near that point. Pick a point on a street.' : body?.error || 'The travel-time area could not be calculated.');
  }
  const areas = body.features
    .filter((f) => ['Polygon', 'MultiPolygon'].includes(f.geometry?.type))
    .map((f) => ({ minutes: f.properties?.contour, geometry: { type: f.geometry.type, coordinates: roundCoords(f.geometry.coordinates) } }))
    .sort((a, b) => a.minutes - b.minutes);
  return { mode, center: { lng, lat }, areas, source: 'Valhalla · valhalla1.openstreetmap.de (FOSSGIS)' };
}

/* ── Weather ──────────────────────────────────────────── */

const WEATHER_CODES = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  66: 'Freezing rain', 67: 'Heavy freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Light showers', 81: 'Showers', 82: 'Violent showers', 85: 'Snow showers', 86: 'Heavy snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with heavy hail',
};

/** Current conditions at a point, with the time they were measured. */
export async function weather({ lat, lng }) {
  const params = new URLSearchParams({
    latitude: lat.toFixed(3),
    longitude: lng.toFixed(3),
    current: 'temperature_2m,apparent_temperature,wind_speed_10m,precipitation,weather_code',
    timezone: 'UTC',
  });
  const { body } = await getJson(`${base('WEATHER_URL', 'https://api.open-meteo.com')}/v1/forecast?${params}`, 'weather');
  const c = body?.current;
  if (!c) throw httpError(502, 'The weather service returned no data.');
  return {
    observedAt: `${c.time}Z`,
    temperatureC: c.temperature_2m,
    feelsLikeC: c.apparent_temperature,
    windKmh: c.wind_speed_10m,
    precipitationMm: c.precipitation,
    conditions: WEATHER_CODES[c.weather_code] || 'Unknown',
    source: 'Open-Meteo (open-meteo.com)',
  };
}
