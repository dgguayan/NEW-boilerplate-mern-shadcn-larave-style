// Integration tests for /api/map (<db>_map_test). Search, routing and weather point at a local
// stand-in server, so no outside service is called.
import 'dotenv/config';
import http from 'node:http';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${uri.pathname.slice(1) || 'app'}_map_test`;
process.env.MONGO_URI = uri.toString();
process.env.NODE_ENV = 'test';

// Stand-in for Photon, OSRM and Open-Meteo; records what it was asked.
const upstream = { calls: [], failRouting: false };
const stub = http.createServer((req, res) => {
  upstream.calls.push({ url: req.url, agent: req.headers['user-agent'] });
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.url.startsWith('/api/')) {
    return send(200, {
      features: [
        { geometry: { type: 'Point', coordinates: [-73.9857, 40.7484] }, properties: { osm_type: 'W', osm_id: 1, name: 'Empire State Building', housenumber: '350', street: '5th Avenue', city: 'New York', osm_key: 'building', osm_value: 'office' } },
      ],
    });
  }
  if (req.url.startsWith('/reverse')) {
    return send(200, { features: [{ geometry: { type: 'Point', coordinates: [-73.98, 40.75] }, properties: { osm_type: 'N', osm_id: 2, street: 'W 34th St', housenumber: '20', city: 'New York' } }] });
  }
  if (req.url.includes('/route/v1/') || req.url.includes('/trip/v1/')) {
    if (upstream.failRouting) return send(400, { code: 'NoRoute', message: 'Impossible route' });
    const leg = { distance: 1000, duration: 600, steps: [
      { distance: 500, duration: 300, name: '5th Avenue', maneuver: { type: 'depart', modifier: 'north', location: [-73.98, 40.75] } },
      { distance: 500, duration: 300, name: 'W 59th St', maneuver: { type: 'turn', modifier: 'left', location: [-73.97, 40.76] } },
      { distance: 0, duration: 0, name: '', maneuver: { type: 'arrive', location: [-73.96, 40.77] } },
    ] };
    const r = { distance: 1000, duration: 600, geometry: { type: 'LineString', coordinates: [[-73.98, 40.75], [-73.96, 40.77]] }, legs: [leg] };
    return req.url.includes('/trip/') ? send(200, { code: 'Ok', trips: [r], waypoints: [{ waypoint_index: 0 }, { waypoint_index: 2 }, { waypoint_index: 1 }] }) : send(200, { code: 'Ok', routes: [r, r] });
  }
  if (req.url.startsWith('/isochrone')) {
    const q = JSON.parse(new URL(req.url, 'http://x').searchParams.get('json'));
    const square = (d) => [[[-73.98 - d, 40.75 - d], [-73.98 + d, 40.75 - d], [-73.98 + d, 40.75 + d], [-73.98 - d, 40.75 + d], [-73.98 - d, 40.75 - d]]];
    return send(200, { type: 'FeatureCollection', features: q.contours.map((c) => ({ properties: { contour: c.time }, geometry: { type: 'Polygon', coordinates: square(c.time / 1000) } })).reverse() });
  }
  if (req.url.startsWith('/v1/forecast')) {
    return send(200, { current: { time: '2026-11-29T15:00', temperature_2m: 7.5, apparent_temperature: 5, wind_speed_10m: 12, precipitation: 0, weather_code: 3 } });
  }
  send(404, {});
});

let server;
let base;
const tokens = {};

async function api(who, method, path, body) {
  const res = await fetch(`${base}/api/map${path}`, {
    method,
    headers: { Authorization: `Bearer ${tokens[who]}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  await new Promise((resolve) => stub.listen(0, resolve));
  const stubUrl = `http://127.0.0.1:${stub.address().port}`;
  process.env.GEO_SEARCH_URL = stubUrl;
  process.env.GEO_ROUTER_URL = stubUrl;
  process.env.WEATHER_URL = stubUrl;
  process.env.GEO_ISOCHRONE_URL = stubUrl;

  const { default: app } = await import('../app.js');
  const { default: Tenant } = await import('../models/Tenant.model.js');
  const { default: User } = await import('../models/User.model.js');
  const { signAccessToken } = await import('../utils/jwt.js');
  await mongoose.connect(process.env.MONGO_URI);
  await mongoose.connection.db.dropDatabase();
  const [acme, other] = await Tenant.create([{ name: 'Acme', slug: 'acme-map' }, { name: 'Other', slug: 'other-map' }]);
  for (const [key, role, tenant] of [['admin', 'admin', acme], ['manager', 'manager', acme], ['manager2', 'manager', acme], ['u1', 'user', acme], ['u2', 'user', acme], ['outsider', 'admin', other]]) {
    const user = await User.create({ name: key, email: `${key}@map.test`, passwordHash: 'x'.repeat(60), role, tenantId: tenant._id });
    tokens[key] = signAccessToken({ userId: user._id, tenantId: tenant._id, role });
  }
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.close();
  stub.close();
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

