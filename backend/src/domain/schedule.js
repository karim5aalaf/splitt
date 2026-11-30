import { config } from '../config.js';
import { addMinutes, minutesOfDay } from '../lib/clock.js';
import { arrivalInstant } from './bookingRules.js';

/**
 * Pickup planning. Passengers choose when they want to ARRIVE; the app works backwards:
 *
 *   pickup = arrival − drive time (× rush-hour factor) − safety margin − extra pickup stops
 *   safety margin = 10 min + 20% of the (adjusted) drive time
 *
 * The margin absorbs the driver's free waiting minutes and normal traffic surprises, so the
 * promised arrival time holds. Without live traffic data, rush hours (Sun–Thu, 07:00–10:00 and
 * 15:00–19:00 Cairo) are assumed 30% slower.
 */

const weekdayOf = (isoDate) => {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/** True when the arrival slot falls in rush hour on a working day. */
export function isRushHour(travelDate, arrivalTime) {
  if (!config.rushWeekdays.includes(weekdayOf(travelDate))) return false;
  const t = minutesOfDay(arrivalTime);
  return config.rushHours.some(([from, to]) => t >= minutesOfDay(from) && t <= minutesOfDay(to));
}

/** Rounds an instant DOWN to the previous 5 minutes, so pickup times read cleanly (07:45, not 07:47). */
const floor5 = (d) => new Date(Math.floor(d.getTime() / 300_000) * 300_000);

/**
 * @param {{travelDate: string, arrivalTime: string, driveMinutes: number, stops?: number}} p
 * @returns {{arrivalAt: Date, pickupAt: Date, driveMinutes: number, marginMinutes: number, rush: boolean}}
 */
export function planPickup({ travelDate, arrivalTime, driveMinutes, stops = 1 }) {
  const rush = isRushHour(travelDate, arrivalTime);
  const drive = Math.ceil(Math.max(1, driveMinutes) * (rush ? config.rushHourFactor : 1));
  const margin = config.safetyMarginMinutes + Math.ceil(drive * config.safetyMarginShare);
  const extraStops = Math.max(0, stops - 1) * config.pickupStopMinutes;
  const arrivalAt = arrivalInstant(travelDate, arrivalTime);
  const pickupAt = floor5(addMinutes(arrivalAt, -(drive + margin + extraStops)));
  return { arrivalAt, pickupAt, driveMinutes: drive, marginMinutes: margin, rush };
}

/** Cairo wall-clock HH:MM of an instant. */
export const cairoClock = (date) => new Date(date).toLocaleTimeString('en-GB', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
