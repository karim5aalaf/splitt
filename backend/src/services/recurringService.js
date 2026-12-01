import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run } from '../db/index.js';
import { arrivalInstant, earliestBookable, isValidSlot } from '../domain/bookingRules.js';
import { addDays, cairoDate, now } from '../lib/clock.js';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { notify } from './notificationService.js';
import { assertCanBook, postRequest, suggestMatchesFor } from './passengerService.js';
import { getActiveArea, getActiveDestination } from './geoService.js';
import { pendingFor } from './legalService.js';

/**
 * Repeating bookings. A real ride request is posted automatically (by the minute job) a couple of
 * days before each trip, so there is time to find a partner — always respecting the 12-hour rule.
 * Weekdays use 0 = Sunday … 6 = Saturday.
 */

const schema = z.object({
  destinationId: z.coerce.number().int().positive(),
  areaId: z.coerce.number().int().positive(),
  arrivalTime: z.string().refine(isValidSlot, `Arrival time must be a ${config.slotMinutes}-minute slot.`),
  flexMinutes: z.coerce.number().int().refine((n) => config.flexOptions.includes(n)).default(0),
  womenOnly: z.boolean().default(false),
  weekdays: z.array(z.coerce.number().int().min(0).max(6)).min(1, 'Pick at least one day.'),
  // Weekly plan: also book the way back each day, and/or a home pickup.
  returnArrivalTime: z.string().refine(isValidSlot, `Return time must be a ${config.slotMinutes}-minute slot.`).optional(),
  pickupMode: z.enum(['checkpoint', 'home']).default('checkpoint'),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  homeAddress: z.string().trim().max(200).optional(),
});

