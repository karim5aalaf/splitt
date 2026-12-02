import { config } from '../config.js';
import { all, one, run } from '../db/index.js';
import { areasCompatible, meetingCost, passengerPoint } from '../domain/checkpointSelector.js';
import { GEO_REASON_MESSAGES } from '../domain/matching.js';
import { AppError, badRequest } from '../lib/errors.js';
import { estimateTotalFare } from '../domain/fare.js';
import { haversineKm, round2 } from '../lib/geo.js';
import { aimPoint, getTariff, isSameDestination, loadGeo, planRide, withDropoffs } from './geoService.js';
import { mapsEnabled, mapsProvider, nearbyMeetingPlaces, routeMatrix } from './googleMaps.js';

const KNOWN_CHECKPOINT_BONUS_S = 60;

/**
 * Precise checkpoint choice for a passenger pair (used when a passenger previews or sends a
 * join request — the checkpoint and fare both passengers then agree to).
 *
 *  1. The offline planner validates geography (same/linked areas — business rule R9) and gives a
 *     fallback plan.
 *  2. With Google: candidates = Splitt's checkpoints near the pair + well-known public places
 *     (malls, metro/bus stations, gas stations) found by Google around the pair's midpoint and a
 *     bit further toward the destination. Checkpoints an admin disabled are never used.
 *  3. Real drive times: each passenger → candidate, and candidate → destination.
 *  4. Keep candidates both passengers reach within 15 minutes; choose the lowest meetingCost
 *     (smallest total detour versus driving straight there, shared fairly). The fare uses the
 *     real road distance.
 *  5. A Google place that wins is saved as a fixed checkpoint (admins can review/disable it).
 */
export async function planPairPrecise(passengers, destinations) {
  const dests = Array.isArray(destinations) ? destinations : [destinations];
  const plan = await planCheckpointPrecise(passengers, aimPoint(dests));
  const [dA, dB] = dests;
  if (!dB || isSameDestination(dA, dB)) return withDropoffs(plan, dests);
  return withDropoffs(plan, dests, getTariff(), await realDropoffLegs(plan.checkpoint, dA, dB));
}

/** Real road legs meeting point → each destination and between them; null to use estimates. */
async function realDropoffLegs(cp, dA, dB) {
  if (!mapsEnabled()) return null;
  try {
    const m = await routeMatrix([cp, dA], [dA, dB]);
    const leg = (x) => (x ? { km: round2(x.meters / 1000), min: Math.max(1, Math.round(x.seconds / 60)) } : null);
    const legs = { toA: leg(m[0][0]), toB: leg(m[0][1]), between: leg(m[1][1]) };
    return legs.toA && legs.toB && legs.between ? legs : null;
  } catch (e) {
    console.warn('Drop-off routes failed, using estimates:', e.message);
    return null;
  }
}

async function planCheckpointPrecise(passengers, destination) {
  const geo = loadGeo();
  const tariff = getTariff();
  if (!areasCompatible(passengers[0].areaId, passengers[1].areaId, geo.linkSet)) {
    throw badRequest('AREAS_NOT_COMPATIBLE', GEO_REASON_MESSAGES.AREAS_NOT_COMPATIBLE); // rule R9, whatever the map says
  }
  const offline = planRide(passengers, destination, { geo, tariff, throwOnFail: false });
  const fail = () => { throw badRequest(offline.reason, GEO_REASON_MESSAGES[offline.reason]); };
  const fallbackOr = () => (offline.checkpoint ? { ...offline, source: 'offline' } : fail());
  const fallback = offline.checkpoint ? offline : null;
  // The way back starts where the passengers are; no need to search the map.
  if (!mapsEnabled() || passengers.some((p) => p.fixed)) return fallbackOr();

  try {
    const [a, b] = passengers.map((p) => passengerPoint(p, geo.areasById));
    const mid = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
    const ahead = { lat: mid.lat + (destination.lat - mid.lat) * 0.3, lng: mid.lng + (destination.lng - mid.lng) * 0.3 };
    const areaIds = new Set(passengers.map((p) => p.areaId));

    // Splitt checkpoints near the pair.
    const local = geo.checkpoints
      .filter((c) => areaIds.has(c.area_id) || haversineKm(c, mid) <= 4)
      .filter((c) => Math.max(haversineKm(c, a), haversineKm(c, b)) <= config.maxCheckpointDistanceKm)
      .map((c) => ({ kind: 'db', row: c, lat: c.lat, lng: c.lng, placeId: c.place_id }));

    // Google places around the midpoint and ahead toward the destination.
    const blocked = new Set(all("SELECT place_id FROM checkpoints WHERE is_active = 0 AND place_id IS NOT NULL").map((r) => r.place_id));
    const found = [...await nearbyMeetingPlaces(mid, 2500), ...await nearbyMeetingPlaces(ahead, 2500)];
    const candidates = [...local];
    for (const p of found) {
      if (blocked.has(p.placeId)) continue;
      if (candidates.some((c) => c.placeId === p.placeId || haversineKm(c, p) * 1000 < config.sameCheckpointMeters)) continue;
      candidates.push({ kind: 'google', place: p, lat: p.lat, lng: p.lng, placeId: p.placeId });
    }
    const pool = candidates.slice(0, 24);
    if (pool.length === 0) return fallbackOr();

    // One call: both passengers → every candidate and → the destination directly (for detours).
    const fromPassengers = await routeMatrix([a, b], [...pool, destination]);
    const toDestination = await routeMatrix(pool, [destination]);
    const direct = fromPassengers.map((row) => row[pool.length]?.seconds ?? 0);
    const limit = config.maxPickupDriveMinutes * 60;
    let best = null;
    pool.forEach((c, i) => {
      const legA = fromPassengers[0][i];
      const legB = fromPassengers[1][i];
      const legD = toDestination[i][0];
      if (!legA || !legB || !legD) return;
      if (Math.max(legA.seconds, legB.seconds) > limit) return;
      // Splitt's own checkpoints are known to drivers (and may have photos): a new map place must
      // save more than a minute to replace one.
      const cost = meetingCost([legA.seconds, legB.seconds], legD.seconds, direct) - (c.kind === 'db' ? KNOWN_CHECKPOINT_BONUS_S : 0);
      if (!best || cost < best.cost) best = { c, cost, legA, legB, legD };
    });
    if (!best) return fallbackOr();

    const checkpoint = best.c.kind === 'db' ? best.c.row : saveGooglePlaceAsCheckpoint(best.c.place, passengers, geo);
    const roadKm = round2(best.legD.meters / 1000);
    return {
      checkpoint,
      distancesKm: [round2(best.legA.meters / 1000), round2(best.legB.meters / 1000)],
      pickupMinutes: [Math.round(best.legA.seconds / 60), Math.round(best.legB.seconds / 60)],
      roadKm,
      totalFare: estimateTotalFare(roadKm, tariff),
      estDurationMin: Math.max(5, Math.round(best.legD.seconds / 60)),
      source: mapsProvider(),
    };
  } catch (e) {
    if (e instanceof AppError) throw e;
    console.warn(`Route planning with ${mapsProvider()} failed, using offline plan:`, e.message);
    return fallbackOr();
  }
}

