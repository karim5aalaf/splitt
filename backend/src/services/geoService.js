import { config } from '../config.js';
import { all, one, run } from '../db/index.js';
import { linkKey, selectCheckpoint } from '../domain/checkpointSelector.js';
import { DEFAULT_TARIFF, estimateTotalFare, validateTariff } from '../domain/fare.js';
import { GEO_REASON_MESSAGES } from '../domain/matching.js';
import { haversineKm, round2 } from '../lib/geo.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';

export function loadGeo() {
  const areas = all('SELECT * FROM areas WHERE is_active = 1');
  const links = all('SELECT area_id, linked_area_id FROM area_links');
  const checkpoints = all('SELECT * FROM checkpoints WHERE is_active = 1');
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
  const result = selectCheckpoint({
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