const place = (name, lng, lat, extra) => ({ name, category: 'landmark', lng, lat, ...extra });

test('workspace locations: managers add, users read, owners and admins edit', async () => {
  assert.equal((await api('u1', 'POST', '/locations', place('Nope', -73.98, 40.75))).status, 403);
  const created = await api('manager', 'POST', '/locations', place('Empire State Building', -73.9857, 40.7484, { address: '350 5th Ave' }));
  assert.equal(created.status, 201);
  const { id } = created.body.data.location;

  const list = (await api('u1', 'GET', '/locations')).body.data;
  assert.equal(list.canManage, false);
  assert.deepEqual(list.locations.map((l) => [l.name, l.lng, l.lat, l.canEdit]), [['Empire State Building', -73.9857, 40.7484, false]]);

  assert.equal((await api('manager2', 'PUT', `/locations/${id}`, { name: 'Changed' })).status, 403);
  assert.equal((await api('admin', 'PUT', `/locations/${id}`, { description: 'Art Deco skyscraper' })).status, 200);
  assert.equal((await api('outsider', 'GET', '/locations')).body.data.locations.length, 0);

  // Bounding box: [west, south, east, north]
  await api('manager', 'POST', '/locations', place('Statue of Liberty', -74.0445, 40.6892));
  const midtown = (await api('u1', 'GET', '/locations?bbox=-74.0,40.74,-73.97,40.76')).body.data.locations;
  assert.deepEqual(midtown.map((l) => l.name), ['Empire State Building']);

  assert.equal((await api('manager', 'POST', '/locations', place('Bad', -200, 40))).status, 422);
});

test('import validates every row and is managers-only', async () => {
  const items = [place('A', -73.9, 40.7), place('B', -73.91, 40.71, { category: 'park', tags: ['Outdoors'] })];
  assert.equal((await api('u1', 'POST', '/locations/import', { items })).status, 403);
  const ok = await api('manager', 'POST', '/locations/import', { items });
  assert.equal(ok.status, 201);
  assert.deepEqual(ok.body.data.locations.map((l) => [l.name, l.source, l.tags]), [['A', 'import', []], ['B', 'import', ['outdoors']]]);
  const bad = await api('manager', 'POST', '/locations/import', { items: [place('C', -73.9, 95)] });
  assert.equal(bad.status, 422);
});

test('collections are private by default; shared ones are read-only and copyable', async () => {
  const created = await api('u1', 'POST', '/collections', { name: 'Weekend ideas' });
  assert.equal(created.status, 201);
  const id = created.body.data.item.id;
  assert.equal(created.body.data.item.visibility, 'private');

  const added = await api('u1', 'POST', `/collections/${id}/places`, { name: 'Prospect Park', lng: -73.969, lat: 40.6602, note: 'Sunday picnic' });
  assert.equal(added.body.data.item.places[0].note, 'Sunday picnic');

  // Private: another person can't see it, and learns nothing about it.
  assert.equal((await api('u2', 'GET', '/collections')).body.data.items.length, 0);
  assert.equal((await api('u2', 'GET', `/collections/${id}`)).status, 404);
  assert.equal((await api('u2', 'PUT', `/collections/${id}`, { name: 'Mine now' })).status, 404);

  // Shared with the workspace: visible, but only the owner edits; others can copy.
  await api('u1', 'PUT', `/collections/${id}`, { visibility: 'workspace' });
  const seen = (await api('u2', 'GET', '/collections')).body.data.items;
  assert.deepEqual(seen.map((c) => [c.name, c.isMine, c.owner.name]), [['Weekend ideas', false, 'u1']]);
  assert.equal((await api('u2', 'PUT', `/collections/${id}`, { name: 'Mine now' })).status, 403);
  assert.equal((await api('u2', 'POST', `/collections/${id}/places`, { name: 'X', lng: 0, lat: 0 })).status, 403);
  const copy = await api('u2', 'POST', `/collections/${id}/copy`);
  assert.equal(copy.status, 201);
  assert.equal(copy.body.data.item.visibility, 'private');
  assert.equal(copy.body.data.item.places.length, 1);

  const placeId = added.body.data.item.places[0].id;
  assert.equal((await api('u1', 'PUT', `/collections/${id}/places/${placeId}`, { note: 'Bring a ball' })).body.data.item.places[0].note, 'Bring a ball');
  assert.equal((await api('u1', 'DELETE', `/collections/${id}/places/${placeId}`)).body.data.item.places.length, 0);
});

