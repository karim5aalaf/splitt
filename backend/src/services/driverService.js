import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { PLATFORM_FEE_PIASTERS, toEgp } from '../domain/fare.js';
import { cairoClock } from '../domain/schedule.js';
import { vehicleFits } from '../domain/seating.js';
import { addMinutes, now } from '../lib/clock.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify } from './notificationService.js';
import { eligibleDriverIds, getRideOr404, logEvent, visibleToDrivers } from './rideService.js';
import { runExpiry } from './expiryService.js';
import { rideView } from './views.js';
import { balanceOf, settleRide } from './walletService.js';
import * as noShow from './noShowService.js';
import { addStrike, payDriverLateness } from './reliabilityService.js';

const ts = () => now().toISOString();
const ACTIVE = ['driver_assigned', 'driver_arrived', 'in_progress'];

export function assertApprovedDriver(user) {
  if (user.role !== 'driver') throw forbidden('DRIVERS_ONLY', 'Only drivers can do this.');
  if (user.verification_status !== 'approved') {
    throw forbidden('NOT_VERIFIED', 'Your driver account is still under review. You will see rides once it is approved.');
  }
}

/** Time a driver is busy with a ride: from checkpoint arrival to estimated drop-off + 30 min buffer. */
function busyWindow(ride) {
  const start = new Date(ride.checkpoint_arrival_at).getTime();
  const end = addMinutes(new Date(ride.departure_at), ride.est_duration_min + 30).getTime();
  return [start, end];
}

function conflictingRide(driverId, ride) {
  const [s, e] = busyWindow(ride);
  return all(`SELECT * FROM shared_rides WHERE driver_id = ? AND id <> ? AND status IN (${ACTIVE.map(() => '?').join(',')})`,
    driverId, ride.id, ...ACTIVE).find((r) => {
    const [rs, re] = busyWindow(r);
    return rs < e && s < re;
  });
}

const acceptDeadline = (ride) => addMinutes(new Date(ride.departure_at), -config.driverAcceptCutoffMinutes);

/**
 * Stage 7: confirmed passenger pairs this driver can take. A ride appears only from 2 hours before
 * pickup (late dispatch: no backup drivers or day-ahead confirmations needed) until 30 minutes before.
 */
export function listAvailable(user) {
  assertApprovedDriver(user);
  runExpiry();
  const vehicle = one('SELECT * FROM driver_profiles WHERE user_id = ?', user.id);
  return all(
    `SELECT r.* FROM shared_rides r
       JOIN checkpoints c ON c.id = r.checkpoint_id
       JOIN driver_service_areas s ON s.area_id = c.area_id AND s.driver_id = ?
     WHERE r.status = 'awaiting_driver' AND r.driver_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM driver_ride_rejections x WHERE x.ride_id = r.id AND x.driver_id = ?)
     ORDER BY r.departure_at, r.id`,
    user.id, user.id,
  )
    .filter((r) => visibleToDrivers(r) && acceptDeadline(r) > now())
    .filter((r) => vehicleFits(vehicle, r.required_front_seats, r.required_rear_seats))
    .filter((r) => vehicle.license_expiry >= r.travel_date) // no rides after the licence expires
    .map((r) => ({ ...rideView(r, user), acceptBy: acceptDeadline(r).toISOString(), timeConflict: !!conflictingRide(user.id, r) }));
}

function getDriverVisibleRide(user, id) {
  const ride = getRideOr404(id);
  if (ride.driver_id === user.id) return ride;
  if (ride.status === 'awaiting_driver' && visibleToDrivers(ride) && eligibleDriverIds(ride).includes(user.id)) return ride;
  throw forbidden('NOT_AVAILABLE', 'This ride is not available to you.');
}

export function getRide(user, id) {
  assertApprovedDriver(user);
  const ride = getDriverVisibleRide(user, id);
  return { ...rideView(ride, user), acceptBy: acceptDeadline(ride).toISOString() };
}

