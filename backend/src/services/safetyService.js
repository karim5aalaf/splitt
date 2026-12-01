import crypto from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run } from '../db/index.js';
import { matchingDeadline } from '../domain/bookingRules.js';
import { cairoClock } from '../domain/schedule.js';
import { addMinutes, now } from '../lib/clock.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notifyAdmins } from './notificationService.js';
import { getRideOr404 } from './rideService.js';

const ts = () => now().toISOString();
const partiesOf = (ride) => [ride.passenger_a_id, ride.passenger_b_id, ride.driver_id].filter(Boolean);

// ---------- reputation ----------

/**
 * Rating average + reliability for a user.
 * Passenger reliability = completed rides / (completed + no-shows + rides they cancelled after matching).
 * Driver reliability    = completed rides / (completed + rides they withdrew from after accepting).
 * Null until the user has some history, so newcomers aren't penalised.
 */
export function reputation(userId) {
  const r = one('SELECT AVG(stars) AS avg, COUNT(*) AS n FROM ratings WHERE ratee_id = ?', userId);
  const role = one('SELECT role FROM users WHERE id = ?', userId)?.role;
  let completed = 0;
  let failed = 0;
  if (role === 'driver') {
    completed = one("SELECT COUNT(*) AS n FROM shared_rides WHERE driver_id = ? AND status = 'completed'", userId).n;
    // A driver no-show counts even when the passengers were the ones who cancelled (driver 15+ minutes late).
    failed = one("SELECT COUNT(*) AS n FROM ride_events WHERE actor_id = ? AND event = 'driver_withdrew'", userId).n
      + one("SELECT COUNT(*) AS n FROM shared_rides WHERE driver_id = ? AND status_reason = 'driver_no_show'", userId).n;
  } else {
    completed = one(`SELECT COUNT(*) AS n FROM ride_seats s JOIN shared_rides r ON r.id = s.ride_id
                     WHERE s.passenger_id = ? AND r.status = 'completed' AND s.board_status <> 'no_show'`, userId).n;
    // Cancelling because the partner or the driver did not come is allowed at no cost and does not count.
    // Nor does cancelling early: before a driver accepted and while the partner can still find someone else.
    const lateCancels = all(`SELECT travel_date, arrival_time, cancelled_at, driver_id FROM shared_rides WHERE cancelled_by = ?
             AND COALESCE(status_reason, '') NOT IN ('partner_no_show', 'all_no_show', 'driver_no_show')`, userId)
      .filter((c) => c.driver_id || !c.cancelled_at || new Date(c.cancelled_at) >= matchingDeadline(c.travel_date, c.arrival_time)).length;
    failed = one("SELECT COUNT(*) AS n FROM ride_seats WHERE passenger_id = ? AND board_status = 'no_show'", userId).n + lateCancels;
  }
  const total = completed + failed;
  return {
    rating: r.n ? Math.round(r.avg * 10) / 10 : null,
    ratingCount: r.n,
    completedRides: completed,
    reliability: total ? Math.round((completed / total) * 100) : null,
  };
}

// ---------- ratings ----------

const ratingSchema = z.object({
  rateeId: z.coerce.number().int().positive(),
  stars: z.coerce.number().int().min(1).max(5),
  comment: z.string().trim().max(300).optional(),
});

