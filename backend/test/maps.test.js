// Map integration: smarter checkpoint choice, OpenStreetMap + Google providers (with a fake network).
import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import { config } from '../src/config.js';
import { haversineKm } from '../src/lib/geo.js';
import { setFetch } from '../src/services/googleMaps.js';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => { setNow(null); setFetch(null); });

const MSA = () => ids.dest('MSA University');
const MSA_PT = { lat: 29.997, lng: 30.96 };
const book = (api, tok, body = {}) =>
  as(api, tok).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA(), ...body });

// Places used by the fake map services: one on the way to MSA, one behind (away from MSA).
const ON_THE_WAY = { id: 'way', name: 'Hosary Plaza Mall', lat: 29.9740, lng: 30.9400 };
const BEHIND = { id: 'behind', name: 'Old Southern Station', lat: 29.9300, lng: 30.9000 };

/** Drive time model for the fake router: ~40 km/h on roads 1.3× longer than straight lines. */
const leg = (a, b) => { const km = haversineKm(a, b) * 1.3; return { seconds: Math.round((km / 40) * 3600), meters: Math.round(km * 1000) }; };

function fakeNetwork(calls) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const json = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o), arrayBuffer: async () => new ArrayBuffer(0) });
    const u = String(url);
    if (u.includes('photon') && u.includes('/reverse')) {
      const generic = { geometry: { coordinates: [30.941, 29.975] }, properties: { name: 'مسجد', osm_key: 'amenity', osm_value: 'place_of_worship', osm_type: 'N', osm_id: 99 } };
      return json({ features: [generic, ...[ON_THE_WAY, BEHIND].map((p, i) => ({ geometry: { coordinates: [p.lng, p.lat] }, properties: { name: p.name, osm_key: 'shop', osm_value: 'mall', osm_type: 'N', osm_id: 100 + i } }))] });
    }
    if (u.includes('/table/v1/driving/')) {
      const coords = u.split('/driving/')[1].split('?')[0].split(';').map((c) => { const [lng, lat] = c.split(',').map(Number); return { lat, lng }; });
      const q = new URL(u).searchParams;
      const src = q.get('sources').split(';').map(Number);
      const dst = q.get('destinations').split(';').map(Number);
      const durations = src.map((s) => dst.map((d) => leg(coords[s], coords[d]).seconds));
      const distances = src.map((s) => dst.map((d) => leg(coords[s], coords[d]).meters));
      return json({ code: 'Ok', durations, distances });
    }
    if (u.includes('photon')) {
      return json({ features: [
        { geometry: { coordinates: [30.9602, 29.9971] }, properties: { name: 'MSA University New Campus', city: '6th of October', osm_type: 'W', osm_id: 1 } },
        { geometry: { coordinates: [31.2357, 30.0444] }, properties: { name: 'Tahrir Square', city: 'Cairo', osm_type: 'N', osm_id: 2 } },
      ] });
    }
    if (u.includes('places:searchNearby')) {
      return json({ places: [ON_THE_WAY, BEHIND].map((p) => ({ id: `g_${p.id}_placeid`, displayName: { text: p.name }, formattedAddress: 'Giza', location: { latitude: p.lat, longitude: p.lng } })) });
    }
    if (u.includes('computeRouteMatrix')) {
      const body = JSON.parse(init.body);
      const pt = (w) => ({ lat: w.waypoint.location.latLng.latitude, lng: w.waypoint.location.latLng.longitude });
      const rows = [];
      body.origins.forEach((o, i) => body.destinations.forEach((d, j) => {
        const l = leg(pt(o), pt(d));
        rows.push({ originIndex: i, destinationIndex: j, duration: `${l.seconds}s`, distanceMeters: l.meters, condition: 'ROUTE_EXISTS' });
      }));
      return json(rows);
    }
    if (u.includes('staticmap')) return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer };
    return { ok: false, status: 404, text: async () => 'unknown', json: async () => ({}) };
  };
}

let api, t, calls;
beforeEach(async () => { api = freshApp(); t = await tokens(api); calls = []; setFetch(fakeNetwork(calls)); });
afterEach(() => { config.mapsProvider = 'offline'; config.googleMapsApiKey = ''; });

describe('smarter checkpoint choice (offline scoring)', () => {
  it('Ahmed (Al Hosary) + Omar (6th of October) → a checkpoint toward MSA, not one behind them', async () => {
    const a = (await book(api, t.ahmed)).body.request;
    const preview = (await as(api, t.omar).get('/passenger/join-requests/preview').query({ targetRequestId: a.id })).body;
    assert.notEqual(preview.checkpoint.name, 'Juhayna Square', 'Juhayna is south-west, away from MSA');
    assert.notEqual(preview.checkpoint.name, 'Dream Park Entrance');
    assert.equal(preview.routeSource, 'offline');
    const cp = preview.checkpoint;
    assert.ok(haversineKm(cp, MSA_PT) < haversineKm({ lat: 29.954, lng: 30.923 }, MSA_PT), 'closer to MSA than Juhayna Square');
  });
});

