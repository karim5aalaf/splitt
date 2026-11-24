import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run } from '../db/index.js';
import { bookableDates, isValidSlot } from '../domain/bookingRules.js';
import { now } from '../lib/clock.js';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { notify } from './notificationService.js';
import { assertCanBook, postRequest, suggestMatchesFor } from './passengerService.js';
import { getActiveArea, getActiveDestination } from './geoService.js';
import { pendingFor } from './legalService.js';

/**
 * Repeating bookings (phase 2). The previous-day rule still holds: a real ride request is posted
 * automatically at the start of the day BEFORE each trip (by the minute job), never earlier.
 * Weekdays use 0 = Sunday … 6 = Saturday.
 */

const schema = z.object({
  destinationId: z.coerce.number().int().positive(),
  areaId: z.coerce.number().int().positive(),
  departureTime: z.string().refine(isValidSlot, 'Departure time must be a 15-minute slot.'),
  flexMinutes: z.coerce.number().int().refine((n) => config.flexOptions.includes(n)).default(0),
  womenOnly: z.boolean().default(false),
  weekdays: z.array(z.coerce.number().int().min(0).max(6)).min(1, 'Pick at least one day.'),
});

export const weekdayOf = (isoDate) => {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

function view(r) {
  const dest = one('SELECT id, name FROM destinations WHERE id = ?', r.destination_id);
  const area = one('SELECT id, name FROM areas WHERE id = ?', r.area_id);
  return {
    id: r.id, destination: dest, area, departureTime: r.departure_time, flexMinutes: r.flex_minutes, womenOnly: !!r.women_only,
    weekdays: r.weekdays.split(',').map(Number), isActive: !!r.is_active, lastPostedFor: r.last_generated_for, createdAt: r.created_at,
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
  const info = run(
    `INSERT INTO recurring_bookings (passenger_id, destination_id, area_id, departure_time, flex_minutes, women_only, weekdays, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    user.id, input.destinationId, input.areaId, input.departureTime, input.flexMinutes, input.womenOnly ? 1 : 0,
    [...new Set(input.weekdays)].sort().join(','), now().toISOString());
  const id = Number(info.lastInsertRowid);
  generateDue({ onlyId: id }); // post tomorrow's ride right away if tomorrow is one of the days
  return view(one('SELECT * FROM recurring_bookings WHERE id = ?', id));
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

/** Posts tomorrow's requests for every active repeating booking that covers tomorrow's weekday. */
export function generateDue({ onlyId } = {}) {
  const tomorrow = bookableDates()[0];
  const wd = weekdayOf(tomorrow);
  const rows = all(
    `SELECT * FROM recurring_bookings WHERE is_active = 1 AND (last_generated_for IS NULL OR last_generated_for < ?) ${onlyId ? 'AND id = ?' : ''}`,
    tomorrow, ...(onlyId ? [onlyId] : []));
  let posted = 0;
  for (const r of rows) {
    if (!r.weekdays.split(',').map(Number).includes(wd)) continue;
    run('UPDATE recurring_bookings SET last_generated_for = ? WHERE id = ?', tomorrow, r.id);
    const user = one('SELECT * FROM users WHERE id = ?', r.passenger_id);
    if (!user.is_active) continue;
    if (pendingFor(user).length) {
      notify(user.id, 'recurring_skipped', { date: tomorrow, reason: 'LEGAL_ACCEPTANCE_REQUIRED' }, { recurringId: r.id });
      continue;
    }
    try {
      const req = postRequest(user, {
        travelDate: tomorrow, departureTime: r.departure_time, destinationId: r.destination_id, areaId: r.area_id,
        flexMinutes: r.flex_minutes, womenOnly: !!r.women_only,
      }, { recurringId: r.id });
      const dest = one('SELECT name FROM destinations WHERE id = ?', r.destination_id).name;
      notify(user.id, 'recurring_posted', { destination: dest, date: tomorrow, time: r.departure_time }, { requestId: req.id });
      suggestMatchesFor(req);
      posted++;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      notify(user.id, 'recurring_skipped', { date: tomorrow, reason: e.code }, { recurringId: r.id });
    }
  }
  return posted;
}
