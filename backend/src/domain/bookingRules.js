import { config } from '../config.js';
import { addDays, cairoDate, daysBetween, now } from '../lib/clock.js';
import { badRequest } from '../lib/errors.js';

/** Dates a passenger may book (or join) right now — by default only tomorrow (Cairo). */
export function bookableDates(at = now()) {
  const today = cairoDate(at);
  const dates = [];
  for (let d = config.bookingMinDaysAhead; d <= config.bookingMaxDaysAhead; d++) dates.push(addDays(today, d));
  return dates;
}

/** All valid departure slots in a day: 00:00, 00:15, ... 23:45. */
export function allSlots() {
  const out = [];
  for (let m = 0; m < 24 * 60; m += config.slotMinutes) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }
  return out;
}

export function isValidSlot(hhmm) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return false;
  return Number(hhmm.slice(3)) % config.slotMinutes === 0;
}

/**
 * Brief section 3: rides must be booked on the previous calendar day; no same-day bookings.
 * Used for creating a request AND for joining one (D3).
 */
export function assertBookable(travelDate, departureTime, at = now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(travelDate)) throw badRequest('INVALID_DATE', 'Travel date must be YYYY-MM-DD.');
  if (!isValidSlot(departureTime)) {
    throw badRequest('INVALID_TIME', `Departure time must be a ${config.slotMinutes}-minute slot such as 09:00 or 09:15.`);
  }
  const today = cairoDate(at);
  const ahead = daysBetween(today, travelDate);
  if (ahead <= 0) {
    throw badRequest('SAME_DAY_NOT_ALLOWED', 'Rides must be booked on the previous day. Same-day bookings are not allowed.');
  }
  if (ahead < config.bookingMinDaysAhead || ahead > config.bookingMaxDaysAhead) {
    throw badRequest(
      'OUTSIDE_BOOKING_WINDOW',
      `You can only book rides for ${bookableDates(at).join(', ')}. Please book on the day before you travel.`,
    );
  }
}