test('the same catalog place is saved once per collection', async () => {
  const loc = (await api('manager', 'POST', '/locations', place('Bryant Park', -73.9832, 40.7536))).body.data.location;
  const col = (await api('u1', 'POST', '/collections', { name: 'Parks' })).body.data.item;
  const body = { locationId: loc.id, name: loc.name, lng: loc.lng, lat: loc.lat };
  assert.equal((await api('u1', 'POST', `/collections/${col.id}/places`, body)).status, 200);
  const again = await api('u1', 'POST', `/collections/${col.id}/places`, body);
  assert.equal(again.status, 409);
  assert.match(again.body.message, /already in “Parks”/);
});

test('routes and drawings validate their geometry', async () => {
  const stops = [{ name: 'A', point: { lng: -73.98, lat: 40.75 } }, { name: 'B', point: { lng: -73.96, lat: 40.77 } }];
  assert.equal((await api('u1', 'POST', '/routes', { name: 'Walk', route: { mode: 'foot', stops } })).status, 201);
  assert.equal((await api('u1', 'POST', '/routes', { name: 'One stop', route: { mode: 'foot', stops: stops.slice(0, 1) } })).status, 422);
  assert.equal((await api('u1', 'POST', '/routes', { name: 'Boat', route: { mode: 'boat', stops } })).status, 422);

  const square = { type: 'Polygon', coordinates: [[[-74, 40.7], [-73.9, 40.7], [-73.9, 40.8], [-74, 40.8], [-74, 40.7]]] };
  const drawing = await api('u1', 'POST', '/drawings', { name: 'Zone', color: '#059669', drawing: { shape: 'polygon', geometry: square } });
  assert.equal(drawing.status, 201);
  assert.equal(drawing.body.data.item.drawing.geometry.type, 'Polygon');
  const hidden = await api('u1', 'PUT', `/drawings/${drawing.body.data.item.id}`, { drawing: { ...drawing.body.data.item.drawing, hidden: true } });
  assert.equal(hidden.body.data.item.drawing.hidden, true);
  assert.equal((await api('u1', 'POST', '/drawings', { name: 'Broken', drawing: { shape: 'polygon', geometry: { type: 'Polygon', coordinates: [[[-74, 40.7], [-73.9, 40.7]]] } } })).status, 422);
  assert.equal((await api('u1', 'POST', '/drawings', { name: 'Off map', drawing: { shape: 'point', geometry: { type: 'Point', coordinates: [500, 0] } } })).status, 422);
});

test('geo: search, reverse, route and weather go through the server with a generic agent', async () => {
  upstream.calls.length = 0;
  const found = await api('u1', 'GET', '/geo/search?q=empire&lat=40.75&lng=-73.98');
  assert.equal(found.status, 200);
  assert.deepEqual(found.body.data.results.map((r) => [r.name, r.address]), [['Empire State Building', '350 5th Avenue, New York']]);
  assert.match(upstream.calls[0].url, /q=empire.*lat=40\.75.*lon=-73\.98/);
  assert.equal(upstream.calls[0].agent, 'MERN-Multitenant-Map/1.0');

  // Cached: the same search doesn't reach the service again.
  await api('u2', 'GET', '/geo/search?q=empire&lat=40.75&lng=-73.98');
  assert.equal(upstream.calls.length, 1);

  const here = await api('u1', 'GET', '/geo/reverse?lat=40.75&lng=-73.98');
  assert.equal(here.body.data.place.name, '20 W 34th St');

  const route = await api('u1', 'POST', '/geo/route', { mode: 'foot', points: [{ lng: -73.98, lat: 40.75 }, { lng: -73.96, lat: 40.77 }], alternatives: true });
  assert.equal(route.status, 200);
  assert.equal(route.body.data.routes.length, 2);
  assert.deepEqual(route.body.data.routes[0].legs[0].steps.map((s) => s.text), ['Head north on 5th Avenue', 'Turn left onto W 59th St', 'Arrive at your destination']);
  assert.match(upstream.calls.at(-1).url, /routed-foot\/route\/v1\/.*alternatives=3/);

  const three = [{ lng: -74, lat: 40.7 }, { lng: -73.99, lat: 40.71 }, { lng: -73.98, lat: 40.72 }];
  // A round trip keeps the stops in order and comes back to the first.
  const loop = await api('u1', 'POST', '/geo/route', { mode: 'bike', roundTrip: true, points: three });
  assert.equal(loop.body.data.order, null);
  assert.match(upstream.calls.at(-1).url, /routed-bike\/route\/v1\/driving\/-74\.000000,40\.700000;.*;-74\.000000,40\.700000\?/);
  // Only "best order" reorders.
  const trip = await api('u1', 'POST', '/geo/route', { mode: 'bike', roundTrip: true, optimize: true, points: three });
  assert.deepEqual(trip.body.data.order, [0, 2, 1]);
  assert.match(upstream.calls.at(-1).url, /routed-bike\/trip\/v1\/.*roundtrip=true/);

  upstream.failRouting = true;
  const none = await api('u1', 'POST', '/geo/route', { mode: 'car', points: [{ lng: -73.9, lat: 40.7 }, { lng: 2.35, lat: 48.85 }] });
  assert.equal(none.status, 422);
  assert.match(none.body.message, /No route was found/);
  upstream.failRouting = false;

  const wx = await api('u1', 'GET', '/geo/weather?lat=40.75&lng=-73.98');
  assert.deepEqual([wx.body.data.conditions, wx.body.data.temperatureC, wx.body.data.observedAt], ['Overcast', 7.5, '2026-11-29T15:00Z']);

  assert.equal((await api('u1', 'GET', '/geo/search?q=')).status, 422);
  assert.equal((await api('u1', 'GET', '/geo/reverse?lat=91&lng=0')).status, 422);
});

