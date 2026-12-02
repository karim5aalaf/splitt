import { z } from 'zod';
import { all, one, run, tx } from '../db/index.js';
import { PLATFORM_FEE_PIASTERS, toEgp } from '../domain/fare.js';
import { now } from '../lib/clock.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { getTariff, loadGeo, nearestArea, setTariff } from './geoService.js';
import { mapsEnabled, nearbyMeetingPlaces, placeDetails } from './googleMaps.js';
import { notify } from './notificationService.js';
import { upsertDestination } from './placesService.js';
import { saveGooglePlaceAsCheckpoint } from './routePlanner.js';
import { profileView, REQUIRED_DOCS } from './authService.js';
import { rideView } from './views.js';
import { arabicLookup, setArabic } from './placeNames.js';

const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);
const bool = z.coerce.boolean();

function uniqueGuard(fn) {
  try {
    return fn();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw conflict('DUPLICATE', 'An item with this name already exists.');
    throw e;
  }
}

// ---------- Areas & links ----------
const areaSchema = z.object({ name: z.string().trim().min(2), governorate: z.string().trim().min(2), centerLat: lat, centerLng: lng, isActive: bool.optional(), nameAr: z.string().trim().max(160).optional() });

export function listAreas() {
  const areas = all('SELECT * FROM areas ORDER BY name');
  const links = all('SELECT * FROM area_links');
  const ar = arabicLookup();
  return areas.map((a) => ({
    id: a.id, name: a.name, nameAr: ar(a.name), governorate: a.governorate, centerLat: a.center_lat, centerLng: a.center_lng, isActive: !!a.is_active,
    linkedAreaIds: links.filter((l) => l.area_id === a.id || l.linked_area_id === a.id).map((l) => (l.area_id === a.id ? l.linked_area_id : l.area_id)),
    checkpointCount: one('SELECT COUNT(*) AS n FROM checkpoints WHERE area_id = ? AND is_active = 1', a.id).n,
  }));
}

export function createArea(raw) {
  const a = areaSchema.parse(raw);
  return uniqueGuard(() => {
    const info = run('INSERT INTO areas (name, governorate, center_lat, center_lng, is_active) VALUES (?, ?, ?, ?, ?)',
      a.name, a.governorate, a.centerLat, a.centerLng, a.isActive === false ? 0 : 1);
    if (a.nameAr) setArabic(a.name, a.nameAr);
    return listAreas().find((x) => x.id === Number(info.lastInsertRowid));
  });
}

export function updateArea(id, raw) {
  const a = areaSchema.partial().parse(raw);
  const cur = one('SELECT * FROM areas WHERE id = ?', id);
  if (!cur) throw notFound('Area');
  uniqueGuard(() => run('UPDATE areas SET name = ?, governorate = ?, center_lat = ?, center_lng = ?, is_active = ? WHERE id = ?',
    a.name ?? cur.name, a.governorate ?? cur.governorate, a.centerLat ?? cur.center_lat, a.centerLng ?? cur.center_lng,
    a.isActive === undefined ? cur.is_active : a.isActive ? 1 : 0, id));
  return listAreas().find((x) => x.id === Number(id));
}

export function linkAreas(raw) {
  const { areaId, linkedAreaId } = z.object({ areaId: z.coerce.number().int(), linkedAreaId: z.coerce.number().int() }).parse(raw);
  if (areaId === linkedAreaId) throw badRequest('SAME_AREA', 'An area is always compatible with itself.');
  for (const id of [areaId, linkedAreaId]) if (!one('SELECT 1 FROM areas WHERE id = ?', id)) throw notFound('Area');
  run('INSERT OR IGNORE INTO area_links (area_id, linked_area_id) VALUES (?, ?)', Math.min(areaId, linkedAreaId), Math.max(areaId, linkedAreaId));
  return listAreas();
}

export function unlinkAreas(raw) {
  const { areaId, linkedAreaId } = z.object({ areaId: z.coerce.number().int(), linkedAreaId: z.coerce.number().int() }).parse(raw);
  run('DELETE FROM area_links WHERE area_id = ? AND linked_area_id = ?', Math.min(areaId, linkedAreaId), Math.max(areaId, linkedAreaId));
  return listAreas();
}

/** Admin: the Arabic shown for a place name (area, meeting point or destination). Empty removes it. */
export function setPlaceArabic(raw) {
  const { en, ar } = z.object({ en: z.string().trim().min(1).max(200), ar: z.string().trim().max(200).default('') }).parse(raw);
  setArabic(en, ar);
  return { en, ar: ar || null };
}

