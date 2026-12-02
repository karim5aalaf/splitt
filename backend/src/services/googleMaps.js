import { config } from '../config.js';
import { haversineKm } from '../lib/geo.js';

/**
 * Map services behind one interface, with two providers:
 *
 *  - 'google' (when GOOGLE_MAPS_API_KEY is set) — best coverage in Egypt; paid after a free monthly allowance.
 *      Places API (New): Autocomplete, Place Details, Nearby Search · Routes API: Route Matrix · Maps Static API
 *  - 'osm' (default, free, no key) — OpenStreetMap data:
 *      Photon (place search + nearby meeting places) · OSRM (real road drive times)
 *      The public servers are for testing / light use; for launch use Google or self-host them.
 *  - 'offline' — no network calls at all (used by tests). Splitt's own data and estimates only.
 *
 * Keys never reach the app. Every caller falls back to offline behaviour if a provider fails.
 */

let fetchImpl = (...args) => fetch(...args);
/** Tests replace the network with a fake. */
export const setFetch = (fn) => { fetchImpl = fn ?? ((...args) => fetch(...args)); cache.clear(); };

export const mapsProvider = () => (config.mapsProvider === 'offline' ? 'offline' : config.googleMapsApiKey ? 'google' : config.mapsProvider);
export const mapsEnabled = () => mapsProvider() !== 'offline';
export const googleEnabled = () => mapsProvider() === 'google';

// ---------- tiny TTL cache (the same searches/routes are not fetched or paid for twice) ----------
const cache = new Map();
function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = fn().catch((e) => { cache.delete(key); throw e; });
  cache.set(key, { value, expires: Date.now() + ttlMs });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return value;
}
const HOUR = 3_600_000;
const r4 = (n) => Math.round(n * 1e4) / 1e4; // ~10 m — cache key precision
const ptKey = (pts) => pts.map((p) => `${r4(p.lat)},${r4(p.lng)}`).join('|');
const USER_AGENT = 'Splitt-app/1.0 (ride-sharing prototype)';

async function getJson(url, init = {}) {
  const res = await fetchImpl(url, { ...init, headers: { 'User-Agent': USER_AGENT, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(12_000) });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Maps ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

// =====================================================================================
// Google
// =====================================================================================
const google = {
  call(url, { method = 'POST', body, fieldMask }) {
    return getJson(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': config.googleMapsApiKey,
        ...(fieldMask ? { 'X-Goog-FieldMask': fieldMask } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  },
  async autocomplete(input, center, lang) {
    const data = await google.call('https://places.googleapis.com/v1/places:autocomplete', {
      body: {
        input,
        includedRegionCodes: ['eg'],
        languageCode: lang,
        locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: 50000 } },
      },
    });
    return (data.suggestions ?? []).filter((s) => s.placePrediction).map((s) => ({
      placeId: s.placePrediction.placeId,
      title: s.placePrediction.structuredFormat?.mainText?.text ?? s.placePrediction.text?.text ?? '',
      subtitle: s.placePrediction.structuredFormat?.secondaryText?.text ?? '',
    }));
  },
  async details(placeId, lang) {
    const p = await google.call(`https://places.googleapis.com/v1/places/${placeId}?languageCode=${lang}`, {
      method: 'GET', fieldMask: 'id,displayName,formattedAddress,location,types,rating',
    });
    return { placeId: p.id, name: p.displayName?.text ?? '', address: p.formattedAddress ?? '', lat: p.location?.latitude, lng: p.location?.longitude, rating: p.rating ?? null };
  },
  async nearby({ lat, lng }, radiusM, max, wide = false) {
    // Names and addresses in English (stored) and Arabic (shown to Arabic users).
    const ask = (languageCode) => google.call('https://places.googleapis.com/v1/places:searchNearby', {
      fieldMask: 'places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount',
      body: {
        includedTypes: wide ? WIDE_GOOGLE_TYPES : ['shopping_mall', 'gas_station', 'subway_station', 'train_station', 'bus_station', 'transit_station'],
        maxResultCount: Math.min(20, max),
        rankPreference: 'POPULARITY',
        languageCode,
        locationRestriction: { circle: { center: { latitude: lat, longitude: lng }, radius: radiusM } },
      },
    });
    const [en, ar] = await Promise.all([ask('en'), ask('ar').catch(() => ({ places: [] }))]);
    const arById = new Map((ar.places ?? []).map((p) => [p.id, p]));
    return (en.places ?? []).filter((p) => p.location).map((p) => ({
      placeId: p.id, name: p.displayName?.text ?? '', address: p.formattedAddress ?? '',
      nameAr: arById.get(p.id)?.displayName?.text ?? null, addressAr: arById.get(p.id)?.formattedAddress ?? null,
      lat: p.location.latitude, lng: p.location.longitude, rating: p.rating ?? null,
    }));
  },
  async matrix(origins, destinations) {
    const wp = (p) => ({ waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } } });
    const rows = await google.call('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
      fieldMask: 'originIndex,destinationIndex,duration,distanceMeters,condition',
      body: { origins: origins.map(wp), destinations: destinations.map(wp), travelMode: 'DRIVE' },
    });
    const matrix = origins.map(() => destinations.map(() => null));
    for (const e of Array.isArray(rows) ? rows : []) {
      if (e.condition && e.condition !== 'ROUTE_EXISTS') continue;
      const seconds = Number(String(e.duration ?? '').replace('s', ''));
      if (!Number.isFinite(seconds) || e.duration == null) continue;
      matrix[e.originIndex ?? 0][e.destinationIndex ?? 0] = { seconds, meters: e.distanceMeters ?? 0 };
    }
    return matrix;
  },
};