test('travel-time areas: smallest first, validated, through the server', async () => {
  const res = await api('u1', 'POST', '/geo/isochrone', { mode: 'foot', lng: -73.98, lat: 40.75, minutes: [15, 5, 10] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.areas.map((a) => a.minutes), [5, 10, 15]);
  const call = upstream.calls.at(-1);
  assert.match(call.url, /^\/isochrone\?json=/);
  assert.equal(JSON.parse(new URL(call.url, 'http://x').searchParams.get('json')).costing, 'pedestrian');
  assert.equal(call.agent, 'MERN-Multitenant-Map/1.0');
  assert.equal((await api('u1', 'POST', '/geo/isochrone', { mode: 'foot', lng: -73.98, lat: 40.75, minutes: [5, 10, 15, 20] })).status, 422);
  assert.equal((await api('u1', 'POST', '/geo/isochrone', { mode: 'foot', lng: -73.98, lat: 40.75, minutes: [90] })).status, 422);
});

test('live sharing: opt-in, timed, visible to the workspace only, and stoppable', async () => {
  assert.equal((await api('u1', 'PUT', '/live/share', { lng: -73.99, lat: 40.73 })).status, 422); // no duration yet
  const started = await api('u1', 'PUT', '/live/share', { lng: -73.99, lat: 40.73, accuracy: 12, minutes: 15 });
  assert.equal(started.status, 200);
  assert.equal(started.body.data.started, true);
  const minutesLeft = (new Date(started.body.data.share.expiresAt) - Date.now()) / 60000;
  assert.ok(minutesLeft > 14 && minutesLeft <= 15);
  assert.equal((await api('u1', 'PUT', '/live/share', { lng: -73.991, lat: 40.731, accuracy: 8 })).body.data.started, false);
  assert.equal((await api('u1', 'PUT', '/live/share', { lng: -73.99, lat: 40.73, minutes: 7 })).status, 422);
  // Extending adds to the time left (15 + 60 min), never shortens it.
  const extended = await api('u1', 'PUT', '/live/share', { lng: -73.991, lat: 40.731, accuracy: 8, minutes: 60, extend: true });
  const left = (new Date(extended.body.data.share.expiresAt) - Date.now()) / 60000;
  assert.ok(left > 74 && left <= 75, `left ${left}`);

  const seen = (await api('u2', 'GET', '/live')).body.data;
  assert.deepEqual(seen.people.map((p) => [p.name, p.lng, p.lat, p.accuracy, p.lastSeen]), [['u1', -73.991, 40.731, 8, false]]);
  assert.equal(seen.me, null);
  assert.ok(seen.members.some((m) => m.name === 'u2 (you)'));
  assert.equal((await api('u1', 'GET', '/live')).body.data.me.lng, -73.991);
  assert.equal((await api('outsider', 'GET', '/live')).body.data.people.length, 0);

  assert.equal((await api('u1', 'DELETE', '/live/share')).status, 200);
  assert.equal((await api('u2', 'GET', '/live')).body.data.people.length, 0);
  // An "extend" that arrives after Stop doesn't start a new share.
  assert.equal((await api('u1', 'PUT', '/live/share', { lng: -73.99, lat: 40.73, minutes: 60, extend: true })).status, 409);
  assert.equal((await api('u2', 'GET', '/live')).body.data.people.length, 0);
});

test('boundary alerts: fire on enter and leave for people who share, once per change', async () => {
  const { default: Notification } = await import('../models/Notification.model.js');
  const square = [[[-73.99, 40.74], [-73.97, 40.74], [-73.97, 40.76], [-73.99, 40.76], [-73.99, 40.74]]];
  const zone = (await api('u2', 'POST', '/drawings', { name: 'Midtown zone', drawing: { shape: 'polygon', geometry: { type: 'Polygon', coordinates: square } } })).body.data.item;
  const line = (await api('u2', 'POST', '/drawings', { name: 'A line', drawing: { shape: 'line', geometry: { type: 'LineString', coordinates: [[-73.99, 40.74], [-73.97, 40.76]] } } })).body.data.item;

  assert.equal((await api('u2', 'POST', '/alerts', { drawingId: line.id })).status, 422);
  assert.equal((await api('u1', 'POST', '/alerts', { drawingId: zone.id })).status, 404); // someone else's private area
  const created = await api('u2', 'POST', '/alerts', { drawingId: zone.id, trigger: 'both' });
  assert.equal(created.status, 201);
  assert.equal((await api('u2', 'POST', '/alerts', { drawingId: zone.id })).status, 409);

  const alertsFor = () => Notification.find({ type: 'map_boundary' }).sort({ createdAt: 1 }).lean();
  // Starting outside only sets the baseline; starting inside wouldn't report "entered" either.
  await api('u1', 'PUT', '/live/share', { lng: -74.01, lat: 40.7, accuracy: 10, minutes: 60 });
  assert.equal((await alertsFor()).length, 0);
  assert.deepEqual((await api('u1', 'GET', '/live')).body.data.watchingMe, [{ owner: 'u2', area: 'Midtown zone', trigger: 'both', anyone: true }]);

  // A rough fix inside the area is ignored.
  await api('u1', 'PUT', '/live/share', { lng: -73.98, lat: 40.75, accuracy: 900 });
  assert.equal((await alertsFor()).length, 0);
  await api('u1', 'PUT', '/live/share', { lng: -73.98, lat: 40.75, accuracy: 15 });
  await api('u1', 'PUT', '/live/share', { lng: -73.981, lat: 40.751, accuracy: 15 }); // still inside: nothing new
  await api('u1', 'PUT', '/live/share', { lng: -74.01, lat: 40.7, accuracy: 15 });
  let sent = await alertsFor();
  assert.deepEqual(sent.map((n) => n.title), ['u1 entered “Midtown zone”', 'u1 left “Midtown zone”']);
  assert.equal(String(sent[0].userId), (await api('u2', 'GET', '/live')).body.data.members.find((m) => m.name === 'u2 (you)').id);
  assert.equal(sent[0].link, '/map?panel=live'); // no coordinates kept in notifications

  // Back in within the same few minutes: the same change isn't sent twice.
  await api('u1', 'PUT', '/live/share', { lng: -73.98, lat: 40.75, accuracy: 15 });
  assert.equal((await alertsFor()).length, 2);

  // The owner's own movements don't trigger an "anyone" alert.
  await api('u2', 'PUT', '/live/share', { lng: -74.01, lat: 40.7, minutes: 15 });
  await api('u2', 'PUT', '/live/share', { lng: -73.98, lat: 40.75 });
  assert.equal((await alertsFor()).length, 2);

  // Paused alerts stay quiet; deleting the area removes its alerts.
  assert.equal((await api('u2', 'PUT', `/alerts/${created.body.data.alert.id}`, { active: false })).status, 200);
  await api('u1', 'PUT', '/live/share', { lng: -74.01, lat: 40.7, accuracy: 15 });
  assert.equal((await alertsFor()).length, 2);
  assert.equal((await api('u1', 'PUT', `/alerts/${created.body.data.alert.id}`, { active: true })).status, 404);
  await api('u2', 'DELETE', `/drawings/${zone.id}`);
  assert.deepEqual((await api('u2', 'GET', '/live')).body.data.alerts, []);
  await api('u1', 'DELETE', '/live/share');
  await api('u2', 'DELETE', '/live/share');
});