// ---------- Checkpoints ----------
const checkpointSchema = z.object({ areaId: z.coerce.number().int().positive(), name: z.string().trim().min(2), landmark: z.string().trim().optional(), lat, lng, isActive: bool.optional(), nameAr: z.string().trim().max(160).optional() });
const cpView = (c) => ({
  id: c.id, areaId: c.area_id, areaName: c.area_name, name: c.name, nameAr: c.name_ar ?? null, landmark: c.landmark, lat: c.lat, lng: c.lng, isActive: !!c.is_active, needsReview: !!c.needs_review, source: c.source,
  photoUrl: c.photo_file ? `/checkpoints/${c.id}/photo` : null,
  source: c.source ?? 'admin', rating: c.rating ?? null,
});

const requireGoogle = () => {
  if (!mapsEnabled()) throw badRequest('MAPS_DISABLED', 'Map services are switched off on the server (MAPS_PROVIDER=offline).');
};

/** One tap: import well-known public meeting places around an area from Google Maps. */
/**
 * Imports well-known public places of one area as meeting points: malls, stations, mosques,
 * pharmacies, banks, schools, squares… around the centre and 2 km out in four directions, so the
 * whole area is covered. New ones are usable at once and marked "to review" for the admin.
 */
async function importArea(area) {
  const d = 0.018; // ≈ 2 km
  const points = [[0, 0], [d, 0], [-d, 0], [0, d], [0, -d]].map(([la, lo]) => ({ lat: area.center_lat + la, lng: area.center_lng + lo }));
  const found = new Map();
  for (const pt of points) {
    for (const p of await nearbyMeetingPlaces(pt, 2000, 20, { wide: true })) found.set(p.placeId, p);
  }
  const before = new Set(all('SELECT id FROM checkpoints').map((c) => c.id));
  tx(() => {
    for (const p of found.values()) {
      const cp = saveGooglePlaceAsCheckpoint(p, [], loadGeo(), area.id);
      if (!before.has(cp.id)) run('UPDATE checkpoints SET needs_review = 1 WHERE id = ?', cp.id);
    }
  });
  const added = all('SELECT id FROM checkpoints').filter((c) => !before.has(c.id)).length;
  return { areaId: area.id, name: area.name, found: found.size, added };
}

export async function importCheckpoints(areaId) {
  requireGoogle();
  const area = one('SELECT * FROM areas WHERE id = ?', areaId);
  if (!area) throw notFound('Area');
  const r = await importArea(area);
  return { found: r.found, added: r.added, checkpoints: listCheckpoints() };
}

/** One button: import meeting points for every active area. */
export async function importAllCheckpoints() {
  requireGoogle();
  const areas = [];
  for (const area of all('SELECT * FROM areas WHERE is_active = 1 ORDER BY name')) {
    try {
      areas.push(await importArea(area));
    } catch (e) {
      areas.push({ areaId: area.id, name: area.name, found: 0, added: 0, error: e.message });
    }
  }
  return { areas, added: areas.reduce((s, a) => s + a.added, 0), checkpoints: listCheckpoints() };
}

/** Add a checkpoint by picking a place from Google search. */
export async function addCheckpointFromPlace(raw) {
  requireGoogle();
  const { placeId, areaId } = z.object({ placeId: z.string().min(5), areaId: z.coerce.number().int().positive().optional() }).parse(raw);
  const place = await placeDetails(placeId);
  const area = areaId ?? nearestArea(place.lat, place.lng).area.id;
  const cp = tx(() => saveGooglePlaceAsCheckpoint(place, [], loadGeo(), area));
  return listCheckpoints().find((x) => x.id === cp.id);
}

/** Add a popular destination by picking a place from Google search. */
export async function addDestinationFromPlace(raw) {
  requireGoogle();
  const { placeId } = z.object({ placeId: z.string().min(5) }).parse(raw);
  const place = await placeDetails(placeId);
  return destView(upsertDestination(place, { featured: true }));
}

/** Admin uploads a photo of the checkpoint so passengers recognise the exact spot. */
export function setCheckpointPhoto(id, fileName, mimeType) {
  if (!one('SELECT 1 FROM checkpoints WHERE id = ?', id)) throw notFound('Checkpoint');
  run('UPDATE checkpoints SET photo_file = ?, photo_mime = ? WHERE id = ?', fileName, mimeType, id);
  return listCheckpoints().find((x) => x.id === Number(id));
}

export function getCheckpointPhoto(id) {
  const c = one('SELECT photo_file, photo_mime FROM checkpoints WHERE id = ?', id);
  if (!c?.photo_file) throw notFound('Photo');
  return c;
}

export function listCheckpoints() {
  const ar = arabicLookup();
  return all("SELECT c.*, a.name AS area_name FROM checkpoints c JOIN areas a ON a.id = c.area_id WHERE c.source <> 'return_start' ORDER BY a.name, c.name")
    .map((c) => cpView({ ...c, name_ar: ar(c.name) }));
}