/** After a completed ride, each person can rate the others in the ride once (within 7 days). */
export function rateRide(user, rideId, raw) {
  const { rateeId, stars, comment } = ratingSchema.parse(raw);
  const ride = getRideOr404(rideId);
  const parties = partiesOf(ride);
  if (!parties.includes(user.id)) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
  if (!parties.includes(rateeId) || rateeId === user.id) throw badRequest('INVALID_RATEE', 'You can only rate the other people in this ride.');
  if (ride.status !== 'completed') throw conflict('NOT_COMPLETED', 'You can rate a ride once it is completed.');
  if (now() > addMinutes(new Date(ride.completed_at), config.ratingWindowDays * 24 * 60)) throw conflict('RATING_CLOSED', 'Ratings close 7 days after the trip.');
  const ins = run('INSERT OR IGNORE INTO ratings (ride_id, rater_id, ratee_id, stars, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ride.id, user.id, rateeId, stars, comment ?? null, ts());
  if (ins.changes === 0) throw conflict('ALREADY_RATED', 'You already rated this person for this ride.');
  return { ok: true };
}

export const myRatingsFor = (rideId, raterId) =>
  all('SELECT ratee_id, stars FROM ratings WHERE ride_id = ? AND rater_id = ?', rideId, raterId).map((r) => ({ rateeId: r.ratee_id, stars: r.stars }));

// ---------- trip sharing ----------

const SHAREABLE = ['awaiting_driver', 'driver_assigned', 'driver_arrived', 'in_progress', 'completed'];

/** A passenger creates (or reuses) a private link family/friends can open to follow the trip. */
export function shareTrip(user, rideId) {
  const ride = getRideOr404(rideId);
  if (![ride.passenger_a_id, ride.passenger_b_id].includes(user.id)) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
  if (!SHAREABLE.includes(ride.status)) throw conflict('NOT_SHAREABLE', 'This ride can no longer be shared.');
  if (one('SELECT board_status FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, user.id)?.board_status === 'no_show') {
    throw conflict('NOT_SHAREABLE', 'This ride can no longer be shared.');
  }
  let row = one('SELECT * FROM trip_shares WHERE ride_id = ? AND passenger_id = ?', ride.id, user.id);
  if (!row) {
    run('INSERT INTO trip_shares (token, ride_id, passenger_id, created_at) VALUES (?, ?, ?, ?)',
      crypto.randomBytes(18).toString('base64url'), ride.id, user.id, ts());
    row = one('SELECT * FROM trip_shares WHERE ride_id = ? AND passenger_id = ?', ride.id, user.id);
  } else if (row.revoked_at) {
    // Sharing again gives a new link, so people who had the old one can't follow the trip any more.
    const token = crypto.randomBytes(18).toString('base64url');
    run('UPDATE trip_shares SET token = ?, revoked_at = NULL, created_at = ? WHERE token = ?', token, ts(), row.token);
    row = one('SELECT * FROM trip_shares WHERE token = ?', token);
  }
  return { token: row.token, url: `${config.publicWebUrl}/share/${row.token}` };
}

export function revokeShare(user, rideId) {
  run('UPDATE trip_shares SET revoked_at = ? WHERE ride_id = ? AND passenger_id = ?', ts(), rideId, user.id);
  return { ok: true };
}

/** Public, read-only trip status for a share link. No phone numbers or ID data. */
export function publicTrip(token) {
  const s = one('SELECT * FROM trip_shares WHERE token = ? AND revoked_at IS NULL', token);
  if (!s) throw notFound('Shared trip');
  const ride = getRideOr404(s.ride_id);
  const sharer = one('SELECT full_name FROM users WHERE id = ?', s.passenger_id);
  // The sharer's own pickup (they may have moved to another meeting point, or be collected at home)
  // and their own destination (with two drop-offs it can be the second one).
  const seat = one('SELECT pickup_mode, pickup_checkpoint_id, pickup_at, destination_id FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, s.passenger_id);
  const atHome = seat?.pickup_mode === 'home';
  const cp = atHome ? null
    : one('SELECT c.name, c.landmark, c.lat, c.lng, a.name AS area FROM checkpoints c JOIN areas a ON a.id = c.area_id WHERE c.id = ?', seat?.pickup_checkpoint_id ?? ride.checkpoint_id);
  const dest = one('SELECT name, lat, lng FROM destinations WHERE id = ?', seat?.destination_id ?? ride.destination_id);
  let driver = null;
  if (ride.driver_id) {
    const d = one('SELECT u.full_name, p.vehicle_make, p.vehicle_model, p.vehicle_color, p.plate_number FROM users u JOIN driver_profiles p ON p.user_id = u.id WHERE u.id = ?', ride.driver_id);
    driver = { firstName: d.full_name.split(' ')[0], vehicle: `${d.vehicle_color} ${d.vehicle_make} ${d.vehicle_model}`, plateNumber: d.plate_number };
  }
  const events = all('SELECT event, created_at FROM ride_events WHERE ride_id = ? ORDER BY id', ride.id);
  return {
    sharedBy: sharer.full_name.split(' ')[0],
    status: ride.status,
    travelDate: ride.travel_date,
    arrivalTime: ride.arrival_time,
    pickupTime: cairoClock(seat?.pickup_at ?? ride.departure_at),
    // A home pickup is never located on the shared link: only that it is "at home".
    pickupMode: atHome ? 'home' : 'checkpoint',
    checkpoint: cp ? { name: cp.name, landmark: cp.landmark, area: cp.area, lat: cp.lat, lng: cp.lng } : null,
    destination: dest,
    driver,
    timeline: events.map((e) => ({ event: e.event, at: e.created_at })),
    updatedAt: events.at(-1)?.created_at ?? ride.created_at,
  };
}

// ---------- SOS ----------

const sosSchema = z.object({
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  note: z.string().trim().max(300).optional(),
});

/** Anyone in an active ride can raise SOS: admins are alerted immediately; emergency numbers are returned. */
export function raiseSos(user, rideId, raw = {}) {
  const input = sosSchema.parse(raw ?? {});
  const ride = getRideOr404(rideId);
  if (!partiesOf(ride).includes(user.id)) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
  if (!['driver_assigned', 'driver_arrived', 'in_progress'].includes(ride.status)) throw conflict('NOT_ACTIVE', 'SOS is available during an active ride.');
  const info = run('INSERT INTO sos_alerts (ride_id, user_id, lat, lng, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ride.id, user.id, input.lat ?? null, input.lng ?? null, input.note ?? null, ts());
  const name = one('SELECT full_name FROM users WHERE id = ?', user.id).full_name;
  notifyAdmins('sos_alert', { rideId: ride.id, name, note: input.note }, { rideId: ride.id, sosId: Number(info.lastInsertRowid) });
  return { alertId: Number(info.lastInsertRowid), emergencyNumbers: config.emergencyNumbers };
}

export function listSos({ status } = {}) {
  return all(
    `SELECT s.*, u.full_name, u.phone, u.role FROM sos_alerts s JOIN users u ON u.id = s.user_id
     ${status ? 'WHERE s.status = ?' : ''} ORDER BY s.id DESC LIMIT 100`, ...(status ? [status] : []))
    .map((s) => ({ id: s.id, rideId: s.ride_id, user: { id: s.user_id, name: s.full_name, phone: s.phone, role: s.role },
      lat: s.lat, lng: s.lng, note: s.note, status: s.status, createdAt: s.created_at, resolvedAt: s.resolved_at }));
}

export function resolveSos(admin, id) {
  const s = one('SELECT * FROM sos_alerts WHERE id = ?', id);
  if (!s) throw notFound('SOS alert');
  run("UPDATE sos_alerts SET status = 'resolved', resolved_at = ?, resolved_by = ? WHERE id = ?", ts(), admin.id, id);
  return { ok: true };
}
