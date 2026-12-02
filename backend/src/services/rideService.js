import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { matchingDeadline } from '../domain/bookingRules.js';
import { splitFare, toEgp } from '../domain/fare.js';
import { cairoClock, planPickup } from '../domain/schedule.js';
import { assignSeats, vehicleFits } from '../domain/seating.js';
import { addMinutes, now } from '../lib/clock.js';
import { haversineKm, round2 } from '../lib/geo.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { notify } from './notificationService.js';
import { holdShares, releaseHolds } from './walletService.js';
import { writeRidePickups } from './pickupService.js';
import { driverLateCancelOpen, driverNoShow } from './reliabilityService.js';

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
 * The checkpoint, arrival time (the posted request's) and fare are the ones both passengers saw.
 * The pickup time is worked back from the arrival time (see domain/schedule.js).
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
  // Each passenger pays half the shared fare plus their own extras (second drop-off, home pickup).
  const extraOf = { [userA.id]: match.target_extra ?? 0, [userB.id]: match.requester_extra ?? 0 };
  const pj = match.plan_json ? JSON.parse(match.plan_json) : null;
  const idxOf = { [userA.id]: 0, [userB.id]: 1 };
  const homeFareOf = (pid) => pj?.homeFares?.[idxOf[pid]] ?? 0;
  const stops = pj?.stops ?? [{ passengers: [0, 1], kind: 'checkpoint', offsetMin: 0 }];
  const extrasTotal = extraOf[userA.id] + extraOf[userB.id];
  const shareOf = (pid) => fare.perPassenger + extraOf[pid];
  const destOf = { [userA.id]: reqA.destination_id, [userB.id]: reqB.destination_id };
  const orderOf = {
    [userA.id]: match.dropoff_first === 'requester' ? 2 : 1,
    [userB.id]: match.dropoff_first === 'target' ? 2 : 1,
  };
  const plan = planPickup({ travelDate: reqA.travel_date, arrivalTime: reqA.arrival_time, driveMinutes: durationMin, stops: stops.length });
  const driverAtCheckpoint = addMinutes(plan.pickupAt, -config.checkpointArrivalLeadMinutes);
  const womenOnly = reqA.women_only || reqB.women_only ? 1 : 0;

  const info = run(
    `INSERT INTO shared_rides (match_request_id, request_a_id, request_b_id, passenger_a_id, passenger_b_id,
        destination_id, checkpoint_id, travel_date, arrival_time, arrival_at, departure_at, checkpoint_arrival_at,
        distance_km, est_duration_min, total_fare, passenger_share, platform_fee, driver_net, extras_fare,
        required_front_seats, required_rear_seats, women_only, after_first_drop_min, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    match.id, reqA.id, reqB.id, userA.id, userB.id, reqA.destination_id, cp.id, reqA.travel_date,
    reqA.arrival_time, plan.arrivalAt.toISOString(), plan.pickupAt.toISOString(), driverAtCheckpoint.toISOString(), roadKm, durationMin,
    fare.total, fare.perPassenger, fare.platformFee, fare.driverNet, extrasTotal,
    seating.requiredFront, seating.requiredRear, womenOnly, pj?.afterFirstDropMin ?? 0, ts(),
  );
  const rideId = Number(info.lastInsertRowid);
  const methods = holdShares(rideId, { [userA.id]: shareOf(userA.id), [userB.id]: shareOf(userB.id) });
  for (const s of seating.seats) {
    const pid = s.passengerId;
    run(`INSERT INTO ride_seats (ride_id, passenger_id, seat, fare_share, extra_fare, home_fare, dropoff_fare, destination_id, dropoff_order, payment_method)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rideId, pid, s.seat, shareOf(pid), extraOf[pid], homeFareOf(pid), extraOf[pid] - homeFareOf(pid), destOf[pid], orderOf[pid], methods[pid]);
  }
  // Pickups: the meeting point, or home (the exact position from the request; only the driver sees it).
  const reqOf = [reqA, reqB];
  const seatsByIndex = [userA.id, userB.id].map((pid, i) => {
    const stop = stops.find((st) => st.passengers.includes(i));
    const r = reqOf[i];
    const pickup = stop.kind === 'home'
      ? { mode: 'home', point: { lat: r.home_lat, lng: r.home_lng }, address: r.home_address }
      : { mode: 'checkpoint', point: null, checkpointId: cp.id };
    return { passenger_id: pid, pickup };
  });
  const times = writeRidePickups({ id: rideId, travel_date: reqA.travel_date, arrival_time: reqA.arrival_time }, stops, seatsByIndex, durationMin);
  logEvent(rideId, null, 'passengers_matched', `Checkpoint: ${cp.name}`);
  const pickupTimeOf = (pid) => cairoClock(one('SELECT pickup_at FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', rideId, pid).pickup_at);
  return { rideId, seating, checkpoint: cp, destination: dest, fare, shareOf, pickupTime: cairoClock(times.pickupAt), pickupTimeOf };
}

/** Drivers see a matched ride only from this instant (2 hours before pickup), except in demo mode. */
export const driverVisibleFrom = (ride) => addMinutes(new Date(ride.departure_at), -config.driverVisibleMinutes);
export const visibleToDrivers = (ride) => config.relaxTripTimeGates || now() >= driverVisibleFrom(ride);