export function createCheckpoint(raw) {
  const c = checkpointSchema.parse(raw);
  if (!one('SELECT 1 FROM areas WHERE id = ?', c.areaId)) throw notFound('Area');
  return uniqueGuard(() => {
    const info = run('INSERT INTO checkpoints (area_id, name, landmark, lat, lng, is_active) VALUES (?, ?, ?, ?, ?, ?)',
      c.areaId, c.name, c.landmark ?? null, c.lat, c.lng, c.isActive === false ? 0 : 1);
    if (c.nameAr) setArabic(c.name, c.nameAr);
    return listCheckpoints().find((x) => x.id === Number(info.lastInsertRowid));
  });
}

export function updateCheckpoint(id, raw) {
  const c = checkpointSchema.partial().parse(raw);
  const cur = one('SELECT * FROM checkpoints WHERE id = ?', id);
  if (!cur) throw notFound('Checkpoint');
  uniqueGuard(() => run('UPDATE checkpoints SET area_id = ?, name = ?, landmark = ?, lat = ?, lng = ?, is_active = ? WHERE id = ?',
    c.areaId ?? cur.area_id, c.name ?? cur.name, c.landmark ?? cur.landmark, c.lat ?? cur.lat, c.lng ?? cur.lng,
    c.isActive === undefined ? cur.is_active : c.isActive ? 1 : 0, id));
  return listCheckpoints().find((x) => x.id === Number(id));
}

// ---------- Destinations ----------
const destSchema = z.object({ name: z.string().trim().min(2), address: z.string().trim().optional(), lat, lng, isActive: bool.optional(), isFeatured: bool.optional(), nameAr: z.string().trim().max(160).optional() });
const destView = (d, ar = arabicLookup()) => ({
  id: d.id, name: d.name, nameAr: ar(d.name), address: d.address, lat: d.lat, lng: d.lng, isActive: !!d.is_active,
  isFeatured: d.is_featured == null ? true : !!d.is_featured, source: d.source ?? 'admin',
});

export function listDestinations() {
  const ar = arabicLookup();
  return all('SELECT * FROM destinations ORDER BY name').map((d) => destView(d, ar));
}

export function createDestination(raw) {
  const d = destSchema.parse(raw);
  return uniqueGuard(() => {
    const info = run('INSERT INTO destinations (name, address, lat, lng, is_active) VALUES (?, ?, ?, ?, ?)',
      d.name, d.address ?? null, d.lat, d.lng, d.isActive === false ? 0 : 1);
    if (d.nameAr) setArabic(d.name, d.nameAr);
    return destView(one('SELECT * FROM destinations WHERE id = ?', Number(info.lastInsertRowid)));
  });
}

export function updateDestination(id, raw) {
  const d = destSchema.partial().parse(raw);
  const cur = one('SELECT * FROM destinations WHERE id = ?', id);
  if (!cur) throw notFound('Destination');
  uniqueGuard(() => run('UPDATE destinations SET name = ?, address = ?, lat = ?, lng = ?, is_active = ?, is_featured = ? WHERE id = ?',
    d.name ?? cur.name, d.address ?? cur.address, d.lat ?? cur.lat, d.lng ?? cur.lng,
    d.isActive === undefined ? cur.is_active : d.isActive ? 1 : 0,
    d.isFeatured === undefined ? cur.is_featured : d.isFeatured ? 1 : 0, id));
  return destView(one('SELECT * FROM destinations WHERE id = ?', id));
}

// ---------- Users & verification ----------
/**
 * People for the admin. `q` searches every account (any status) by name, phone, national ID,
 * email or account number; otherwise the list is filtered by status, newest first.
 */
