import { config } from '../config.js';
import { addDays, addMinutes, cairoDate, cairoLocalToUtc, daysBetween, now } from '../lib/clock.js';
import { badRequest } from '../lib/errors.js';

/**
 * Booking window (owner decision for the launch months):
 *   - passengers choose the time they want to ARRIVE, in 30-minute slots;
 *   - a ride must be booked at least 12 hours before that arrival, and at most 7 days ahead.
 * The same rule applies to creating a request and to joining one (joining is booking).
 */

/** All valid arrival slots in a day: 00:00, 00:30, ... 23:30. */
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

/** The UTC instant of a Cairo travel date + arrival slot. */
export const arrivalInstant = (travelDate, arrivalTime) => cairoLocalToUtc(travelDate, arrivalTime);

/** The earliest arrival instant that can still be booked right now. */
export const earliestBookable = (at = now()) => addMinutes(at, config.bookingMinHoursAhead * 60);

/** A request (or a join) for this arrival can be made only until this instant. */
export const matchingDeadline = (travelDate, arrivalTime) => addMinutes(arrivalInstant(travelDate, arrivalTime), -config.bookingMinHoursAhead * 60);

/** Dates (Cairo) that have at least one bookable arrival slot right now, up to 7 days ahead. */
export function bookableDates(at = now()) {
  const today = cairoDate(at);
  const earliest = earliestBookable(at);
  const lastSlot = allSlots().at(-1);
  const dates = [];
  for (let d = 0; d <= config.bookingMaxDaysAhead; d++) {
    const date = addDays(today, d);
    if (arrivalInstant(date, lastSlot) >= earliest) dates.push(date);
  }
  return dates;
}

/** The first bookable date on which the given slot can be booked (used for demo data). */
export function firstBookableDateFor(arrivalTime, at = now()) {
  return bookableDates(at).find((d) => arrivalInstant(d, arrivalTime) >= earliestBookable(at));
}

export function assertBookable(travelDate, arrivalTime, at = now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(travelDate)) throw badRequest('INVALID_DATE', 'Travel date must be YYYY-MM-DD.');
  if (!isValidSlot(arrivalTime)) {
    throw badRequest('INVALID_TIME', `Arrival time must be a ${config.slotMinutes}-minute slot such as 09:00 or 09:30.`);
  }
  if (arrivalInstant(travelDate, arrivalTime) < earliestBookable(at)) {
    throw badRequest('TOO_SOON', `Rides must be booked at least ${config.bookingMinHoursAhead} hours before you want to arrive.`);
  }
  if (daysBetween(cairoDate(at), travelDate) > config.bookingMaxDaysAhead) {
    throw badRequest('OUTSIDE_BOOKING_WINDOW', `You can book up to ${config.bookingMaxDaysAhead} days ahead.`);
  }
}
