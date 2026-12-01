import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { toEgp } from '../domain/fare.js';
import { addMinutes, now } from '../lib/clock.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify } from './notificationService.js';
import { getRideOr404, logEvent, voidRide } from './rideService.js';
import { chargeNoShow, holdExtraShare, releaseHold } from './walletService.js';
import { addStrike, chargeLateBoarding, noShowAllowedFrom } from './reliabilityService.js';

/**
 * No-show policy (owner decision; Terms §12, Driver Agreement §5):
 *  - The driver confirms each passenger at the checkpoint; a no-show can be marked only after departure time.
 *  - Absent passenger: 1st no-show = warning only; from the 2nd no-show on they are charged their 50% share.
 *  - One passenger absent: the present passenger chooses — travel alone and pay the FULL fare, or cancel at no cost.
 *    Only that passenger can accept the full fare. If they don't accept within 10 minutes, the driver may cancel.
 *  - Both absent: the trip is cancelled.
 */

const ts = () => now().toISOString();

/** How many earlier no-shows this passenger has (not counting the given ride). */
export const priorNoShows = (passengerId, rideId) =>
  one("SELECT COUNT(*) AS n FROM ride_seats WHERE passenger_id = ? AND board_status = 'no_show' AND ride_id <> ?", passengerId, rideId).n;

function assertDriverOf(user, ride) {
  if (ride.driver_id !== user.id) throw forbidden('NOT_YOUR_RIDE', 'This ride is not assigned to you.');
}