export function listUsers({ status, role, q } = {}) {
  let sql = "SELECT * FROM users WHERE role <> 'admin' AND deleted_at IS NULL";
  const p = [];
  const term = String(q ?? '').trim().slice(0, 60);
  if (term) {
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    // Phone numbers and IDs are matched on digits only, so "010 1234" finds 0101234….
    const digits = term.replace(/\D/g, '');
    sql += ` AND (full_name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR CAST(id AS TEXT) = ?${digits.length >= 3 ? ' OR phone LIKE ? OR national_id LIKE ?' : ''})`;
    p.push(like, like, term.replace(/^#/, ''));
    if (digits.length >= 3) p.push(`%${digits}%`, `%${digits}%`);
  } else if (status) { sql += ' AND verification_status = ?'; p.push(status); }
  if (role) { sql += ' AND role = ?'; p.push(role); }
  sql += term ? ' ORDER BY full_name LIMIT 50' : " ORDER BY CASE verification_status WHEN 'pending' THEN 0 ELSE 1 END, id DESC LIMIT 200";
  return all(sql, ...p).map((u) => ({ ...profileView(u), nationalId: u.national_id, isActive: !!u.is_active }));
}

export function setVerification(id, raw) {
  const { status, note } = z.object({ status: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).optional() }).parse(raw);
  const u = one("SELECT * FROM users WHERE id = ? AND role <> 'admin'", id);
  if (!u) throw notFound('User');
  if (status === 'rejected' && !note) throw badRequest('NOTE_REQUIRED', 'Please give the user a reason for the rejection.');
  if (status === 'approved') {
    // Nobody rides or drives before an admin has seen their documents.
    const uploaded = new Set(all('SELECT doc_type FROM user_documents WHERE user_id = ?', u.id).map((d) => d.doc_type));
    const missing = REQUIRED_DOCS[u.role].filter((d) => !uploaded.has(d));
    if (missing.length) throw conflict('DOCUMENTS_MISSING', 'This person has not uploaded all required documents yet.', { missing });
  }
  tx(() => {
    run('UPDATE users SET verification_status = ?, verification_note = ? WHERE id = ?', status, note ?? null, id);
    notify(u.id, 'verification_updated', { status, role: u.role, note }, { status });
  });
  return listUsers({ q: String(id) }).find((x) => x.id === Number(id));
}

export function getDocument(userId, docType) {
  const d = one('SELECT * FROM user_documents WHERE user_id = ? AND doc_type = ?', userId, docType);
  if (!d) throw notFound('Document');
  return d;
}

// ---------- Rides, revenue, settings ----------
export function listRides({ status } = {}, admin) {
  const rows = status
    ? all('SELECT * FROM shared_rides WHERE status = ? ORDER BY departure_at DESC LIMIT 200', status)
    : all('SELECT * FROM shared_rides ORDER BY departure_at DESC LIMIT 200');
  return rows.map((r) => rideView(r, admin));
}

export function stats() {
  const byStatus = Object.fromEntries(all('SELECT status, COUNT(*) AS n FROM shared_rides GROUP BY status').map((r) => [r.status, r.n]));
  const fees = one(`SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS total,
                    COALESCE(SUM(CASE WHEN status='due' THEN amount ELSE 0 END),0) AS due FROM platform_fees`);
  const users = Object.fromEntries(all("SELECT role || ':' || verification_status AS k, COUNT(*) AS n FROM users GROUP BY k").map((r) => [r.k, r.n]));
  const openRequests = one("SELECT COUNT(*) AS n FROM ride_requests WHERE status = 'open'").n;
  return {
    ridesByStatus: byStatus,
    openRequests,
    openSos: one("SELECT COUNT(*) AS n FROM sos_alerts WHERE status = 'open'").n,
    activeRecurring: one('SELECT COUNT(*) AS n FROM recurring_bookings WHERE is_active = 1').n,
    averageRating: one('SELECT ROUND(AVG(stars),1) AS a FROM ratings').a,
    users,
    revenue: {
      currency: 'EGP',
      feePerCompletedRide: toEgp(PLATFORM_FEE_PIASTERS),
      completedRides: fees.n,
      platformRevenue: toEgp(fees.total), // = EGP 5 × completed rides
      outstandingFromDrivers: toEgp(fees.due),
    },
  };
}

export function listFees({ status } = {}) {
  const rows = all(
    `SELECT f.*, u.full_name FROM platform_fees f JOIN users u ON u.id = f.driver_id
     ${status ? 'WHERE f.status = ?' : ''} ORDER BY f.id DESC LIMIT 500`, ...(status ? [status] : []));
  return rows.map((f) => ({ id: f.id, rideId: f.ride_id, driverId: f.driver_id, driverName: f.full_name, amount: toEgp(f.amount), status: f.status, createdAt: f.created_at, settledAt: f.settled_at }));
}

/** Marks all due EGP 5 fees for a driver as collected. */
export function settleDriverFees(driverId) {
  const info = run("UPDATE platform_fees SET status = 'settled', settled_at = ? WHERE driver_id = ? AND status = 'due'", now().toISOString(), driverId);
  return { settled: Number(info.changes) };
}

export const getTariffView = () => {
  const t = getTariff();
  return { baseFare: toEgp(t.baseFare), perKm: toEgp(t.perKm), minFare: toEgp(t.minFare), roundTo: toEgp(t.roundTo), platformFeePerRide: toEgp(PLATFORM_FEE_PIASTERS) };
};

export function updateTariff(raw) {
  const egp = z.coerce.number().min(0).max(100000);
  const t = z.object({ baseFare: egp.optional(), perKm: egp.optional(), minFare: egp.optional(), roundTo: egp.optional() }).parse(raw);
  const piasters = Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined).map(([k, v]) => [k, Math.round(v * 100)]));
  try {
    setTariff(piasters);
  } catch (e) {
    throw badRequest('INVALID_TARIFF', e.message);
  }
  return getTariffView();
}