/**
 * Makes sure there are meeting points near a passenger: when their area has none in reach,
 * well-known public places around them are added as checkpoints from the map service.
 */
export async function ensureCheckpointsNear(point, areaId) {
  if (!mapsEnabled()) return 0;
  try {
    const blocked = new Set(all("SELECT place_id FROM checkpoints WHERE is_active = 0 AND place_id IS NOT NULL").map((r) => r.place_id));
    const places = (await nearbyMeetingPlaces(point, 3000, 10)).filter((p) => !blocked.has(p.placeId));
    const before = one('SELECT COUNT(*) AS n FROM checkpoints').n;
    for (const p of places) saveGooglePlaceAsCheckpoint(p, [], loadGeo(), areaId);
    return one('SELECT COUNT(*) AS n FROM checkpoints').n - before;
  } catch (e) {
    console.warn('Could not load meeting points from the map service:', e.message);
    return 0;
  }
}

/** Stores a Google place as a fixed checkpoint in the area of the nearest passenger (or reuses one). */
export function saveGooglePlaceAsCheckpoint(place, passengers, geo = loadGeo(), areaIdOverride) {
  const existing = one('SELECT * FROM checkpoints WHERE place_id = ?', place.placeId);
  if (existing) {
    // Points saved before names were kept in both languages: English landmark, Arabic on the side.
    if (place.address && place.addressAr && /[؀-ۿ]/.test(existing.landmark ?? '') && !/[؀-ۿ]/.test(place.address)) {
      run('UPDATE checkpoints SET landmark = ? WHERE id = ?', place.address, existing.id);
      run('INSERT OR IGNORE INTO place_names (en, ar) VALUES (?, ?)', place.address, place.addressAr);
    }
    if (place.nameAr && place.nameAr !== existing.name) run('INSERT OR IGNORE INTO place_names (en, ar) VALUES (?, ?)', existing.name, place.nameAr);
    return one('SELECT * FROM checkpoints WHERE id = ?', existing.id);
  }
  const near = geo.checkpoints.find((c) => haversineKm(c, place) * 1000 < config.sameCheckpointMeters);
  if (near) return near;
  let areaId = areaIdOverride;
  if (!areaId) {
    const options = [...new Set(passengers.map((p) => p.areaId))].map((id) => geo.areasById.get(id)).filter(Boolean);
    areaId = options.sort((x, y) => haversineKm(place, { lat: x.center_lat, lng: x.center_lng }) - haversineKm(place, { lat: y.center_lat, lng: y.center_lng }))[0].id;
  }
  let name = place.name.slice(0, 120) || 'Meeting point';
  if (one('SELECT 1 FROM checkpoints WHERE area_id = ? AND name = ?', areaId, name)) name = `${name} (${place.address.split(',')[0]})`.slice(0, 160);
  if (one('SELECT 1 FROM checkpoints WHERE area_id = ? AND name = ?', areaId, name)) name = `${name} #${place.placeId.slice(-4)}`;
  const info = run(
    `INSERT INTO checkpoints (area_id, name, landmark, lat, lng, is_active, place_id, source, rating) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    areaId, name, place.address || null, place.lat, place.lng, place.placeId,
    place.placeId.startsWith('osm') ? 'osm' : 'google', place.rating ?? null);
  // Arabic for the name and landmark, shown to people who use the app in Arabic.
  if (place.nameAr && place.nameAr !== name) run('INSERT OR IGNORE INTO place_names (en, ar) VALUES (?, ?)', name, place.nameAr);
  if (place.addressAr && place.address && place.addressAr !== place.address) run('INSERT OR IGNORE INTO place_names (en, ar) VALUES (?, ?)', place.address, place.addressAr);
  return one('SELECT * FROM checkpoints WHERE id = ?', Number(info.lastInsertRowid));
}