// =====================================================================================
// OpenStreetMap (free)
// =====================================================================================
const EGYPT_BBOX = '24.7,22.0,36.9,31.7'; // minLon,minLat,maxLon,maxLat
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const unb64 = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

/** Place types that make good fixed meeting points, best first (malls and stations before mosques). */
const MEETING_TAGS = ['shop:mall', 'railway:station', 'public_transport:station', 'amenity:bus_station', 'amenity:fuel', 'amenity:place_of_worship', 'leisure:park'];
const MEETING_RANK = { '-1': 9, 0: 0, 1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5 };
/** Bulk import: also mosques, pharmacies, banks, schools, universities, hospitals, squares and supermarkets. */
const WIDE_TAGS = [...MEETING_TAGS, 'amenity:pharmacy', 'amenity:bank', 'amenity:school', 'amenity:university', 'amenity:hospital', 'place:square', 'shop:supermarket'];
const WIDE_GOOGLE_TYPES = ['shopping_mall', 'gas_station', 'subway_station', 'train_station', 'bus_station', 'transit_station', 'mosque',
  'pharmacy', 'bank', 'school', 'university', 'hospital', 'supermarket', 'park'];
/** Skips unnamed / generic labels ("مسجد", "Mosque", "Park") that nobody could find. */
const GENERIC = new Set(['مسجد', 'جامع', 'زاوية', 'حديقة', 'موقف', 'بنزينة', 'المسجد', 'الجامع', 'الحديقة', 'صيدلية', 'صيدليه', 'بنك', 'مدرسة', 'مستشفى', 'سوبر ماركت',
  'mosque', 'masjid', 'park', 'garden', 'mall', 'station', 'bus stop', 'gas station', 'fuel', 'pharmacy', 'bank', 'school', 'hospital', 'supermarket']);
const ARABIC = /[؀-ۿ]/; // Arabic letters
const isSpecificName = (n) => typeof n === 'string' && n.trim().length >= 4 && !GENERIC.has(n.trim().toLowerCase());
/** Search results that are never a place you travel to. */
// The free map spells some governorates the Arabic way; show the names people use in English.
const GOVERNORATES_EN = { 'Aj Jiza': 'Giza', 'Al Jizah': 'Giza', 'Al Qahirah': 'Cairo', 'Al Qalyubiyah': 'Qalyubia', 'Al Iskandariyah': 'Alexandria' };
const NOT_A_DESTINATION = new Set(['delivery_area', 'parking', 'parking_space', 'parking_entrance', 'bench', 'waste_basket', 'atm', 'vending_machine']);