/** Stage 8: driver accepts. Conditional update makes the first driver win; others get a conflict. */
export function acceptRide(user, id) {
  assertApprovedDriver(user);
  tx(() => {
    const ride = getRideOr404(id);
    if (ride.status !== 'awaiting_driver' || ride.driver_id) throw conflict('RIDE_TAKEN', 'This ride is no longer available.');
    const licence = one('SELECT license_expiry FROM driver_profiles WHERE user_id = ?', user.id);
    if (licence.license_expiry < ride.travel_date) {
      throw forbidden('LICENSE_EXPIRED', 'Your driving licence expires before this ride. Renew it in Profile to accept rides again.');
    }
    if (!eligibleDriverIds(ride).includes(user.id)) {
      throw forbidden('NOT_ELIGIBLE', 'This ride is outside your service areas or your vehicle does not fit the seating arrangement.');
    }
    if (one('SELECT 1 FROM driver_ride_rejections WHERE ride_id = ? AND driver_id = ?', ride.id, user.id)) {
      throw conflict('ALREADY_DECLINED', 'You declined or withdrew from this ride, so it is now offered to other drivers.');
    }
    if (!visibleToDrivers(ride)) throw conflict('NOT_OPEN_YET', 'Rides open to drivers 2 hours before pickup.');
    if (acceptDeadline(ride) <= now()) throw conflict('TOO_LATE', 'It is too late to accept this ride.');
    const clash = conflictingRide(user.id, ride);
    if (clash) throw conflict('DRIVER_BUSY', `This ride overlaps with your ride picking up at ${cairoClock(clash.departure_at)} on ${clash.travel_date}.`);

    const ch = run(
      `UPDATE shared_rides SET status = 'driver_assigned', driver_id = ?, driver_assigned_at = ?
       WHERE id = ? AND status = 'awaiting_driver' AND driver_id IS NULL`, user.id, ts(), ride.id);
    if (ch.changes !== 1) throw conflict('RIDE_TAKEN', 'This ride is no longer available.');
    logEvent(ride.id, user.id, 'driver_accepted');

    const d = one('SELECT u.full_name, p.* FROM users u JOIN driver_profiles p ON p.user_id = u.id WHERE u.id = ?', user.id);
    // Each passenger is told their own stop and time (they may be at another meeting point, or at home).
    const seats = all(`SELECT s.passenger_id, s.pickup_mode, s.pickup_at, s.pickup_order, c.name AS stop FROM ride_seats s
                       LEFT JOIN checkpoints c ON c.id = COALESCE(s.pickup_checkpoint_id, ?) WHERE s.ride_id = ? ORDER BY s.pickup_order`, ride.checkpoint_id, ride.id);
    for (const seat of seats) {
      notify(seat.passenger_id, 'ride_confirmed', {
        driver: d.full_name, car: `${d.vehicle_color} ${d.vehicle_make} ${d.vehicle_model}`, plate: d.plate_number,
        checkpoint: seat.stop, home: seat.pickup_mode === 'home', date: ride.travel_date, time: cairoClock(seat.pickup_at ?? ride.departure_at),
      }, { rideId: ride.id });
    }
    const first = seats[0];
    notify(user.id, 'ride_assigned', { checkpoint: first?.stop, home: first?.pickup_mode === 'home', arriveBy: cairoClock(ride.checkpoint_arrival_at), date: ride.travel_date }, { rideId: ride.id });
  });
  return getRide(user, id);
}

const reasonSchema = z.object({ reason: z.string().trim().max(200).optional() });

