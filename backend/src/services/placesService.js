import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run } from '../db/index.js';
import { haversineKm } from '../lib/geo.js';
import { AppError, badRequest, conflict } from '../lib/errors.js';
import { nearestArea } from './geoService.js';
import { autocomplete, mapsEnabled, mapsProvider, placeDetails } from './googleMaps.js';
import { englishNamesMatching } from './placeNames.js';

/**
 * "Where to?" / "Where from?" search, the way ride apps do it:
 *  - with Google: live suggestions for any place in Egypt (Splitt's popular destinations first);
 *  - without Google: Splitt's own destinations and areas.
 * Choosing a Google destination stores it once; everyone who picks the same place — or a spot
 * within 300 m of it (e.g. another gate of the same campus) — gets the same destination, so they
 * can be matched.
 */

// Protect the Google bill: max 60 searches per user per minute.
const hits = new Map();
function rateLimit(userId) {
  const now = Date.now();
  const h = (hits.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (h.length >= 60) throw new AppError(429, 'TOO_MANY_SEARCHES', 'Too many searches — please wait a moment.');
  h.push(now);
  hits.set(userId, h);
}

const searchSchema = z.object({
  q: z.string().trim().min(2).max(100),
  purpose: z.enum(['destination', 'pickup']).default('destination'),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  lang: z.enum(['en', 'ar']).optional(),
});

const destView = (d) => ({ destinationId: d.id, title: d.name, subtitle: d.address ?? '', lat: d.lat, lng: d.lng, source: 'splitt' });

export async function searchPlaces(user, raw) {
  const q = searchSchema.parse(raw);
  rateLimit(user.id);
  const needle = q.q.toLowerCase();
  const arabicHits = new Set(englishNamesMatching(q.q.trim())); // names typed in Arabic
  const hit = (name) => name.toLowerCase().includes(needle) || arabicHits.has(name);
  const local = q.purpose === 'destination'
    ? all('SELECT * FROM destinations WHERE is_active = 1 AND is_featured = 1').filter((d) => hit(d.name)).slice(0, 4).map(destView)
    : all('SELECT * FROM areas WHERE is_active = 1').filter((a) => hit(a.name)).slice(0, 3)
      .map((a) => ({ title: a.name, subtitle: a.governorate, lat: a.center_lat, lng: a.center_lng, areaId: a.id, source: 'splitt' }));
  if (!mapsEnabled()) return { provider: 'offline', results: local };
  try {
    const g = await autocomplete(q.q, { lat: q.lat, lng: q.lng, lang: q.lang ?? user.language ?? 'en' });
    // A map result at the same spot as one of Splitt's own places would only repeat it.
    const fresh = g.filter((p) => p.lat == null || !local.some((l) => haversineKm(l, p) * 1000 <= config.sameDestinationMeters));
    return { provider: mapsProvider(), results: [...local, ...fresh.map((p) => ({ ...p, source: mapsProvider() }))] };
  } catch (e) {
    console.warn('Place search failed:', e.message);
    return { provider: 'offline', results: local };
  }
}

/** Finds or creates the destination for a Google place (deduplicated by place id and by distance). */
export function upsertDestination(place, { featured = false } = {}) {
  const byId = one('SELECT * FROM destinations WHERE place_id = ?', place.placeId);
  if (byId) {
    if (!byId.is_active) throw conflict('DESTINATION_UNAVAILABLE', 'This destination is not available on Splitt.');
    if (featured && !byId.is_featured) run('UPDATE destinations SET is_featured = 1 WHERE id = ?', byId.id);
    return one('SELECT * FROM destinations WHERE id = ?', byId.id);
  }
  const near = all('SELECT * FROM destinations WHERE is_active = 1')
    .filter((d) => haversineKm(d, place) * 1000 <= config.sameDestinationMeters)
    .sort((x, y) => haversineKm(x, place) - haversineKm(y, place))[0];
  if (near) {
    if (featured && !near.is_featured) run('UPDATE destinations SET is_featured = 1 WHERE id = ?', near.id);
    return one('SELECT * FROM destinations WHERE id = ?', near.id);
  }
  let name = (place.name || place.address || 'Destination').slice(0, 120);
  if (one('SELECT 1 FROM destinations WHERE name = ?', name)) name = `${name} (${(place.address ?? '').split(',').slice(-2, -1)[0]?.trim() || place.placeId.slice(-4)})`;
  if (one('SELECT 1 FROM destinations WHERE name = ?', name)) name = `${name} #${place.placeId.slice(-4)}`;
  const info = run(
    'INSERT INTO destinations (name, address, lat, lng, is_active, place_id, source, is_featured) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
    name, place.address ?? null, place.lat, place.lng, place.placeId, place.placeId.startsWith('osm') ? 'osm' : 'google', featured ? 1 : 0);
  return one('SELECT * FROM destinations WHERE id = ?', Number(info.lastInsertRowid));
}

const detailsSchema = z.object({ purpose: z.enum(['destination', 'pickup']).default('destination'), lang: z.enum(['en', 'ar']).optional() });

/** Resolves a chosen suggestion: a Splitt destination, or a pickup position with its service area. */
export async function choosePlace(user, placeId, raw) {
  const q = detailsSchema.parse(raw ?? {});
  rateLimit(user.id);
  if (!mapsEnabled()) throw badRequest('MAPS_DISABLED', 'Map search is not available right now.');
  const place = await placeDetails(placeId, { lang: q.lang ?? user.language ?? 'en' });
  if (place.lat == null) throw badRequest('PLACE_NOT_FOUND', 'This place has no location.');
  if (q.purpose === 'destination') {
    const d = upsertDestination(place);
    return { destination: { id: d.id, name: d.name, address: d.address, lat: d.lat, lng: d.lng } };
  }
  const { area } = nearestArea(place.lat, place.lng);
  return { pickup: { name: place.name, address: place.address, lat: place.lat, lng: place.lng, area } };
}