/** Disables Splitt's own Al Hosary checkpoints so only map places (and October ones) compete. */
function onlyMapPlacesNearHosary() {
  sql.run("UPDATE checkpoints SET is_active = 0 WHERE area_id = ?", ids.area('Al Hosary'));
}

describe('free OpenStreetMap provider', () => {
  beforeEach(() => { config.mapsProvider = 'osm'; });

  it('keeps an existing checkpoint when it is genuinely the best spot', async () => {
    const a = (await book(api, t.ahmed)).body.request;
    const preview = (await as(api, t.omar).get('/passenger/join-requests/preview').query({ targetRequestId: a.id })).body;
    assert.equal(preview.routeSource, 'osm');
    assert.match(preview.checkpoint.name, /Al Hosary/, 'right by Ahmed and on Omar’s way to MSA');
  });

  it('picks the on-the-way public place using real drive times, saves it, and locks the road distance', async () => {
    onlyMapPlacesNearHosary();
    const a = (await book(api, t.ahmed)).body.request;
    const preview = await as(api, t.omar).get('/passenger/join-requests/preview').query({ targetRequestId: a.id });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.routeSource, 'osm');
    assert.equal(preview.body.checkpoint.name, ON_THE_WAY.name);
    assert.ok(preview.body.pickupMinutes.every((m) => m <= 15));
    const saved = sql.one('SELECT * FROM checkpoints WHERE name = ?', ON_THE_WAY.name);
    assert.equal(saved.source, 'osm');
    assert.ok(calls.some((c) => c.url.includes('/reverse?')) && calls.some((c) => c.url.includes('/table/v1/driving/')));
    assert.equal(sql.one("SELECT COUNT(*) AS n FROM checkpoints WHERE name = 'مسجد'").n, 0, 'generic unnamed places are never saved');

    const j = await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.equal(j.status, 201);
    const m = sql.one('SELECT * FROM match_requests WHERE id = ?', j.body.id);
    assert.equal(m.proposed_checkpoint_id, saved.id);
    assert.ok(m.proposed_distance_km > 0);
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    assert.equal(ride.distanceKm, m.proposed_distance_km, 'ride uses the routed road distance');
  });

  it('a checkpoint an admin disabled is never chosen again', async () => {
    onlyMapPlacesNearHosary();
    const a = (await book(api, t.ahmed)).body.request;
    await as(api, t.omar).get('/passenger/join-requests/preview').query({ targetRequestId: a.id });
    const saved = sql.one('SELECT id FROM checkpoints WHERE name = ?', ON_THE_WAY.name);
    await as(api, t.admin).patch(`/admin/checkpoints/${saved.id}`).send({ isActive: false });
    const again = (await as(api, t.omar).get('/passenger/join-requests/preview').query({ targetRequestId: a.id })).body;
    assert.notEqual(again.checkpoint.name, ON_THE_WAY.name);
  });

  it('falls back to the offline choice when the map service fails', async () => {
    setFetch(async () => { throw new Error('network down'); });
    const a = (await book(api, t.ahmed)).body.request;
    const preview = await as(api, t.omar).get('/passenger/join-requests/preview').query({ targetRequestId: a.id });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.routeSource, 'offline');
  });

  it('still refuses distant areas, whatever the map service says (rule R9)', async () => {
    const a = (await book(api, t.ahmed)).body.request;
    const r = await as(api, t.nour).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.equal(r.body.error.code, 'AREAS_NOT_COMPATIBLE');
  });

  it('"Where to?" search: popular destinations first, then map results; same place → same destination', async () => {
    const s = await as(api, t.ahmed).get('/passenger/../places/search').query({ q: 'MSA' });
    const res = (await as(api, t.ahmed).get('/places/search').query({ q: 'MSA', purpose: 'destination' })).body;
    assert.ok(s.status === 200 || s.status === 404);
    assert.equal(res.provider, 'osm');
    assert.equal(res.results[0].destinationId, MSA(), 'Splitt popular destination first');
    const mapHit = res.results.find((r) => r.source === 'osm' && r.title.startsWith('MSA University New'));
    const chosen = (await as(api, t.ahmed).get(`/places/${mapHit.placeId}`).query({ purpose: 'destination' })).body;
    assert.equal(chosen.destination.id, MSA(), 'within 300 m of the existing MSA → same destination, so riders can match');

    const tahrir = res.results.length ? (await as(api, t.ahmed).get('/places/search').query({ q: 'Tahrir' })).body.results.find((r) => r.title === 'Tahrir Square') : null;
    const d1 = (await as(api, t.ahmed).get(`/places/${tahrir.placeId}`).query({ purpose: 'destination' })).body.destination;
    const d2 = (await as(api, t.omar).get(`/places/${tahrir.placeId}`).query({ purpose: 'destination' })).body.destination;
    assert.equal(d1.id, d2.id);
    assert.ok(!(await api.get('/meta')).body.destinations.some((d) => d.id === d1.id && d.name === 'Tahrir Square (Cairo)'), 'map picks are not added to the popular list');
  });

  it('"Where from?" search returns the position and its service area; booking from it works', async () => {
    const res = (await as(api, t.ahmed).get('/places/search').query({ q: 'MSA', purpose: 'pickup' })).body;
    const hit = res.results.find((r) => r.source === 'osm');
    const pick = (await as(api, t.ahmed).get(`/places/${hit.placeId}`).query({ purpose: 'pickup' })).body.pickup;
    assert.ok(pick.area.name);
    const r = await book(api, t.ahmed, { lat: pick.lat, lng: pick.lng });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.request.area.name, pick.area.name);
    const far = await book(api, t.omar, { lat: 31.2, lng: 29.9, arrivalTime: '10:00' }); // Alexandria
    assert.equal(far.status, 404);
  });

  it('admin imports meeting points for an area in one tap (no duplicates on repeat)', async () => {
    const first = (await as(api, t.admin).post(`/admin/areas/${ids.area('Al Hosary')}/import-checkpoints`)).body;
    assert.equal(first.found, 2);
    assert.equal(first.added, 2);
    const again = (await as(api, t.admin).post(`/admin/areas/${ids.area('Al Hosary')}/import-checkpoints`)).body;
    assert.equal(again.added, 0);
    assert.ok(again.checkpoints.some((c) => c.name === ON_THE_WAY.name && c.source === 'osm'));
  });

  it('one button imports meeting points for every area, marked for review', async () => {
    const r = await as(api, t.admin).post('/admin/checkpoints/import-all');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.areas.length, sql.one('SELECT COUNT(*) AS n FROM areas WHERE is_active = 1').n, 'every active area is covered');
    assert.ok(r.body.added >= 1);
    const fresh = r.body.checkpoints.filter((c) => c.needsReview);
    assert.equal(fresh.length, r.body.added, 'new places are marked for review');
    const ok = await as(api, t.admin).post(`/admin/checkpoints/${fresh[0].id}/reviewed`);
    assert.equal(ok.body.needsReview, false);
    assert.ok(calls.some((c) => c.url.includes('amenity%3Apharmacy')), 'also pharmacies, banks, schools…');
  });

  it('search is limited per user to protect the map bill', async () => {
    let last;
    for (let i = 0; i < 61; i++) last = await as(api, t.mariam).get('/places/search').query({ q: `ab${i}` });
    assert.equal(last.status, 429);
  });
});

