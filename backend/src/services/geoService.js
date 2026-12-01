import { config } from '../config.js';
import { all, one, run } from '../db/index.js';
import { areasCompatible, linkKey, passengerPoint, selectCheckpoint } from '../domain/checkpointSelector.js';
import { DEFAULT_TARIFF, estimateTotalFare, validateTariff } from '../domain/fare.js';
import { planDropoffs } from '../domain/dropoffs.js';
import { GEO_REASON_MESSAGES } from '../domain/matching.js';
import { haversineKm, round2 } from '../lib/geo.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';

export function loadGeo() {
  const areas = all('SELECT * FROM areas WHERE is_active = 1');
  const links = all('SELECT area_id, linked_area_id FROM area_links');
  // Pickup points made for the way back (at a destination) are never offered as everyday meeting points.
  const checkpoints = all("SELECT * FROM checkpoints WHERE is_active = 1 AND source <> 'return_start'");
  return {
    areasById: new Map(areas.map((a) => [a.id, a])),
    linkSet: new Set(links.map((l) => linkKey(l.area_id, l.linked_area_id))),
    checkpoints,
  };
}

export function getActiveDestination(id) {
  const d = one('SELECT * FROM destinations WHERE id = ? AND is_active = 1', id);
  if (!d) throw notFound('Destination');
  return d;
}

export function getActiveArea(id) {
  const a = one('SELECT * FROM areas WHERE id = ? AND is_active = 1', id);
  if (!a) throw notFound('Area');
  return a;
}

/** GPS → nearest active area (by area centre), if one is within reach. */
export function nearestArea(lat, lng) {
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) throw badRequest('INVALID_LOCATION', 'Invalid coordinates.');
  const best = all('SELECT * FROM areas WHERE is_active = 1')
    .map((a) => ({ a, km: haversineKm({ lat, lng }, { lat: a.center_lat, lng: a.center_lng }) }))
    .sort((x, y) => x.km - y.km)[0];
  if (!best || best.km > config.maxAreaDetectKm) {
    throw new AppError(404, 'OUTSIDE_SERVICE_AREA', 'Splitt does not serve this place yet. Choose a place inside one of our areas.');
  }
  return { area: { id: best.a.id, name: best.a.name, governorate: best.a.governorate }, distanceKm: round2(best.km) };
}

export function getTariff() {
  const row = one("SELECT value FROM settings WHERE key = 'tariff'");
  return row ? { ...DEFAULT_TARIFF, ...JSON.parse(row.value) } : { ...DEFAULT_TARIFF };
}