/** Approved drivers who serve the checkpoint's area and whose vehicle fits the seating. */
export function eligibleDriverIds(ride) {
  const cp = one('SELECT area_id FROM checkpoints WHERE id = ?', ride.checkpoint_id);
  return all(
    `SELECT u.id, d.front_passenger_seats, d.rear_seats FROM users u
       JOIN driver_profiles d ON d.user_id = u.id
       JOIN driver_service_areas s ON s.driver_id = u.id AND s.area_id = ?
     WHERE u.role = 'driver' AND u.verification_status = 'approved' AND u.is_active = 1
       AND d.license_expiry >= ?`, // the licence must still be valid on the day of the ride
    cp.area_id, ride.travel_date,
  ).filter((d) => vehicleFits(d, ride.required_front_seats, ride.required_rear_seats)).map((d) => d.id);
}

/** Tells eligible drivers about a ride (when it opens to them, and again if a bonus is added). */
function notifyEligibleDrivers(ride, type) {
  const cp = one('SELECT name FROM checkpoints WHERE id = ?', ride.checkpoint_id);
  const dest = one('SELECT name FROM destinations WHERE id = ?', ride.destination_id);
  for (const id of eligibleDriverIds(ride)) {
    if (one('SELECT 1 FROM driver_ride_rejections WHERE ride_id = ? AND driver_id = ?', ride.id, id)) continue;
    notify(id, type,
      { checkpoint: cp.name, destination: dest.name, date: ride.travel_date, time: cairoClock(ride.departure_at),
        fare: toEgp(ride.total_fare + (ride.extras_fare ?? 0)), bonus: toEgp(ride.driver_bonus ?? 0) },
      { rideId: ride.id });
  }
}

/** Opens a matched ride to drivers (once) and notifies them. Called by the minute job 2 h before pickup. */
export function openRideToDrivers(rideId) {
  const ch = run("UPDATE shared_rides SET drivers_notified_at = ? WHERE id = ? AND drivers_notified_at IS NULL AND status = 'awaiting_driver'", ts(), rideId);
  if (ch.changes === 1) notifyEligibleDrivers(getRideOr404(rideId), 'ride_available');
}

/** No driver yet 45 min before pickup: Splitt adds a bonus (paid on completion) and tells drivers again. */
export function offerDriverBonus(rideId) {
  const ch = run(`UPDATE shared_rides SET driver_bonus = ?, bonus_offered_at = ?
                  WHERE id = ? AND bonus_offered_at IS NULL AND status = 'awaiting_driver' AND driver_id IS NULL`,
    config.driverBonusPiasters, ts(), rideId);
  if (ch.changes !== 1) return;
  run('UPDATE shared_rides SET drivers_notified_at = COALESCE(drivers_notified_at, ?) WHERE id = ?', ts(), rideId);
  notifyEligibleDrivers(getRideOr404(rideId), 'ride_bonus');
}

/** True while a passenger whose partner cancelled can still be matched again (12 hours before arrival). */
export function requestStillMatchable(ride) {
  return matchingDeadline(ride.travel_date, ride.arrival_time) > now();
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
    // The driver is 15+ minutes late to the first pickup: cancelling is free and counts as a driver no-show.
    if (driverLateCancelOpen(ride)) {
      driverNoShow(ride, { cancelledBy: user.id });
      return one('SELECT * FROM shared_rides WHERE id = ?', ride.id);
    }
    run(`UPDATE shared_rides SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, status_reason = 'passenger_cancelled' WHERE id = ?`,
      ts(), user.id, ride.id);
    voidRide(ride.id);
    logEvent(ride.id, user.id, 'cancelled_by_passenger', reason);

    const myReqId = ride.passenger_a_id === user.id ? ride.request_a_id : ride.request_b_id;
    const partnerReqId = myReqId === ride.request_a_id ? ride.request_b_id : ride.request_a_id;
    const partnerId = ride.passenger_a_id === user.id ? ride.passenger_b_id : ride.passenger_a_id;
    run(`UPDATE ride_requests SET status = 'cancelled', status_reason = 'cancelled_by_you', updated_at = ? WHERE id = ?`,
      ts(), myReqId);

    if (requestStillMatchable(ride)) {
      run(`UPDATE ride_requests SET status = 'open', shared_ride_id = NULL, status_reason = 'partner_cancelled', updated_at = ?
           WHERE id = ?`, ts(), partnerReqId);
      notify(partnerId, 'request_reopened', {}, { requestId: partnerReqId, rideId: ride.id });
    } else {
      run(`UPDATE ride_requests SET status = 'cancelled', status_reason = 'partner_cancelled', updated_at = ? WHERE id = ?`,
        ts(), partnerReqId);
      notify(partnerId, 'ride_cancelled', { date: ride.travel_date, time: ride.arrival_time }, { rideId: ride.id });
    }
    if (ride.driver_id) {
      notify(ride.driver_id, 'ride_cancelled', { forDriver: true, date: ride.travel_date, time: cairoClock(ride.departure_at) }, { rideId: ride.id });
    }
    return one('SELECT * FROM shared_rides WHERE id = ?', ride.id);
  });
}