/** Driver declines: hidden from this driver, still open to others; passengers are told we keep searching. */
export function rejectRide(user, id, raw = {}) {
  assertApprovedDriver(user);
  const { reason } = reasonSchema.parse(raw ?? {});
  tx(() => {
    const ride = getRideOr404(id);
    if (ride.status !== 'awaiting_driver') throw conflict('RIDE_TAKEN', 'This ride is no longer awaiting a driver.');
    if (!eligibleDriverIds(ride).includes(user.id)) throw forbidden('NOT_AVAILABLE', 'This ride is not available to you.');
    const ins = run('INSERT OR IGNORE INTO driver_ride_rejections (ride_id, driver_id, reason, created_at) VALUES (?, ?, ?, ?)',
      ride.id, user.id, reason ?? null, ts());
    if (ins.changes === 0) return;
    logEvent(ride.id, user.id, 'driver_declined', reason ?? null);
    for (const pid of [ride.passenger_a_id, ride.passenger_b_id]) notify(pid, 'driver_rejected', { withdrew: false }, { rideId: ride.id });
  });
  return { ok: true };
}

/** D21: driver withdraws after accepting (before arriving). The ride goes back to other drivers. */
export function withdrawRide(user, id, raw = {}) {
  assertApprovedDriver(user);
  const { reason } = reasonSchema.parse(raw ?? {});
  tx(() => {
    const ride = getRideOr404(id);
    if (ride.driver_id !== user.id) throw forbidden('NOT_YOUR_RIDE', 'This ride is not assigned to you.');
    if (ride.status !== 'driver_assigned') throw conflict('CANNOT_WITHDRAW', 'You can only withdraw before arriving at the meeting point.');
    run("UPDATE shared_rides SET status = 'awaiting_driver', driver_id = NULL, driver_assigned_at = NULL WHERE id = ?", ride.id);
    run('INSERT OR IGNORE INTO driver_ride_rejections (ride_id, driver_id, reason, created_at) VALUES (?, ?, ?, ?)',
      ride.id, user.id, reason ?? 'withdrew', ts());
    logEvent(ride.id, user.id, 'driver_withdrew', reason ?? null);
    // Withdrawing within 2 hours of pickup counts as a strike.
    if (now() >= addMinutes(new Date(ride.departure_at), -config.strikes.lateWithdrawMinutes)) addStrike(user.id, ride.id, 'late_withdraw');
    for (const pid of [ride.passenger_a_id, ride.passenger_b_id]) notify(pid, 'driver_rejected', { withdrew: true }, { rideId: ride.id });
  });
  runExpiry(); // if it is already past the acceptance deadline the ride expires immediately
  return getRideOr404(id).driver_id === user.id ? getRide(user, id) : { ok: true };
}

/** The first pickup stop's number (1 for every ride). */
const firstStopOrder = (rideId) => one('SELECT MIN(pickup_order) AS o FROM ride_seats WHERE ride_id = ?', rideId).o ?? 1;

function getOwnActiveRide(user, id) {
  const ride = getRideOr404(id);
  if (ride.driver_id !== user.id) throw forbidden('NOT_YOUR_RIDE', 'This ride is not assigned to you.');
  return ride;
}

const positionSchema = z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) });

/**
 * The driver's phone sends its position while the trip screen is open, so waiting passengers see
 * the car coming. Only from an hour before pickup until the last passenger is in the car; at other
 * times nothing is stored ({ shared: false }).
 */
export function shareLocation(user, rideId, raw) {
  assertApprovedDriver(user);
  const { lat, lng } = positionSchema.parse(raw);
  const ride = getOwnActiveRide(user, rideId);
  // Demo server: trips are tried at any time, so the position is shared at any time too.
  const from = config.relaxTripTimeGates ? new Date(0) : addMinutes(new Date(ride.departure_at), -config.liveLocation.leadMinutes);
  const waiting = one("SELECT 1 FROM ride_seats WHERE ride_id = ? AND board_status = 'pending'", ride.id);
  if (!ACTIVE.includes(ride.status) || now() < from || !waiting) {
    if (ride.driver_lat != null) run('UPDATE shared_rides SET driver_lat = NULL, driver_lng = NULL, driver_located_at = NULL WHERE id = ?', ride.id);
    return { shared: false };
  }
  run('UPDATE shared_rides SET driver_lat = ?, driver_lng = ?, driver_located_at = ? WHERE id = ?', lat, lng, ts(), ride.id);
  return { shared: true };
}