describe('Google provider', () => {
  beforeEach(() => { config.mapsProvider = 'osm'; config.googleMapsApiKey = 'test-key'; });

  it('uses Google Places + Routes with the key on the server only', async () => {
    onlyMapPlacesNearHosary();
    const a = (await book(api, t.ahmed)).body.request;
    const preview = (await as(api, t.omar).get('/passenger/join-requests/preview').query({ targetRequestId: a.id })).body;
    assert.equal(preview.routeSource, 'google');
    assert.equal(preview.checkpoint.name, ON_THE_WAY.name);
    const g = calls.filter((c) => c.url.includes('googleapis.com'));
    assert.ok(g.length >= 2);
    assert.ok(g.every((c) => c.init.headers['X-Goog-Api-Key'] === 'test-key'));
    assert.equal(sql.one('SELECT source FROM checkpoints WHERE name = ?', ON_THE_WAY.name).source, 'google');
    assert.equal((await api.get('/meta')).body.maps.provider, 'google');
    assert.ok(!JSON.stringify((await api.get('/meta')).body).includes('test-key'), 'key never sent to the app');
  });

  it('serves map preview images through the server; 404 without Google', async () => {
    const ok = await api.get('/maps/static').query({ c: '29.97,30.94', d: '29.99,30.96' });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['content-type'], 'image/png');
    assert.ok(calls.some((c) => c.url.includes('staticmap') && c.url.includes('key=test-key')));
    assert.equal((await api.get('/maps/static').query({ c: 'nope' })).status, 400);
    config.googleMapsApiKey = '';
    config.mapsProvider = 'osm';
    assert.equal((await api.get('/maps/static').query({ c: '29.97,30.94' })).status, 404);
  });
});