const osm = {
  async autocomplete(input, center, lang) {
    const params = new URLSearchParams({ q: input, limit: '8', lat: String(center.lat), lon: String(center.lng), bbox: EGYPT_BBOX, lang: lang === 'en' ? 'en' : 'default' });
    const data = await getJson(`${config.osm.photonUrl}/api/?${params}`);
    return (data.features ?? []).filter((f) => f.geometry?.coordinates && f.properties?.name && !NOT_A_DESTINATION.has(f.properties.osm_value)
      && (!f.properties.countrycode || f.properties.countrycode === 'EG')).map((f) => { // the box around Egypt also covers neighbours
      const p = f.properties;
      const [lng, lat] = f.geometry.coordinates;
      const subtitle = [p.street, p.district, p.city ?? p.county, p.state].filter(Boolean).map((x) => (lang === 'ar' ? x : GOVERNORATES_EN[x] ?? x))
        .filter((x, i, arr) => arr.indexOf(x) === i).join(', ');
      return { placeId: `osm_${b64({ n: p.name, a: subtitle, la: lat, lo: lng, i: `${p.osm_type}${p.osm_id}` })}`, title: p.name, subtitle, lat, lng };
    }).filter((r, i, arr) => arr.findIndex((x) => x.title === r.title && x.subtitle === r.subtitle) === i); // the same street can be split into several map pieces
  },
  async details(placeId) {
    const d = unb64(placeId.slice(4));
    return { placeId: `osm:${d.i}`, name: d.n, address: d.a, lat: d.la, lng: d.lo, rating: null };
  },
  // Well-known public places around a point (Photon reverse lookup filtered by place type —
  // fast and reachable; Overpass servers are often overloaded).
  async nearby({ lat, lng }, radiusM, max, wide = false) {
    const params = new URLSearchParams({ lat: String(lat), lon: String(lng), limit: '50', radius: String(Math.round(radiusM) / 1000) });
    for (const tag of wide ? WIDE_TAGS : MEETING_TAGS) params.append('osm_tag', tag);
    // The map's own (Arabic) names, and English where the map has them.
    const [data, en] = await Promise.all([
      getJson(`${config.osm.photonUrl}/reverse?${params}`),
      getJson(`${config.osm.photonUrl}/reverse?${params}&lang=en`).catch(() => ({ features: [] })),
    ]);
    const enById = new Map((en.features ?? []).map((f) => [`${f.properties?.osm_type}${f.properties?.osm_id}`, f.properties ?? {}]));
    const parts = (p) => [p.street, p.district, p.city].filter(Boolean).filter((x, i, arr) => arr.indexOf(x) === i);
    return (data.features ?? [])
      .map((f) => ({ p: f.properties ?? {}, lng: f.geometry?.coordinates?.[0], lat: f.geometry?.coordinates?.[1] }))
      .filter((x) => x.lat != null && isSpecificName(x.p.name))
      // Closest first, with a small penalty for less recognisable place types (0.25 km per tier).
      .map((x) => ({ ...x, score: haversineKm({ lat, lng }, x) + 0.25 * (MEETING_RANK[MEETING_TAGS.indexOf(`${x.p.osm_key}:${x.p.osm_value}`)] ?? 6) }))
      .sort((x, y) => x.score - y.score)
      .slice(0, max)
      .map(({ p, lat: la, lng: lo }) => {
        const e = enById.get(`${p.osm_type}${p.osm_id}`) ?? {};
        const name = e.name && !ARABIC.test(e.name) ? e.name : p.name;
        // English address: only the parts the map has in English (Arabic street names are left out).
        const address = parts(e).filter((x) => !ARABIC.test(x)).join(', ');
        return {
          placeId: `osm:${p.osm_type ?? ''}${p.osm_id}`, name, address,
          nameAr: ARABIC.test(p.name) ? p.name : null, addressAr: parts(p).join(', ') || null,
          lat: la, lng: lo, rating: null,
        };
      });
  },
  async matrix(origins, destinations) {
    const coords = [...origins, ...destinations].map((p) => `${p.lng},${p.lat}`).join(';');
    const src = origins.map((_, i) => i).join(';');
    const dst = destinations.map((_, i) => origins.length + i).join(';');
    const data = await getJson(`${config.osm.osrmUrl}/table/v1/driving/${coords}?sources=${src}&destinations=${dst}&annotations=duration,distance`);
    if (data.code !== 'Ok') throw new Error(`OSRM ${data.code}`);
    return origins.map((_, i) => destinations.map((__, j) => {
      const s = data.durations?.[i]?.[j];
      return s == null ? null : { seconds: s, meters: data.distances?.[i]?.[j] ?? 0 };
    }));
  },
};