/** At the checkpoint: confirm a passenger as boarded or no-show (rules in noShowService). */
export function markPassenger(user, rideId, passengerId, outcome) {
  assertApprovedDriver(user);
  noShow.markPassenger(user, rideId, passengerId, outcome);
  return getRide(user, rideId);
}

/** Cancel because passengers didn't come (both absent, or the present one declined / didn't answer in time). */
export function cancelForNoShow(user, rideId) {
  assertApprovedDriver(user);
  noShow.driverCancelNoShow(user, rideId);
  return getRide(user, rideId);
}

const TRANSITIONS = {
  start: { from: ['driver_arrived'], to: 'in_progress', column: 'started_at' },
  complete: { from: ['in_progress'], to: 'completed', column: 'completed_at' },
};

/** Pickup stops in order: [{ order, seats: [...] }]. Passengers at the same place share one stop. */
function pickupStops(seats) {
  const byOrder = new Map();
  for (const s of seats) {
    const k = s.pickup_order ?? 1;
    if (!byOrder.has(k)) byOrder.set(k, []);
    byOrder.get(k).push(s);
  }
  return [...byOrder.entries()].sort((a, b) => a[0] - b[0]).map(([order, list]) => ({ order, seats: list }));
}

/** A no-show at one stop: the other passenger first decides (full fare alone, or cancel). */
function assertNoSoloPending(ride, seats) {
  if (seats.some((s) => s.board_status === 'no_show') && seats.some((s) => s.board_status !== 'no_show') && ride.solo_status !== 'accepted') {
    throw conflict('SOLO_DECISION_PENDING', 'The other passenger must first agree in the app to pay the full fare, or the trip is cancelled.');
  }
}

/**
 * Stop by stop: the driver arrives at pickup stop `order`. The first arrival marks the driver as
 * arrived; arriving at a later pickup means the car has left the earlier ones (trip in progress).
 */
export function arriveAtStop(user, id, order) {
  assertApprovedDriver(user);
  tx(() => {
    const ride = getOwnActiveRide(user, id);
    const seats = all('SELECT * FROM ride_seats WHERE ride_id = ?', ride.id);
    const stops = pickupStops(seats);
    const stop = stops.find((s) => s.order === order);
    if (!stop) throw notFound('Stop');
    if (stop.seats.every((s) => s.pickup_arrived_at)) throw conflict('ALREADY_ARRIVED', 'You have already marked arrival at this stop.');
    if (order === stops[0].order) {
      if (ride.status !== 'driver_assigned') throw conflict('INVALID_STATE', 'You have already started this trip.');
      if (!config.relaxTripTimeGates) {
        const opensAt = addMinutes(new Date(ride.departure_at), -config.tripActionWindowMinutes);
        if (now() < opensAt) throw conflict('TOO_EARLY', 'You can mark arrival on the day of the trip, close to pickup time.');
      }
      run("UPDATE shared_rides SET status = 'driver_arrived', arrived_at = ? WHERE id = ?", ts(), ride.id);
    } else {
      if (!['driver_arrived', 'in_progress'].includes(ride.status)) throw conflict('INVALID_STATE', 'Start at the first pickup.');
      const earlier = stops.filter((s) => s.order < order).flatMap((s) => s.seats);
      if (earlier.some((s) => s.board_status === 'pending')) throw conflict('PASSENGERS_UNCONFIRMED', 'Confirm each passenger at the earlier stop first.');
      assertNoSoloPending(ride, seats);
      if (ride.status === 'driver_arrived') run("UPDATE shared_rides SET status = 'in_progress', started_at = ? WHERE id = ?", ts(), ride.id);
    }
    payDriverLateness(ride, stop.seats); // after 10 free minutes, EGP 2.50 per minute to each waiting passenger
    for (const s of stop.seats) {
      run('UPDATE ride_seats SET pickup_arrived_at = ? WHERE ride_id = ? AND passenger_id = ?', ts(), ride.id, s.passenger_id);
      if (s.board_status !== 'pending') continue;
      const place = s.pickup_mode === 'home' ? 'home' : one('SELECT name FROM checkpoints WHERE id = ?', s.pickup_checkpoint_id ?? ride.checkpoint_id).name;
      notify(s.passenger_id, 'ride_status_changed', { status: 'driver_arrived', checkpoint: place, home: s.pickup_mode === 'home' }, { rideId: ride.id, status: 'driver_arrived' });
    }
    logEvent(ride.id, user.id, 'driver_arrived_stop', String(order));
  });
  return getRide(user, id);
}