export function setTariff(t) {
  const merged = validateTariff({ ...getTariff(), ...t });
  run("INSERT INTO settings (key, value) VALUES ('tariff', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    JSON.stringify(merged));
  return merged;
}

/**
 * Plans a ride for one or two passengers: picks the checkpoint and computes the total fare
 * from that checkpoint to the destination.
 * @param passengers [{areaId, lat?, lng?}]
 * @returns {{checkpoint, distancesKm, roadKm, totalFare, estDurationMin}}
 */
export function planRide(passengers, destination, { throwOnFail = true, geo = loadGeo(), tariff = getTariff() } = {}) {
  const result = fixedStart(passengers, geo) ?? selectCheckpoint({
    passengers,
    areasById: geo.areasById,
    linkSet: geo.linkSet,
    checkpoints: geo.checkpoints,
    destination: { lat: destination.lat, lng: destination.lng },
    maxKm: config.maxCheckpointDistanceKm,
  });
  if (!result.checkpoint) {
    if (!throwOnFail) return { checkpoint: null, reason: result.reason };
    throw badRequest(result.reason, GEO_REASON_MESSAGES[result.reason]);
  }
  const roadKm = round2(haversineKm(result.checkpoint, destination) * config.roadDistanceFactor);
  return {
    checkpoint: result.checkpoint,
    distancesKm: result.distancesKm,
    roadKm,
    totalFare: estimateTotalFare(roadKm, tariff),
    estDurationMin: Math.max(10, Math.round((roadKm / config.averageSpeedKmh) * 60)),
  };
}

/**
 * The way back starts where the passengers are: the place they went to (passenger.fixed). When both
 * are coming back from places within reach, the pickup is the one nearest to both; otherwise null
 * and the usual meeting-point search runs.
 */
function fixedStart(passengers, geo) {
  const fixed = [...new Map(passengers.map((p) => p.fixed).filter(Boolean).map((c) => [c.id, c])).values()];
  if (fixed.length === 0) return null;
  if (passengers.length === 2 && !areasCompatible(passengers[0].areaId, passengers[1].areaId, geo.linkSet)) return null;
  const points = passengers.map((p) => passengerPoint(p, geo.areasById));
  const sum = (xs) => xs.reduce((s, x) => s + x, 0);
  const best = fixed.map((c) => ({ c, distances: points.map((pt) => haversineKm(pt, c)) }))
    .filter((o) => Math.max(...o.distances) <= config.maxCheckpointDistanceKm)
    .sort((x, y) => sum(x.distances) - sum(y.distances) || x.c.id - y.c.id)[0];
  return best ? { checkpoint: best.c, distancesKm: best.distances.map(round2) } : null;
}

/** Two destinations closer than sameDestinationMeters are one place (one drop-off, no extra). */
export const isSameDestination = (a, b) => a.id === b.id || haversineKm(a, b) * 1000 < config.sameDestinationMeters;

/** Phase 2: destinations close enough to share one car with two drop-offs. */
export const destinationsNearby = (a, b) => isSameDestination(a, b) || haversineKm(a, b) <= config.nearbyDestinationKm;

/** Road distance and drive time estimated from the straight line (no map service). */
export function offlineLeg(a, b) {
  const km = round2(haversineKm(a, b) * config.roadDistanceFactor);
  return { km, min: Math.max(1, Math.round((km / config.averageSpeedKmh) * 60)) };
}

/** Where the checkpoint search aims: the destination, or between two nearby destinations. */
export function aimPoint(dests) {
  const [a, b] = dests;
  if (!b || isSameDestination(a, b)) return a;
  return { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
}

/**
 * Adds the two drop-offs to a pair plan when the destinations differ: the shared fare covers
 * meeting point → first drop-off; the second passenger's extra is in plan.extras (piasters,
 * indexed like the passengers). With one destination, extras are zero and nothing changes.
 * @param legs optional real road legs { toA, toB, between } (each { km, min })
 */
export function withDropoffs(plan, dests, tariff = getTariff(), legs = null) {
  const [dA, dB] = dests;
  if (!plan.checkpoint || !dB || isSameDestination(dA, dB)) return { ...plan, extras: [0, 0], dropoffs: null };
  const cp = plan.checkpoint;
  const L = legs ?? { toA: offlineLeg(cp, dA), toB: offlineLeg(cp, dB), between: offlineLeg(dA, dB) };
  const d = planDropoffs(L, config.dropoffFreeKm, tariff);
  return {
    ...plan,
    roadKm: d.sharedKm,
    totalFare: estimateTotalFare(d.sharedKm, tariff),
    estDurationMin: Math.max(5, d.sharedMin) + d.secondLegMin + config.dropoffStopMinutes,
    extras: d.extras,
    dropoffs: { first: d.first, second: d.second, secondLegKm: d.secondLegKm, secondLegMin: d.secondLegMin },
  };
}

/** Offline pair plan for passengers [p0, p1] going to [dest0, dest1] (same or nearby places). */
export function planPair(passengers, dests, opts = {}) {
  const tariff = opts.tariff ?? getTariff();
  const plan = planRide(passengers, aimPoint(dests), { ...opts, tariff });
  return withDropoffs(plan, dests, tariff);
}