export const weekdayOf = (isoDate) => {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

function view(r) {
  const dest = one('SELECT id, name FROM destinations WHERE id = ?', r.destination_id);
  const area = one('SELECT id, name FROM areas WHERE id = ?', r.area_id);
  return {
    id: r.id, destination: dest, area, arrivalTime: r.arrival_time, flexMinutes: r.flex_minutes, womenOnly: !!r.women_only,
    weekdays: r.weekdays.split(',').map(Number), isActive: !!r.is_active, lastPostedFor: r.last_generated_for, createdAt: r.created_at,
    returnArrivalTime: r.return_arrival_time ?? null, pickupMode: r.pickup_mode ?? 'checkpoint',
    partner: partnerOf(r.id),
  };
}

function getOwn(user, id) {
  const r = one('SELECT * FROM recurring_bookings WHERE id = ?', id);
  if (!r) throw notFound('Repeating booking');
  if (r.passenger_id !== user.id) throw forbidden('NOT_YOURS', 'This is not your repeating booking.');
  return r;
}

export function listRecurring(user) {
  return all('SELECT * FROM recurring_bookings WHERE passenger_id = ? ORDER BY id DESC', user.id).map(view);
}

export function createRecurring(user, raw) {
  assertCanBook(user);
  const input = schema.parse(raw);
  getActiveDestination(input.destinationId);
  getActiveArea(input.areaId);
  if (input.womenOnly && user.gender !== 'female') throw badRequest('WOMEN_ONLY_FEMALE', 'Only female passengers can request a women-only ride.');
  if (input.pickupMode === 'home' && (input.lat == null || input.lng == null)) throw badRequest('HOME_LOCATION_REQUIRED', 'Set your home location on the map first.');
  const id = insertRecurring(user.id, input);
  generateDue({ onlyId: id }); // post the next trips right away if they fall in the next couple of days
  return view(one('SELECT * FROM recurring_bookings WHERE id = ?', id));
}

/** Stores a repeating booking (also used when two partners agree to ride together every week). */
export function insertRecurring(passengerId, input) {
  const info = run(
    `INSERT INTO recurring_bookings (passenger_id, destination_id, area_id, arrival_time, flex_minutes, women_only, weekdays,
       return_arrival_time, pickup_mode, home_lat, home_lng, home_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    passengerId, input.destinationId, input.areaId, input.arrivalTime, input.flexMinutes ?? 0, input.womenOnly ? 1 : 0,
    [...new Set(input.weekdays)].sort().join(','), input.returnArrivalTime ?? null, input.pickupMode ?? 'checkpoint',
    input.pickupMode === 'home' ? input.lat : null, input.pickupMode === 'home' ? input.lng : null, input.homeAddress ?? null,
    now().toISOString());
  return Number(info.lastInsertRowid);
}

/** The weekly partner linked to a repeating booking, if any. */
function partnerOf(recurringId) {
  const p = one(`SELECT * FROM partnerships WHERE status = 'active' AND (recurring_a_id = ? OR recurring_b_id = ?)`, recurringId, recurringId);
  if (!p) return null;
  const otherId = p.recurring_a_id === recurringId ? p.passenger_b_id : p.passenger_a_id;
  const u = one('SELECT full_name FROM users WHERE id = ?', otherId);
  return { partnershipId: p.id, name: u.full_name.split(' ')[0] };
}

export function setRecurringActive(user, id, active) {
  getOwn(user, id);
  run('UPDATE recurring_bookings SET is_active = ? WHERE id = ?', active ? 1 : 0, id);
  if (active) generateDue({ onlyId: id });
  return view(one('SELECT * FROM recurring_bookings WHERE id = ?', id));
}

export function deleteRecurring(user, id) {
  getOwn(user, id);
  run('UPDATE ride_requests SET recurring_id = NULL WHERE recurring_id = ?', id);
  run('DELETE FROM recurring_bookings WHERE id = ?', id);
  return { ok: true };
}

/**
 * Posts upcoming trips (up to `recurringPostDaysAhead` days ahead) for every active repeating booking.
 * A trip is posted once (last_generated_for remembers the latest travel date handled) and only while
 * it is still at least 12 hours away.
 */
export function generateDue({ onlyId } = {}) {
  const today = cairoDate();
  const upcoming = [];
  for (let d = 0; d <= config.recurringPostDaysAhead; d++) upcoming.push(addDays(today, d));
  const rows = all(`SELECT * FROM recurring_bookings WHERE is_active = 1 ${onlyId ? 'AND id = ?' : ''}`, ...(onlyId ? [onlyId] : []));
  let posted = 0;
  for (const r of rows) {
    const days = r.weekdays.split(',').map(Number);
    for (const date of upcoming) {
      if (r.last_generated_for && date <= r.last_generated_for) continue;
      if (!days.includes(weekdayOf(date))) continue;
      if (arrivalInstant(date, r.arrival_time) < earliestBookable()) continue; // too close: wait for the next one
      run('UPDATE recurring_bookings SET last_generated_for = ? WHERE id = ?', date, r.id);
      r.last_generated_for = date;
      const user = one('SELECT * FROM users WHERE id = ?', r.passenger_id);
      if (!user.is_active) break;
      if (pendingFor(user).length) {
        notify(user.id, 'recurring_skipped', { date, reason: 'LEGAL_ACCEPTANCE_REQUIRED' }, { recurringId: r.id });
        continue;
      }
      try {
        const req = postRequest(user, {
          travelDate: date, arrivalTime: r.arrival_time, destinationId: r.destination_id, areaId: r.area_id,
          flexMinutes: r.flex_minutes, womenOnly: !!r.women_only,
          ...(r.return_arrival_time ? { returnArrivalTime: r.return_arrival_time } : {}),
          ...(r.pickup_mode === 'home' ? { pickupMode: 'home', lat: r.home_lat, lng: r.home_lng, homeAddress: r.home_address ?? undefined } : {}),
        }, { recurringId: r.id });
        // A weekly partner whose own repeating ride is on: the trip is booked with them right after
        // (one "Booked with …" alert), so no "posted" alert and no suggestions to other passengers.
        const withPartner = one(`SELECT 1 AS x FROM partnerships p JOIN recurring_bookings o
            ON o.id = CASE WHEN p.recurring_a_id = ? THEN p.recurring_b_id ELSE p.recurring_a_id END
          WHERE p.status = 'active' AND ? IN (p.recurring_a_id, p.recurring_b_id) AND o.is_active = 1`, r.id, r.id);
        if (!withPartner) {
          if (req.returnRequest) suggestMatchesFor(req.returnRequest);
          const dest = one('SELECT name FROM destinations WHERE id = ?', r.destination_id).name;
          notify(user.id, 'recurring_posted', { destination: dest, date, time: r.arrival_time }, { requestId: req.id });
          suggestMatchesFor(req);
        }
        posted++;
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        notify(user.id, 'recurring_skipped', { date, reason: e.code }, { recurringId: r.id });
      }
    }
  }
  return posted;
}