/** Drop-off stop `order` reached: the passengers going there are marked as dropped off. */
export function dropOff(user, id, order) {
  assertApprovedDriver(user);
  tx(() => {
    const ride = getOwnActiveRide(user, id);
    if (ride.status !== 'in_progress') throw conflict('INVALID_STATE', 'Start the trip first.');
    const seats = all('SELECT * FROM ride_seats WHERE ride_id = ?', ride.id);
    if (seats.some((s) => s.board_status === 'pending')) throw conflict('PASSENGERS_UNCONFIRMED', 'Pick up every passenger first.');
    const here = seats.filter((s) => (s.dropoff_order ?? 1) === order && s.board_status === 'boarded' && !s.dropped_at);
    if (here.length === 0) throw conflict('NOTHING_TO_DROP', 'No passenger to drop off at this stop.');
    for (const s of here) run('UPDATE ride_seats SET dropped_at = ? WHERE ride_id = ? AND passenger_id = ?', ts(), ride.id, s.passenger_id);
    logEvent(ride.id, user.id, 'dropped_off', String(order));
  });
  return getRide(user, id);
}

/** Stages 10 + 11: ride execution and financial settlement. */
export function tripAction(user, id, action) {
  assertApprovedDriver(user);
  if (action === 'arrive') return arriveAtStop(user, id, firstStopOrder(id));
  const t = TRANSITIONS[action];
  if (!t) throw badRequest('INVALID_ACTION', 'Unknown trip action.');
  tx(() => {
    const ride = getOwnActiveRide(user, id);
    if (!t.from.includes(ride.status)) throw conflict('INVALID_STATE', `Cannot ${action} a ride that is ${ride.status.replaceAll('_', ' ')}.`);
    const seats = all('SELECT * FROM ride_seats WHERE ride_id = ?', ride.id);
    if (action === 'start') {
      // Leaving the pickup(s) reached so far: everyone there is confirmed; later pickups may follow.
      if (seats.some((s) => s.pickup_arrived_at && s.board_status === 'pending')) {
        throw conflict('PASSENGERS_UNCONFIRMED', 'Confirm each passenger as boarded or no-show first.');
      }
      if (!seats.some((s) => s.board_status !== 'no_show')) throw conflict('NO_PASSENGERS', 'No passenger boarded. Cancel the ride as a no-show instead.');
      assertNoSoloPending(ride, seats);
    }
    if (action === 'complete') {
      if (seats.some((s) => s.board_status === 'pending')) throw conflict('PASSENGERS_UNCONFIRMED', 'Pick up every passenger first.');
      if (!seats.some((s) => s.board_status === 'boarded')) throw conflict('NO_PASSENGERS', 'No passenger boarded. Cancel the ride as a no-show instead.');
      assertNoSoloPending(ride, seats);
      run("UPDATE ride_seats SET dropped_at = COALESCE(dropped_at, ?) WHERE ride_id = ? AND board_status = 'boarded'", ts(), ride.id);
    }
    run(`UPDATE shared_rides SET status = ?, ${t.column} = ? WHERE id = ?`, t.to, ts(), ride.id);
    logEvent(ride.id, user.id, `trip_${action}`);
    const cp = one('SELECT name FROM checkpoints WHERE id = ?', ride.checkpoint_id).name;

    if (action === 'complete') {
      // Each passenger pays exactly 50% (cash or wallet); the platform takes its fixed EGP 5 from the driver.
      // Only boarded seats are paid now; a no-show seat keeps 'void' (warning) or 'paid' (no-show fee charged).
      run("UPDATE ride_seats SET payment_status = 'paid' WHERE ride_id = ? AND board_status = 'boarded'", ride.id);
      run('UPDATE shared_rides SET driver_lat = NULL, driver_lng = NULL, driver_located_at = NULL WHERE id = ?', ride.id);
      const { feeFromWallet } = settleRide({ ...ride, driver_id: user.id }, seats);
      run('INSERT INTO platform_fees (ride_id, driver_id, amount, status, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?)',
        ride.id, user.id, PLATFORM_FEE_PIASTERS, feeFromWallet ? 'settled' : 'due', ts(), feeFromWallet ? ts() : null);
      // Late-dispatch bonus (no driver took it 45 min before pickup): paid by Splitt into the driver's wallet.
      if (ride.driver_bonus > 0) {
        run("INSERT INTO wallet_transactions (user_id, ride_id, kind, amount, reference, created_at) VALUES (?, ?, 'adjustment', ?, 'driver bonus', ?)",
          user.id, ride.id, ride.driver_bonus, ts());
      }
      run(`UPDATE ride_requests SET status = 'completed', updated_at = ? WHERE id IN (?, ?)`, ts(), ride.request_a_id, ride.request_b_id);
      notify(user.id, 'ride_status_changed',
        { status: 'driver_completed', fare: toEgp(ride.total_fare + (ride.extras_fare ?? 0)), fee: toEgp(ride.platform_fee), net: toEgp(ride.driver_net + (ride.extras_fare ?? 0)) },
        { rideId: ride.id, status: t.to });
    }
    for (const s of seats) {
      if (s.board_status === 'no_show') continue;
      notify(s.passenger_id, 'ride_status_changed', { status: t.to, checkpoint: cp, share: toEgp(s.fare_share) }, { rideId: ride.id, status: t.to });
    }
  });
  return getRide(user, id);
}