/** Driver: confirm one passenger as boarded or absent. */
export function markPassenger(user, rideId, passengerId, outcome) {
  if (!['board', 'no-show'].includes(outcome)) throw badRequest('INVALID_ACTION', 'Unknown passenger action.');
  tx(() => {
    const ride = getRideOr404(rideId);
    assertDriverOf(user, ride);
    if (!['driver_arrived', 'in_progress'].includes(ride.status)) throw conflict('INVALID_STATE', 'Mark passengers after you arrive at their pickup.');
    const seat = one('SELECT * FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, passengerId);
    if (!seat) throw notFound('Passenger');
    if (!seat.pickup_arrived_at) throw conflict('INVALID_STATE', 'Mark this passenger after you arrive at their pickup.');
    if (seat.board_status !== 'pending') throw conflict('ALREADY_MARKED', 'This passenger has already been confirmed.');

    if (outcome === 'board') {
      run("UPDATE ride_seats SET board_status = 'boarded' WHERE ride_id = ? AND passenger_id = ?", ride.id, passengerId);
      chargeLateBoarding(ride, seat); // minutes 6–10 of waiting cost EGP 2.50 each
      logEvent(ride.id, user.id, 'passenger_boarded', String(passengerId));
      return;
    }

    if (!config.relaxTripTimeGates && now() < noShowAllowedFrom(seat, ride)) {
      throw conflict('TOO_EARLY', `You can mark a no-show after ${config.lateness.passengerNoShowMinutes} minutes of waiting from the pickup time.`);
    }
    // Strike ladder over 90 days: 1st warning; from the 2nd the passenger pays their share; 3rd suspends.
    const strike = addStrike(passengerId, ride.id, 'passenger_no_show');
    const charged = strike.consequence !== 'warning';
    run("UPDATE ride_seats SET board_status = 'no_show', payment_status = ?, no_show_fee = ? WHERE ride_id = ? AND passenger_id = ?",
      charged ? 'paid' : 'void', charged ? seat.fare_share : 0, ride.id, passengerId);
    if (charged) chargeNoShow(ride, seat, user.id);
    else if (seat.payment_method === 'wallet') releaseHold(ride.id, passengerId);
    // They are off the trip: a live trip link they shared stops working.
    run('UPDATE trip_shares SET revoked_at = ? WHERE ride_id = ? AND passenger_id = ? AND revoked_at IS NULL', ts(), ride.id, passengerId);
    logEvent(ride.id, user.id, 'passenger_no_show', charged ? 'charged' : 'warning');
    notify(passengerId, 'passenger_no_show', {
      charged, share: toEgp(seat.fare_share), count: strike.count, wallet: seat.payment_method === 'wallet', home: seat.pickup_mode === 'home',
    }, { rideId: ride.id });

    // If the other passenger is not absent, they now decide: full fare alone, or cancel.
    const other = one("SELECT * FROM ride_seats WHERE ride_id = ? AND passenger_id <> ?", ride.id, passengerId);
    if (other.board_status !== 'no_show') {
      run("UPDATE shared_rides SET solo_status = 'pending', solo_requested_at = ? WHERE id = ?", ts(), ride.id);
      notify(other.passenger_id, 'partner_no_show_choice', { total: toEgp(ride.total_fare + (other.extra_fare ?? 0)), minutes: config.soloDecisionMinutes }, { rideId: ride.id });
    } else {
      run('UPDATE shared_rides SET solo_status = NULL WHERE id = ?', ride.id);
    }
  });
}

const soloSchema = z.object({ accept: z.boolean(), payCash: z.boolean().optional() });

/** Present passenger: travel alone and pay the full fare, or cancel at no cost. */
export function soloDecision(user, rideId, raw) {
  const { accept, payCash } = soloSchema.parse(raw ?? {});
  tx(() => {
    const ride = getRideOr404(rideId);
    const seat = one('SELECT * FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, user.id);
    if (!seat) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
    if (!['driver_arrived', 'in_progress'].includes(ride.status) || ride.solo_status !== 'pending' || seat.board_status === 'no_show') {
      throw conflict('NO_DECISION_NEEDED', 'There is no decision to make for this ride.');
    }
    if (!accept) {
      run("UPDATE shared_rides SET solo_status = 'declined' WHERE id = ?", ride.id);
      cancelForNoShow(ride, user.id, 'partner_no_show');
      return;
    }
    // Travelling alone: the whole shared fare plus this passenger's own extras (e.g. their farther drop-off).
    const soloFare = ride.total_fare + (seat.extra_fare ?? 0);
    const extra = soloFare - seat.fare_share;
    let method = seat.payment_method;
    if (method === 'wallet' && payCash) {
      releaseHold(ride.id, user.id);
      method = 'cash';
    } else if (method === 'wallet') {
      holdExtraShare(user.id, ride.id, extra);
    }
    run('UPDATE ride_seats SET fare_share = ?, payment_method = ? WHERE ride_id = ? AND passenger_id = ?', soloFare, method, ride.id, user.id);
    run("UPDATE shared_rides SET solo_status = 'accepted' WHERE id = ?", ride.id);
    logEvent(ride.id, user.id, 'solo_accepted', String(soloFare));
    notify(ride.driver_id, 'solo_accepted', { total: toEgp(soloFare) }, { rideId: ride.id });
  });
}

/** Driver: cancel because of no-shows (both absent, the present passenger declined, or no answer in time). */
export function driverCancelNoShow(user, rideId) {
  tx(() => {
    const ride = getRideOr404(rideId);
    assertDriverOf(user, ride);
    if (!['driver_arrived', 'in_progress'].includes(ride.status)) throw conflict('INVALID_STATE', 'This ride cannot be cancelled now.');
    const seats = all('SELECT * FROM ride_seats WHERE ride_id = ?', ride.id);
    const absent = seats.filter((s) => s.board_status === 'no_show').length;
    if (absent === 0) throw conflict('NO_NO_SHOW', 'Mark the absent passenger as a no-show first.');
    if (ride.solo_status === 'accepted') throw conflict('SOLO_ACCEPTED', 'The passenger agreed to pay the full fare — start the trip.');
    const waited = ride.solo_requested_at && now() >= addMinutes(new Date(ride.solo_requested_at), config.soloDecisionMinutes);
    if (absent < seats.length && ride.solo_status === 'pending' && !waited && !config.relaxTripTimeGates) {
      throw conflict('SOLO_DECISION_PENDING', `Give the passenger ${config.soloDecisionMinutes} minutes to decide before cancelling.`);
    }
    cancelForNoShow(ride, user.id, absent === seats.length ? 'all_no_show' : 'partner_no_show');
  });
}

function cancelForNoShow(ride, actorId, reason) {
  run("UPDATE shared_rides SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, status_reason = ? WHERE id = ?",
    ts(), actorId, reason, ride.id);
  voidRide(ride.id); // releases the present passenger's wallet hold; charged no-show fees stay
  run("UPDATE ride_requests SET status = 'cancelled', status_reason = ?, updated_at = ? WHERE id IN (?, ?)",
    reason, ts(), ride.request_a_id, ride.request_b_id);
  logEvent(ride.id, actorId, 'cancelled_no_show', reason);
  for (const s of all("SELECT passenger_id FROM ride_seats WHERE ride_id = ? AND board_status <> 'no_show'", ride.id)) {
    notify(s.passenger_id, 'ride_cancelled_no_show', {}, { rideId: ride.id });
  }
  if (ride.driver_id && ride.driver_id !== actorId) notify(ride.driver_id, 'ride_cancelled_no_show', { forDriver: true }, { rideId: ride.id });
}
