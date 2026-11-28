/**
 * Map seed
 * Usage: npm run seed:map   (run `npm run seed` first — it creates the Acme tenant and users)
 *
 * Replaces the Acme tenant's map data with a New York City sample:
 *  - 46 locations in 11 categories. Real public places use their real coordinates and plain,
 *    factual descriptions — no ratings, opening hours, accessibility claims or live conditions.
 *    Acme's offices, warehouse and hubs are fictional and marked as such.
 *  - Edge cases: a dense Midtown cluster, a very long name, a place with only the required fields
 *  - Routes (walking, cycling, driving, a round trip) — stored as stops; the line is calculated
 *    by the router when opened, never stored as if it were live
 *  - Collections (private and shared), and drawn service areas, a radius, a path and a zone
 *
 * Calendar, users and projects are not touched.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import Tenant from '../models/Tenant.model.js';
import User from '../models/User.model.js';
import MapLocation from '../models/MapLocation.model.js';
import MapItem from '../models/MapItem.model.js';

// [name, category, lat, lng, address, description, tags]
const PLACES = [
  ['Central Park', 'park', 40.7829, -73.9654, 'Manhattan, New York, NY', 'Large public park in the middle of Manhattan, between 59th and 110th Streets.', ['outdoors', 'walking']],
  ['Statue of Liberty', 'landmark', 40.6892, -74.0445, 'Liberty Island, New York, NY', 'Copper statue on Liberty Island in New York Harbor, reached by ferry.', ['harbor', 'monument']],
  ['Empire State Building', 'landmark', 40.7484, -73.9857, '350 5th Ave, New York, NY 10118', 'Art Deco skyscraper in Midtown Manhattan, completed in 1931.', ['skyscraper', 'midtown']],
  ['Brooklyn Bridge', 'landmark', 40.7061, -73.9969, 'Brooklyn Bridge, New York, NY', 'Suspension bridge over the East River between Manhattan and Brooklyn, with a pedestrian walkway.', ['bridge', 'walking']],
  ['Times Square', 'landmark', 40.758, -73.9855, 'Manhattan, New York, NY 10036', 'Commercial intersection and plaza in Midtown Manhattan.', ['midtown', 'plaza']],
  ['Grand Central Terminal', 'transit', 40.7527, -73.9772, '89 E 42nd St, New York, NY 10017', 'Commuter rail terminal in Midtown Manhattan, served by Metro-North Railroad and the subway.', ['rail', 'midtown']],
  ['Museum of Modern Art (MoMA)', 'museum', 40.7614, -73.9776, '11 W 53rd St, New York, NY 10019', 'Museum of modern and contemporary art in Midtown Manhattan.', ['art', 'midtown']],
  ['The Metropolitan Museum of Art', 'museum', 40.7794, -73.9632, '1000 5th Ave, New York, NY 10028', 'Art museum on the eastern edge of Central Park.', ['art']],
  ['American Museum of Natural History', 'museum', 40.7813, -73.974, '200 Central Park West, New York, NY 10024', 'Natural history museum on the Upper West Side.', ['science', 'family']],
  ['The High Line', 'park', 40.748, -74.0048, 'New York, NY 10011', 'Elevated linear park built on a former freight rail line on Manhattan’s West Side.', ['outdoors', 'walking']],
  ['One World Trade Center', 'landmark', 40.7127, -74.0134, '285 Fulton St, New York, NY 10007', 'Skyscraper in Lower Manhattan.', ['skyscraper', 'downtown']],
  ['National September 11 Memorial', 'landmark', 40.7115, -74.0134, '180 Greenwich St, New York, NY 10007', 'Memorial pools on the footprints of the original Twin Towers.', ['memorial', 'downtown']],
  ['Bryant Park', 'park', 40.7536, -73.9832, 'New York, NY 10018', 'Public park in Midtown Manhattan behind the New York Public Library.', ['midtown', 'outdoors']],
  ['New York Public Library – Stephen A. Schwarzman Building', 'education', 40.7532, -73.9822, '476 5th Ave, New York, NY 10018', 'The New York Public Library’s main branch building on Fifth Avenue.', ['library', 'midtown']],
  ['Washington Square Park', 'park', 40.7308, -73.9973, 'New York, NY 10012', 'Public park in Greenwich Village, known for its arch and fountain.', ['outdoors']],
  ['Prospect Park', 'park', 40.6602, -73.969, 'Brooklyn, NY', 'Large public park in Brooklyn.', ['outdoors', 'cycling']],
  ['Brooklyn Museum', 'museum', 40.6712, -73.9636, '200 Eastern Pkwy, Brooklyn, NY 11238', 'Art museum in Brooklyn next to Prospect Park.', ['art']],
  ['Coney Island Boardwalk', 'park', 40.5755, -73.9707, 'Coney Island, Brooklyn, NY', 'Beachfront boardwalk in southern Brooklyn.', ['beach', 'outdoors']],
  ['Yankee Stadium', 'sports', 40.8296, -73.9262, '1 E 161st St, Bronx, NY 10451', 'Baseball stadium in the Bronx.', ['baseball']],
  ['Jacob K. Javits Convention Center', 'venue', 40.7577, -74.0022, '429 11th Ave, New York, NY 10001', 'Convention center on Manhattan’s West Side.', ['conference', 'midtown']],
  ['Penn Station', 'transit', 40.7506, -73.9935, '8th Ave & W 31st St, New York, NY 10001', 'Rail station in Midtown Manhattan served by Amtrak, LIRR, NJ Transit and the subway.', ['rail', 'midtown']],
  ['Flatiron Building', 'landmark', 40.7411, -73.9897, '175 5th Ave, New York, NY 10010', 'Triangular early skyscraper at Fifth Avenue and Broadway.', ['architecture']],
  ['Chelsea Market', 'food', 40.7424, -74.0061, '75 9th Ave, New York, NY 10011', 'Indoor food hall and shopping arcade in Chelsea.', ['food hall']],
  ['Rockefeller Center', 'landmark', 40.7587, -73.9787, '45 Rockefeller Plaza, New York, NY 10111', 'Complex of commercial buildings in Midtown Manhattan.', ['midtown', 'plaza']],
  ['The Battery', 'park', 40.7033, -74.017, 'New York, NY 10004', 'Park at the southern tip of Manhattan with views of the harbor.', ['harbor', 'outdoors']],
  ['Whitehall Terminal (Staten Island Ferry)', 'transit', 40.7014, -74.0131, '4 South St, New York, NY 10004', 'Manhattan terminal of the Staten Island Ferry.', ['ferry']],
  ['Brooklyn Bridge Park', 'park', 40.7003, -73.9967, 'Brooklyn, NY 11201', 'Waterfront park along the East River in Brooklyn.', ['outdoors', 'waterfront']],
  ['DUMBO', 'landmark', 40.7033, -73.9881, 'Brooklyn, NY 11201', 'Brooklyn neighborhood between the Manhattan and Brooklyn Bridges.', ['neighborhood']],
  ['Hudson Yards', 'venue', 40.7536, -74.0007, 'New York, NY 10001', 'Mixed-use development on Manhattan’s West Side.', ['midtown']],
  ['Columbia University', 'education', 40.8075, -73.9626, '116th St & Broadway, New York, NY 10027', 'University campus in Morningside Heights.', ['campus']],
  ['Bronx Zoo', 'park', 40.8506, -73.877, '2300 Southern Blvd, Bronx, NY 10460', 'Zoo in the Bronx.', ['family', 'outdoors']],
  ['New York Botanical Garden', 'park', 40.8623, -73.8804, '2900 Southern Blvd, Bronx, NY 10458', 'Botanical garden in the Bronx.', ['garden', 'outdoors']],
  ['Unisphere, Flushing Meadows Corona Park', 'landmark', 40.7465, -73.8452, 'Queens, NY 11368', 'Stainless-steel globe in Flushing Meadows Corona Park.', ['monument', 'queens']],
  ['LaGuardia Airport (LGA)', 'airport', 40.7769, -73.874, 'Queens, NY 11371', 'Airport in Queens.', ['flights']],
  ['John F. Kennedy International Airport (JFK)', 'airport', 40.6413, -73.7781, 'Queens, NY 11430', 'International airport in southern Queens.', ['flights']],
  ['Union Square', 'park', 40.7359, -73.9911, 'New York, NY 10003', 'Public square at 14th Street and Broadway.', ['plaza']],
  ['Chrysler Building', 'landmark', 40.7516, -73.9755, '405 Lexington Ave, New York, NY 10174', 'Art Deco skyscraper on the East Side of Midtown.', ['architecture', 'midtown']],
  ['Lincoln Center', 'venue', 40.7725, -73.9835, '10 Lincoln Center Plaza, New York, NY 10023', 'Performing arts complex on the Upper West Side.', ['performing arts']],
  ['Apollo Theater', 'venue', 40.81, -73.95, '253 W 125th St, New York, NY 10027', 'Music hall on 125th Street in Harlem.', ['music']],
  ['The Met Cloisters', 'museum', 40.8649, -73.9317, '99 Margaret Corbin Dr, New York, NY 10040', 'Museum of medieval art in Fort Tryon Park.', ['art', 'medieval']],
];

// Fictional places for the demo — never presented as real businesses.
const FICTIONAL = [
  ['Acme HQ', 'office', 40.7505, -73.9934, '100 Main St, Floor 3 (fictional address)', 'Acme’s fictional head office, used by the calendar’s sample events (Boardroom, Studio).', ['acme', 'office'], [{ label: 'Rooms', value: 'Boardroom, Studio, Focus room' }]],
  ['Acme Brooklyn Warehouse', 'service', 40.6782, -73.9442, 'Brooklyn, NY (fictional)', 'Fictional warehouse that serves the Brooklyn delivery area.', ['acme', 'logistics'], []],
  ['Acme Queens Pickup Point', 'service', 40.7282, -73.7949, 'Queens, NY (fictional)', 'Fictional parcel pickup point.', ['acme', 'logistics'], []],
  ['Acme Midtown Delivery Hub', 'service', 40.7549, -73.984, 'Manhattan, NY (fictional)', 'Fictional delivery hub for Midtown orders.', ['acme', 'logistics'], []],
  // Edge cases: a very long name, and a place with only the required details.
  ['Acme Community Learning, Coworking and Innovation Center for Neighborhood Small Businesses (Upper West Side Annex)', 'education', 40.7870, -73.9754, 'Manhattan, NY (fictional)', 'Fictional site with a very long name, to show how long names wrap and truncate.', ['acme'], []],
  ['Pin without details', 'other', 40.7190, -73.9600, '', '', [], []],
];

const at = (name, list) => list.find((l) => l.name === name);

/** A circle as a 64-point polygon (for drawings saved with a centre and radius). */
function circlePolygon(lng, lat, radiusM, steps = 64) {
  const R = 6_371_008.8;
  const d = radiusM / R;
  const φ1 = (lat * Math.PI) / 180;
  const λ1 = (lng * Math.PI) / 180;
  const ring = [];
  for (let i = 0; i <= steps; i++) {
    const θ = (2 * Math.PI * i) / steps;
    const φ2 = Math.asin(Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(θ));
    const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(d) * Math.cos(φ1), Math.cos(d) - Math.sin(φ1) * Math.sin(φ2));
    ring.push([+((λ2 * 180) / Math.PI).toFixed(6), +((φ2 * 180) / Math.PI).toFixed(6)]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

async function main() {
  await mongoose.connect(process.env.MONGO_URI);
  const tenant = await Tenant.findOne({ slug: 'acme' });
  if (!tenant) throw new Error('Tenant "acme" not found. Run `npm run seed` first.');
  const admin = await User.findOne({ tenantId: tenant._id, role: 'admin' });
  const manager = await User.findOne({ tenantId: tenant._id, role: 'manager' });
  const user = await User.findOne({ tenantId: tenant._id, role: 'user' });

  await Promise.all([MapLocation.deleteMany({ tenantId: tenant._id }), MapItem.deleteMany({ tenantId: tenant._id })]);

  const docs = await MapLocation.insertMany([
    ...PLACES.map(([name, category, lat, lng, address, description, tags]) => ({
      tenantId: tenant._id, name, category, location: { type: 'Point', coordinates: [lng, lat] }, address, description, tags,
      source: 'demo', fictional: false, createdBy: admin._id,
      details: [{ label: 'About this entry', value: 'Sample data — check opening hours and access with the venue.' }],
    })),
    ...FICTIONAL.map(([name, category, lat, lng, address, description, tags, details]) => ({
      tenantId: tenant._id, name, category, location: { type: 'Point', coordinates: [lng, lat] }, address, description, tags,
      details, source: 'demo', fictional: true, createdBy: admin._id,
      ...(category === 'office' && { imageUrl: '/images/calendar/workshop.svg' }),
    })),
  ]);
  const places = docs.map((d) => ({ id: d._id, name: d.name, lng: d.location.coordinates[0], lat: d.location.coordinates[1] }));
  const stop = (name) => {
    const p = at(name, places);
    return { name: p.name, point: { lng: p.lng, lat: p.lat }, locationId: p.id };
  };
  const saved = (name, note = '') => {
    const p = at(name, places);
    return { locationId: p.id, name: p.name, point: { lng: p.lng, lat: p.lat }, note };
  };
  const owned = (owner, kind, extra) => ({ tenantId: tenant._id, ownerId: owner._id, kind, demo: true, ...extra });

  const hq = at('Acme HQ', places);
  const items = [
    // Routes: stops only. Distances and lines come from the router when a route is opened.
    owned(admin, 'route', { name: 'Midtown museum walk', color: '#7c3aed', visibility: 'workspace', description: 'MoMA, then along Central Park to the Met and the natural history museum.',
      route: { mode: 'foot', stops: [stop('Museum of Modern Art (MoMA)'), stop('The Metropolitan Museum of Art'), stop('American Museum of Natural History')] } }),
    owned(admin, 'route', { name: 'Lower Manhattan bike loop', color: '#059669', visibility: 'workspace', description: 'A round trip from the Battery past the memorial and the bridge.',
      route: { mode: 'bike', roundTrip: true, stops: [stop('The Battery'), stop('National September 11 Memorial'), stop('Brooklyn Bridge'), stop('Washington Square Park')] } }),
    owned(manager, 'route', { name: 'JFK to the SaaS Summit', color: '#2563eb', visibility: 'private', description: 'Airport pickup to the Javits Center (the calendar’s sample conference).',
      route: { mode: 'car', stops: [stop('John F. Kennedy International Airport (JFK)'), stop('Jacob K. Javits Convention Center')] } }),
    owned(admin, 'route', { name: 'Brooklyn waterfront and park', color: '#db2777', visibility: 'private',
      route: { mode: 'bike', stops: [stop('DUMBO'), stop('Brooklyn Bridge Park'), stop('Prospect Park'), stop('Brooklyn Museum')] } }),

    // Collections
    owned(admin, 'collection', { name: 'Team favorites', color: '#f59e0b', visibility: 'workspace', description: 'Places the team likes for offsites and visitors.',
      places: [saved('Chelsea Market', 'Easy lunch near the office'), saved('The High Line'), saved('Bryant Park', 'Good for summer team lunches'), saved('Hudson Yards')] }),
    owned(admin, 'collection', { name: 'Client visit spots', color: '#2563eb', visibility: 'private',
      places: [saved('Acme HQ', 'Main office — Boardroom on floor 3'), saved('Jacob K. Javits Convention Center'), saved('Rockefeller Center')] }),
    owned(user, 'collection', { name: 'Weekend ideas', color: '#16a34a', visibility: 'private',
      places: [saved('Prospect Park'), saved('Coney Island Boardwalk'), saved('New York Botanical Garden')] }),

    // Drawings: service areas (demo shapes, approximate), a radius, a path and an event zone
    owned(admin, 'drawing', { name: 'Manhattan delivery zone (demo)', color: '#2563eb', visibility: 'workspace', description: 'Approximate demo service area, drawn by hand.',
      drawing: { shape: 'polygon', fillOpacity: 0.15, geometry: { type: 'Polygon', coordinates: [[[-74.0188, 40.7003], [-74.0095, 40.7536], [-73.9952, 40.7752], [-73.9721, 40.7647], [-73.9708, 40.7425], [-73.9736, 40.7275], [-73.9776, 40.7106], [-74.0039, 40.7027], [-74.0188, 40.7003]]] } } }),
    owned(admin, 'drawing', { name: 'Brooklyn service area (demo)', color: '#059669', visibility: 'workspace', description: 'Approximate demo service area around the warehouse.',
      drawing: { shape: 'polygon', fillOpacity: 0.15, geometry: { type: 'Polygon', coordinates: [[[-73.9999, 40.7015], [-73.9541, 40.7119], [-73.9178, 40.6866], [-73.9246, 40.6531], [-73.9664, 40.6426], [-73.9939, 40.6612], [-73.9999, 40.7015]]] } } }),
    owned(admin, 'drawing', { name: '3 km from Acme HQ', color: '#f59e0b', visibility: 'workspace', description: 'Walking-distance radius around the office.',
      drawing: { shape: 'circle', radius: 3000, fillOpacity: 0.08, geometry: circlePolygon(hq.lng, hq.lat, 3000) } }),
    owned(manager, 'drawing', { name: 'Proposed shuttle path (demo)', color: '#db2777', visibility: 'private',
      drawing: { shape: 'line', geometry: { type: 'LineString', coordinates: [[hq.lng, hq.lat], [-74.0022, 40.7577], [-73.9935, 40.7506], [hq.lng, hq.lat]] } } }),
    owned(admin, 'drawing', { name: 'Hudson Yards event zone (demo)', color: '#7c3aed', visibility: 'workspace',
      drawing: { shape: 'rectangle', fillOpacity: 0.12, geometry: { type: 'Polygon', coordinates: [[[-74.0045, 40.7515], [-73.9985, 40.7515], [-73.9985, 40.7560], [-74.0045, 40.7560], [-74.0045, 40.7515]]] } } }),
  ];
  await MapItem.insertMany(items);

  const counts = (kind) => items.filter((i) => i.kind === kind).length;
  console.log(
    `Seeded ${docs.length} locations (${FICTIONAL.length} fictional), ${counts('route')} routes, ${counts('collection')} collections ` +
      `and ${counts('drawing')} drawings for ${tenant.name}.`
  );
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err.message);
  await mongoose.disconnect();
  process.exit(1);
});