const impl = () => {
  const p = mapsProvider();
  if (p === 'google') return google;
  if (p === 'osm') return osm;
  throw new Error('Maps are offline');
};

// =====================================================================================
// Public API (provider-independent)
// =====================================================================================
const EGYPT_CENTER = { lat: 30.0444, lng: 31.2357 };

/** Place suggestions while the user types (Egypt only, biased near the user). */
export function autocomplete(input, { lat, lng, lang = 'en' } = {}) {
  const center = lat != null && lng != null ? { lat, lng } : EGYPT_CENTER;
  return cached(`${mapsProvider()}:ac:${lang}:${input.toLowerCase()}:${ptKey([center])}`, 6 * HOUR, () => impl().autocomplete(input, center, lang));
}

/** Name, address and coordinates of a suggestion. */
export function placeDetails(placeId, { lang = 'en' } = {}) {
  if (!/^[A-Za-z0-9_:=-]{6,600}$/.test(placeId)) return Promise.reject(new Error('Invalid place id'));
  if (placeId.startsWith('osm_')) return osm.details(placeId); // free, no network
  return cached(`pd:${lang}:${placeId}`, 24 * HOUR, () => impl().details(placeId, lang));
}

/** Well-known public meeting places (malls, metro/train/bus stations, gas stations) near a point. */
export function nearbyMeetingPlaces({ lat, lng }, radiusM = 2500, max = 15, { wide = false } = {}) {
  return cached(`${mapsProvider()}:nb2:${ptKey([{ lat, lng }])}:${radiusM}:${max}:${wide ? 'w' : ''}`, 7 * 24 * HOUR, () => impl().nearby({ lat, lng }, radiusM, max, wide));
}

/** Real drive times/distances: matrix[i][j] = { seconds, meters } from origins[i] to destinations[j], or null. */
export function routeMatrix(origins, destinations) {
  return cached(`${mapsProvider()}:rm:${ptKey(origins)}>${ptKey(destinations)}`, 6 * HOUR, () => impl().matrix(origins, destinations));
}

/** PNG map preview with coloured markers (Google only; the app draws OpenStreetMap tiles otherwise). */
export function staticMap(markers, { width = 600, height = 300 } = {}) {
  if (!googleEnabled()) return Promise.reject(new Error('Static maps need Google'));
  return cached(`sm:${width}x${height}:${markers.map((m) => `${m.color}${m.lat},${m.lng}`).join('|')}`, 7 * 24 * HOUR, async () => {
    const params = new URLSearchParams({ size: `${width}x${height}`, scale: '2', key: config.googleMapsApiKey });
    for (const m of markers) params.append('markers', `color:${m.color}|label:${m.label ?? ''}|${m.lat},${m.lng}`);
    const res = await fetchImpl(`https://maps.googleapis.com/maps/api/staticmap?${params}`, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) throw new Error(`Google static map ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  });
}
