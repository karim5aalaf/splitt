import { config } from '../config.js';
import { all, run, tx } from '../db/index.js';
import { matchingDeadline } from '../domain/bookingRules.js';
import { addDays, addMinutes, cairoDate, now } from '../lib/clock.js';
import { notify } from './notificationService.js';
import { logEvent, offerDriverBonus, openRideToDrivers, voidRide } from './rideService.js';
import { reportError } from '../lib/alerts.js';

/**
 * Time-based transitions. Runs every minute and before driver listings.
 *  - Unmatched requests (and pending join requests) close 12 hours before their arrival time:
 *    that is the booking deadline, so nobody can join them any more.
 *  - Matched rides open to drivers 2 hours before pickup; 45 minutes before, still without a
 *    driver, Splitt adds a bonus; 30 minutes before, they expire and wallet holds are refunded.
 *  - A driver who accepted but never marked arrival by 60 min after pickup is a no-show.
 */
export function runExpiry() {
  const at = now();
  const stamp = at.toISOString();
  // Requests whose matching deadline can have passed: arrival is at most 12 h ahead, so today or tomorrow.
  const horizon = addDays(cairoDate(at), 1);
  const result = { requests: 0, matchRequests: 0, rides: 0, opened: 0, bonuses: 0 };
  const closed = (r) => matchingDeadline(r.travel_date, r.arrival_time) <= at;

  tx(() => {
    const staleMatches = all(
      `SELECT m.id, t.travel_date, t.arrival_time FROM match_requests m JOIN ride_requests t ON t.id = m.target_request_id
       WHERE m.status = 'pending' AND t.travel_date <= ?`, horizon).filter(closed);
    for (const m of staleMatches) run("UPDATE match_requests SET status = 'expired', responded_at = ? WHERE id = ?", stamp, m.id);
    result.matchRequests = staleMatches.length;

    const staleRequests = all("SELECT * FROM ride_requests WHERE status = 'open' AND travel_date <= ?", horizon).filter(closed);
    for (const r of staleRequests) {
      run("UPDATE ride_requests SET status = 'expired', status_reason = 'no_match', updated_at = ? WHERE id = ?", stamp, r.id);
      notify(r.passenger_id, 'request_expired', { date: r.travel_date, time: r.arrival_time }, { requestId: r.id });
    }
    result.requests = staleRequests.length;

    // Open matched rides to drivers 2 hours before pickup.
    const openFrom = addMinutes(at, config.driverVisibleMinutes).toISOString();
    const toOpen = all("SELECT id FROM shared_rides WHERE status = 'awaiting_driver' AND drivers_notified_at IS NULL AND departure_at <= ?", openFrom);
    for (const r of toOpen) openRideToDrivers(r.id);
    result.opened = toOpen.length;

    // Still no driver 45 minutes before pickup: add a bonus and tell drivers again.
    const bonusFrom = addMinutes(at, config.driverBonusMinutes).toISOString();
    const needBonus = all(`SELECT id FROM shared_rides WHERE status = 'awaiting_driver' AND driver_id IS NULL
                             AND bonus_offered_at IS NULL AND departure_at <= ?`, bonusFrom);
    for (const r of needBonus) offerDriverBonus(r.id);
    result.bonuses = needBonus.length;

    const cutoff = addMinutes(at, config.driverAcceptCutoffMinutes).toISOString();
    const noDriver = all("SELECT * FROM shared_rides WHERE status = 'awaiting_driver' AND departure_at <= ?", cutoff);
    for (const ride of noDriver) {
      run("UPDATE shared_rides SET status = 'expired', status_reason = 'no_driver', cancelled_at = ? WHERE id = ?", stamp, ride.id);
      voidRide(ride.id);
      run("UPDATE ride_requests SET status = 'expired', status_reason = 'no_driver', updated_at = ? WHERE id IN (?, ?)",
        stamp, ride.request_a_id, ride.request_b_id);
      logEvent(ride.id, null, 'expired_no_driver');
      for (const pid of [ride.passenger_a_id, ride.passenger_b_id]) {
        notify(pid, 'ride_expired', { date: ride.travel_date, time: ride.arrival_time }, { rideId: ride.id });
      }
    }
    result.rides = noDriver.length;

    // Driver no-show: accepted but never marked arrival by 60 min after pickup → cancel and refund.
    const late = addMinutes(at, -config.driverNoShowMinutes).toISOString();
    const driverNoShows = all("SELECT * FROM shared_rides WHERE status = 'driver_assigned' AND departure_at <= ?", late);
    for (const ride of driverNoShows) {
      run("UPDATE shared_rides SET status = 'cancelled', status_reason = 'driver_no_show', cancelled_at = ? WHERE id = ?", stamp, ride.id);
      voidRide(ride.id);
      run("UPDATE ride_requests SET status = 'cancelled', status_reason = 'driver_no_show', updated_at = ? WHERE id IN (?, ?)",
        stamp, ride.request_a_id, ride.request_b_id);
      logEvent(ride.id, ride.driver_id, 'driver_no_show');
      for (const pid of [ride.passenger_a_id, ride.passenger_b_id]) {
        notify(pid, 'driver_no_show', { date: ride.travel_date, time: ride.arrival_time }, { rideId: ride.id });
      }
      notify(ride.driver_id, 'driver_no_show', { forDriver: true, date: ride.travel_date, time: ride.arrival_time }, { rideId: ride.id });
    }
    result.driverNoShows = driverNoShows.length;
  });
  return result;
}

/** Minute job: expiry first, then post upcoming repeating bookings. */
export async function runScheduledJobs() {
  runExpiry();
  const { generateDue } = await import('./recurringService.js'); // lazy: avoids an import cycle
  return generateDue();
}

export function startExpiryJob() {
  const tick = () => runScheduledJobs().catch((e) => reportError(e, 'Scheduled job failed (expiries / repeating rides / no-shows)'));
  void tick();
  const h = setInterval(tick, config.expiryJobIntervalMs);
  h.unref();
  return h;
}