export function myRides(user) {
  assertApprovedDriver(user);
  return all('SELECT * FROM shared_rides WHERE driver_id = ? ORDER BY departure_at DESC, id DESC', user.id).map((r) => rideView(r, user));
}

export function earnings(user) {
  if (user.role !== 'driver') throw forbidden('DRIVERS_ONLY', 'Only drivers can do this.');
  const t = one(
    `SELECT COUNT(*) AS rides, COALESCE(SUM(r.total_fare + r.extras_fare),0) AS gross, COALESCE(SUM(f.amount),0) AS fees,
            COALESCE(SUM(CASE WHEN f.status = 'due' THEN f.amount ELSE 0 END),0) AS fees_due
     FROM shared_rides r JOIN platform_fees f ON f.ride_id = r.id WHERE r.driver_id = ? AND r.status = 'completed'`,
    user.id);
  const recent = all(
    `SELECT r.id, r.travel_date, r.arrival_time, r.departure_at, r.driver_bonus, r.total_fare + r.extras_fare AS total_fare, r.driver_net + r.extras_fare AS driver_net, f.amount AS fee, f.status AS fee_status
     FROM shared_rides r JOIN platform_fees f ON f.ride_id = r.id WHERE r.driver_id = ? ORDER BY r.completed_at DESC LIMIT 50`,
    user.id);
  return {
    currency: 'EGP',
    completedRides: t.rides,
    grossFares: toEgp(t.gross),
    platformFees: toEgp(t.fees),
    netEarnings: toEgp(t.gross - t.fees),
    feesDue: toEgp(t.fees_due),
    feePerRide: toEgp(PLATFORM_FEE_PIASTERS),
    walletBalance: toEgp(balanceOf(user.id)),
    rides: recent.map((r) => ({
      rideId: r.id, travelDate: r.travel_date, arrivalTime: r.arrival_time, pickupTime: cairoClock(r.departure_at),
      total: toEgp(r.total_fare), fee: toEgp(r.fee), net: toEgp(r.driver_net), bonus: toEgp(r.driver_bonus ?? 0), feeStatus: r.fee_status,
    })),
  };
}
