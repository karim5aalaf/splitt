import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { splitFare, toEgp } from '../domain/fare.js';
import { assignSeats, vehicleFits } from '../domain/seating.js';
import { addMinutes, cairoDate, cairoLocalToUtc, daysBetween, now } from '../lib/clock.js';
import { haversineKm, round2 } from '../lib/geo.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { notify } from './notificationService.js';
import { holdShares, releaseHolds } from './walletService.js';

const ts = () => now().toISOString();

export function logEvent(rideId, actorId, event, detail = null) {
  run('INSERT INTO ride_events (ride_id, actor_id, event, detail, created_at) VALUES (?, ?, ?, ?, ?)',
    rideId, actorId, event, detail, ts());
}

export function getRideOr404(id) {
  const r = one('SELECT * FROM shared_rides WHERE id = ?', id);
  if (!r) throw notFound('Ride');
  return r;
}

/**
 * Stage 6 → 7: creates the shared ride for a confirmed passenger pair (must run inside tx()).
 * The checkpoint, departure time (the posted request's) and fare are the ones both passengers saw.
 * Wallet payers' shares are held now and released if the ride never happens.
 */
export function createSharedRide(match, reqA, reqB) {
  const userA = one('SELECT id, gender FROM users WHERE id = ?', reqA.passenger_id);
  const userB = one('SELECT id, gender FROM users WHERE id = ?', reqB.passenger_id);
  const seating = assignSeats(userA, userB);
  const fare = splitFare(match.proposed_total_fare);
  const cp = one('SELECT * FROM checkpoints WHERE id = ?', match.proposed_checkpoint_id);
  const dest = one('SELECT * FROM destinations WHERE id = ?', reqA.destination_id);
  // Real road distance/time from Google when the match was planned with it; otherwise an estimate.
  const roadKm = match.proposed_distance_km ?? round2(haversineKm(cp, dest) * config.roadDistanceFactor);
  const durationMin = match.proposed_duration_min ?? Math.max(10, Math.round((roadKm / config.averageSpeedKmh) * 60));
  const departureAt = cairoLocalToUtc(reqA.travel_date, reqA.departure_time);
  const arrivalAt = addMinutes(departureAt, -config.checkpointArrivalLeadMinutes);
  const womenOnly = reqA.women_only || reqB.women_only ? 1 : 0;

  const info = run(
    `INSERT INTO shared_rides (match_request_id, request_a_id, request_b_id, passenger_a_id, passenger_b_id,
        destination_id, checkpoint_id, travel_date, departure_time, departure_at, checkpoint_arrival_at,
        distance_km, est_duration_min, total_fare, passenger_share, platform_fee, driver_net,
        required_front_seats, required_rear_seats, women_only, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    match.id, reqA.id, reqB.id, userA.id, userB.id, reqA.destination_id, cp.id, reqA.travel_date,
    reqA.departure_time, departureAt.toISOString(), arrivalAt.toISOString(), roadKm, durationMin,
    fare.total, fare.perPassenger, fare.platformFee, fare.driverNet,
    seating.requiredFront, seating.requiredRear, womenOnly, ts(),
  );
  const rideId = Number(info.lastInsertRowid);
  const methods = holdShares(rideId, [userA.id, userB.id], fare.perPassenger);
  for (const s of seating.seats) {
    run('INSERT INTO ride_seats (ride_id, passenger_id, seat, fare_share, payment_method) VALUES (?, ?, ?, ?, ?)',
      rideId, s.passengerId, s.seat, fare.perPassenger, methods[s.passengerId]);
  }
  logEvent(rideId, null, 'passengers_matched', `Checkpoint: ${cp.name}`);
  return { rideId, seating, checkpoint: cp, destination: dest, fare };
}

/** Approved drivers who serve the checkpoint's area and whose vehicle fits the seating. */
export function eligibleDriverIds(ride) {
  const cp = one('SELECT area_id FROM checkpoints WHERE id = ?', ride.checkpoint_id);
  return all(
    `SELECT u.id, d.front_passenger_seats, d.rear_seats FROM users u
       JOIN driver_profiles d ON d.user_id = u.id
       JOIN driver_service_areas s ON s.driver_id = u.id AND s.area_id = ?
     WHERE u.role = 'driver' AND u.verification_status = 'approved' AND u.is_active = 1`,
    cp.area_id,
  ).filter((d) => vehicleFits(d, ride.required_front_seats, ride.required_rear_seats)).map((d) => d.id);
}

export function notifyDriversOfNewRide(rideId) {
  const ride = getRideOr404(rideId);
  const cp = one('SELECT name FROM checkpoints WHERE id = ?', ride.checkpoint_id);
  const dest = one('SELECT name FROM destinations WHERE id = ?', ride.destination_id);
  for (const id of eligibleDriverIds(ride)) {
    if (one('SELECT 1 FROM driver_ride_rejections WHERE ride_id = ? AND driver_id = ?', ride.id, id)) continue;
    notify(id, 'ride_available',
      { checkpoint: cp.name, destination: dest.name, date: ride.travel_date, time: ride.departure_time, fare: toEgp(ride.total_fare) },
      { rideId: ride.id });
  }
}

/** True while passengers can still book for this travel date (i.e. it is still an earlier day in Cairo). */
export function bookingWindowOpen(travelDate) {
  return daysBetween(cairoDate(), travelDate) >= config.bookingMinDaysAhead;
}

/** Ends a ride that will not happen: voids seats and refunds wallet holds. */
export function voidRide(rideId) {
  run("UPDATE ride_seats SET payment_status = 'void' WHERE ride_id = ? AND payment_status <> 'paid'", rideId);
  releaseHolds(rideId);
}

/**
 * D20: a passenger cancels a shared ride. The partner's request re-opens if they can still
 * be matched today, otherwise it is cancelled. The driver (if any) is released and notified.
 */
export function cancelByPassenger(user, rideId, reason = 'Passenger cancelled') {
  return tx(() => {
    const ride = getRideOr404(rideId);
    if (![ride.passenger_a_id, ride.passenger_b_id].includes(user.id)) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
    if (!['awaiting_driver', 'driver_assigned'].includes(ride.status)) {
      throw conflict('CANNOT_CANCEL', 'This ride can no longer be cancelled in the app. Please contact support.');
    }
    run(`UPDATE shared_rides SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, status_reason = ? WHERE id = ?`,
      ts(), user.id, reason, ride.id);
    voidRide(ride.id);
    logEvent(ride.id, user.id, 'cancelled_by_passenger', reason);

    const myReqId = ride.passenger_a_id === user.id ? ride.request_a_id : ride.request_b_id;
    const partnerReqId = myReqId === ride.request_a_id ? ride.request_b_id : ride.request_a_id;
    const partnerId = ride.passenger_a_id === user.id ? ride.passenger_b_id : ride.passenger_a_id;
    run(`UPDATE ride_requests SET status = 'cancelled', status_reason = 'cancelled_by_you', updated_at = ? WHERE id = ?`,
      ts(), myReqId);

    if (bookingWindowOpen(ride.travel_date)) {
      run(`UPDATE ride_requests SET status = 'open', shared_ride_id = NULL, status_reason = 'partner_cancelled', updated_at = ?
           WHERE id = ?`, ts(), partnerReqId);
      notify(partnerId, 'request_reopened', {}, { requestId: partnerReqId, rideId: ride.id });
    } else {
      run(`UPDATE ride_requests SET status = 'cancelled', status_reason = 'partner_cancelled', updated_at = ? WHERE id = ?`,
        ts(), partnerReqId);
      notify(partnerId, 'ride_cancelled', { date: ride.travel_date, time: ride.departure_time }, { rideId: ride.id });
    }
    if (ride.driver_id) {
      notify(ride.driver_id, 'ride_cancelled', { forDriver: true, date: ride.travel_date, time: ride.departure_time }, { rideId: ride.id });
    }
    return one('SELECT * FROM shared_rides WHERE id = ?', ride.id);
  });
}
