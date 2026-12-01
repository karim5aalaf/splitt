import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { planPickups, spotAllowed } from '../domain/pickups.js';
import { cairoClock, planPickup } from '../domain/schedule.js';
import { toEgp } from '../domain/fare.js';
import { addMinutes, now } from '../lib/clock.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { haversineKm } from '../lib/geo.js';
import { getTariff, offlineLeg } from './geoService.js';
import { mapsEnabled, routeMatrix } from './googleMaps.js';
import { notify } from './notificationService.js';
import { rehold } from './walletService.js';

const ts = () => now().toISOString();

/** Road distance + drive time estimated from the straight line. */
export const offlineDist = (a, b) => offlineLeg(a, b);

/** Distances between a few points: real routes when a map service is on, estimates otherwise. */
export async function distFor(points) {
  if (!mapsEnabled()) return offlineDist;
  try {
    const m = await routeMatrix(points, points);
    const key = (p) => `${Number(p.lat).toFixed(5)},${Number(p.lng).toFixed(5)}`;
    const idx = new Map(points.map((p, i) => [key(p), i]));
    return (a, b) => {
      const i = idx.get(key(a));
      const j = idx.get(key(b));
      const x = i != null && j != null ? m[i]?.[j] : null;
      return x ? { km: x.meters / 1000, min: Math.max(1, Math.round(x.seconds / 60)) } : offlineDist(a, b);
    };
  } catch (e) {
    console.warn('Pickup routes failed, using estimates:', e.message);
    return offlineDist;
  }
}

/** Pickup choice of a ride request: the meeting point, or home (exact position). */
export const pickupOfRequest = (r) => ({
  mode: r.pickup_mode === 'home' ? 'home' : 'checkpoint',
  point: r.pickup_mode === 'home' && r.home_lat != null ? { lat: r.home_lat, lng: r.home_lng } : null,
});

/**
 * Adds the pickups (the three cases) to a pair plan that already has its checkpoint and drop-offs.
 * plan.extras becomes drop-off extra + home charge per passenger; the drive time covers every stop.
 * @param pickups [{mode, point}] for [posted request's passenger, joining passenger]
 */
export function withPickups(plan, pickups, dests, dist = offlineDist) {
  if (!plan.checkpoint) return plan;
  const D = plan.dropoffs ? dests[plan.dropoffs.first] : dests[0];
  const pk = planPickups({ passengers: pickups, checkpoint: plan.checkpoint, dest: D, tariff: getTariff(), stopMinutes: config.pickupStopMinutes }, dist);
  const homeUsed = pk.stops.length > 1;
  const afterFirstDrop = plan.dropoffs ? plan.dropoffs.secondLegMin + config.dropoffStopMinutes : 0;
  const dropoffExtras = plan.extras ?? [0, 0];
  return {
    ...plan,
    dropoffExtras,
    homeFares: pk.homeFares,
    extras: [dropoffExtras[0] + pk.homeFares[0], dropoffExtras[1] + pk.homeFares[1]],
    pickups: pk,
    homeTooFar: pk.homeKm.some((k) => k > config.homePickupMaxDetourKm),
    estDurationMin: homeUsed ? Math.max(5, pk.routeMin) + afterFirstDrop : plan.estDurationMin,
  };
}

/** Points the pickup planner needs (for one real-route matrix call). */
export function pickupPoints(plan, pickups, dests) {
  const D = plan.dropoffs ? dests[plan.dropoffs.first] : dests[0];
  return [plan.checkpoint, D, ...pickups.map((p) => p.point).filter(Boolean)];
}

/** What is stored with a join request, so the ride gets exactly what both passengers saw. */
export function planJson(plan) {
  return JSON.stringify({
    modes: plan.pickups ? plan.pickups.stops.flatMap((s) => s.passengers.map((p) => [p, s.kind])).sort((a, b) => a[0] - b[0]).map((x) => x[1]) : ['checkpoint', 'checkpoint'],
    homeFares: plan.homeFares ?? [0, 0],
    dropoffExtras: plan.dropoffExtras ?? plan.extras ?? [0, 0],
    afterFirstDropMin: plan.dropoffs ? plan.dropoffs.secondLegMin + config.dropoffStopMinutes : 0,
    stops: (plan.pickups?.stops ?? [{ passengers: [0, 1], kind: 'checkpoint', offsetMin: 0 }]).map((s) => ({ passengers: s.passengers, kind: s.kind, offsetMin: s.offsetMin })),
  });
}

/** Each passenger's pickup time (HH:MM) for a pair plan: [posted request's passenger, joining passenger]. */
export function pairPickupTimes(plan, travelDate, arrivalTime) {
  const stops = plan.pickups?.stops ?? [{ passengers: [0, 1], offsetMin: 0 }];
  const p = planPickup({ travelDate, arrivalTime, driveMinutes: plan.estDurationMin, stops: stops.length });
  const factor = p.rush ? config.rushHourFactor : 1;
  const out = [null, null];
  for (const s of stops) for (const i of s.passengers) out[i] = cairoClock(addMinutes(p.pickupAt, Math.ceil(s.offsetMin * factor)));
  return out;
}

/**
 * Writes the pickup plan onto a ride: each seat's stop, order and pickup time, and the ride's
 * first pickup (departure_at), the driver's arrival time at the first stop and the drive time.
 * @param seatsByIndex [{passenger_id, pickup:{mode, point, checkpointId, address}}] index = plan passenger index
 */
export function writeRidePickups(ride, stops, seatsByIndex, durationMin) {
  const p = planPickup({ travelDate: ride.travel_date, arrivalTime: ride.arrival_time, driveMinutes: durationMin, stops: stops.length });
  const factor = p.rush ? config.rushHourFactor : 1;
  stops.forEach((s, order) => {
    for (const i of s.passengers) {
      const seat = seatsByIndex[i];
      const pk = seat.pickup;
      run(`UPDATE ride_seats SET pickup_mode = ?, pickup_checkpoint_id = ?, pickup_lat = ?, pickup_lng = ?, pickup_address = ?,
             pickup_order = ?, pickup_at = ? WHERE ride_id = ? AND passenger_id = ?`,
        pk.mode, pk.checkpointId ?? null, pk.point?.lat ?? null, pk.point?.lng ?? null, pk.address ?? null,
        order + 1, addMinutes(p.pickupAt, Math.ceil(s.offsetMin * factor)).toISOString(), ride.id, seat.passenger_id);
    }
  });
  run('UPDATE shared_rides SET departure_at = ?, checkpoint_arrival_at = ?, est_duration_min = ? WHERE id = ?',
    p.pickupAt.toISOString(), addMinutes(p.pickupAt, -config.checkpointArrivalLeadMinutes).toISOString(), durationMin, ride.id);
  return p;
}

// ---------------------------------------------------------------------------------------------
// Switching between home and meeting point (until 1 hour before pickup). The driver approves
// nothing: the stops, order, charges and times are recalculated, and the driver and partner told.
// ---------------------------------------------------------------------------------------------

const switchSchema = z.object({
  mode: z.enum(['checkpoint', 'home', 'spot']),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  address: z.string().trim().max(200).optional(),
  checkpointId: z.coerce.number().int().positive().optional(),
});

const r5 = (n) => Math.round(n * 100000) / 100000;

/** Validates a home position: both coordinates, and close enough to the passenger's area to be served. */
export function homePoint(input, nearPoint) {
  if (input.lat == null || input.lng == null) throw badRequest('HOME_LOCATION_REQUIRED', 'Set your home location on the map first.');
  const point = { lat: r5(input.lat), lng: r5(input.lng) };
  if (nearPoint && haversineKm(point, nearPoint) > config.maxCheckpointDistanceKm) {
    throw badRequest('HOME_OUTSIDE_AREA', 'Home pickup is only possible inside your area.');
  }
  return point;
}

/** Seat pickup as the planner input. */
function seatPickup(seat, ride) {
  if (seat.pickup_mode === 'home') return { mode: 'home', point: { lat: seat.pickup_lat, lng: seat.pickup_lng }, address: seat.pickup_address };
  if (seat.pickup_mode === 'spot') {
    return { mode: 'spot', point: { lat: seat.pickup_lat, lng: seat.pickup_lng }, checkpointId: seat.pickup_checkpoint_id, address: seat.pickup_address };
  }
  return { mode: 'checkpoint', point: null, checkpointId: ride.checkpoint_id };
}

export function assertCanSwitch(ride) {
  if (!['awaiting_driver', 'driver_assigned'].includes(ride.status)) {
    throw conflict('PICKUP_LOCKED', 'The pickup can no longer be changed for this ride.');
  }
  if (now() >= addMinutes(new Date(ride.departure_at), -config.pickupSwitchLockMinutes)) {
    throw conflict('PICKUP_LOCKED', `The pickup can be changed until ${config.pickupSwitchLockMinutes} minutes before pickup.`);
  }
}

/** Passenger: switch their pickup on a matched ride. */
export async function changeRidePickup(user, rideId, raw) {
  const input = switchSchema.parse(raw ?? {});
  const ride0 = one('SELECT * FROM shared_rides WHERE id = ?', rideId);
  if (!ride0) throw notFound('Ride');
  if (![ride0.passenger_a_id, ride0.passenger_b_id].includes(user.id)) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
  assertCanSwitch(ride0);
  const myReqId = ride0.passenger_a_id === user.id ? ride0.request_a_id : ride0.request_b_id;
  if (one('SELECT return_of FROM ride_requests WHERE id = ?', myReqId)?.return_of) {
    throw conflict('PICKUP_FIXED', 'On the way back you are picked up where you are, so the pickup cannot be changed.');
  }
  const cp = one('SELECT * FROM checkpoints WHERE id = ?', ride0.checkpoint_id);
  const seats0 = all('SELECT * FROM ride_seats WHERE ride_id = ?', rideId);
  const idxOf = (pid) => (pid === ride0.passenger_a_id ? 0 : 1);
  const bySeat = [];
  for (const s of seats0) bySeat[idxOf(s.passenger_id)] = s;
  const me = idxOf(user.id);
  const other = 1 - me;

  const pickups = bySeat.map((s) => seatPickup(s, ride0));
  if (input.mode === 'home') {
    pickups[me] = { mode: 'home', point: homePoint(input, cp), address: input.address ?? null };
  } else if (input.mode === 'spot') {
    if (pickups[other].mode !== 'home') {
      throw badRequest('SPOT_NOT_AVAILABLE', 'You can choose another meeting point only when your partner is picked up at home.');
    }
    const spot = one('SELECT * FROM checkpoints WHERE id = ? AND is_active = 1', input.checkpointId ?? 0);
    if (!spot) throw notFound('Meeting point');
    pickups[me] = { mode: 'spot', point: { lat: spot.lat, lng: spot.lng }, checkpointId: spot.id, address: spot.name };
  } else {
    pickups[me] = { mode: 'checkpoint', point: null, checkpointId: cp.id };
  }
  // A chosen spot only makes sense while the partner is picked up at home.
  for (const i of [0, 1]) if (pickups[i].mode === 'spot' && pickups[1 - i].mode !== 'home') pickups[i] = { mode: 'checkpoint', point: null, checkpointId: cp.id };

  const firstDrop = bySeat.find((s) => s.dropoff_order === 1) ?? bySeat[0];
  const D = one('SELECT * FROM destinations WHERE id = ?', firstDrop.destination_id ?? ride0.destination_id);
  const dist = await distFor([cp, D, ...pickups.map((p) => p.point).filter(Boolean)]);
  if (input.mode === 'spot' && !spotAllowed({ C: cp, S: pickups[me].point, H: pickups[other].point, D }, dist, config.spotToleranceKm)) {
    throw badRequest('SPOT_TOO_FAR', 'That meeting point would make the trip longer. Choose one closer to the way, or keep the suggested meeting point.');
  }
  const pk = planPickups({ passengers: pickups, checkpoint: cp, dest: D, tariff: getTariff(), stopMinutes: config.pickupStopMinutes }, dist);
  if (pk.homeKm[me] > config.homePickupMaxDetourKm) {
    throw badRequest('HOME_TOO_FAR', 'A home pickup there would make this trip too long. Keep the meeting point, or choose a place closer to the way.');
  }

  return tx(() => {
    const ride = one('SELECT * FROM shared_rides WHERE id = ?', rideId);
    assertCanSwitch(ride);
    const seats = all('SELECT * FROM ride_seats WHERE ride_id = ?', rideId);
    const cur = [];
    for (const s of seats) cur[idxOf(s.passenger_id)] = s;
    // Fairness: your switch never raises your partner's charge; any difference is yours.
    const fares = [...pk.homeFares];
    if (fares[other] > cur[other].home_fare) {
      fares[me] += fares[other] - cur[other].home_fare;
      fares[other] = cur[other].home_fare;
    }
    const newShares = [0, 1].map((i) => ride.passenger_share + cur[i].dropoff_fare + fares[i]);
    for (const i of [0, 1]) {
      if (newShares[i] !== cur[i].fare_share && cur[i].payment_method === 'wallet') rehold(ride.id, cur[i].passenger_id, newShares[i]);
      run('UPDATE ride_seats SET home_fare = ?, extra_fare = ?, fare_share = ? WHERE ride_id = ? AND passenger_id = ?',
        fares[i], cur[i].dropoff_fare + fares[i], newShares[i], ride.id, cur[i].passenger_id);
    }
    run('UPDATE shared_rides SET extras_fare = ?, pickup_changed_at = ? WHERE id = ?',
      cur[0].dropoff_fare + cur[1].dropoff_fare + fares[0] + fares[1], ts(), ride.id);
    const duration = Math.max(5, pk.routeMin) + (ride.after_first_drop_min ?? 0);
    writeRidePickups(ride, pk.stops, cur.map((s, i) => ({ passenger_id: s.passenger_id, pickup: { ...pickups[i], checkpointId: pickups[i].checkpointId ?? null } })), duration);
    run("INSERT INTO ride_events (ride_id, actor_id, event, detail, created_at) VALUES (?, ?, 'pickup_changed', ?, ?)", ride.id, user.id, input.mode, ts());
    if (input.mode === 'home') {
      // Remembered for the next booking (private to this passenger).
      run(`INSERT INTO passenger_profiles (user_id, saved_home_lat, saved_home_lng, saved_home_address) VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET saved_home_lat = excluded.saved_home_lat, saved_home_lng = excluded.saved_home_lng,
             saved_home_address = excluded.saved_home_address`, user.id, pickups[me].point.lat, pickups[me].point.lng, pickups[me].address ?? null);
    }

    const updated = all('SELECT passenger_id, pickup_at, fare_share FROM ride_seats WHERE ride_id = ?', ride.id);
    const partner = updated.find((s) => s.passenger_id !== user.id);
    const myName = one('SELECT full_name FROM users WHERE id = ?', user.id).full_name.split(' ')[0];
    notify(partner.passenger_id, 'pickup_changed', { name: myName, time: cairoClock(partner.pickup_at), share: toEgp(partner.fare_share) }, { rideId: ride.id });
    if (ride.driver_id) {
      const first = one('SELECT departure_at FROM shared_rides WHERE id = ?', ride.id).departure_at;
      notify(ride.driver_id, 'pickup_changed_driver', { name: myName, mode: input.mode, time: cairoClock(first) }, { rideId: ride.id });
    }
    return ride.id;
  });
}


/**
 * Case 2: meeting points the meeting-point passenger may wait at instead (free), nearest first.
 * Only offered while the partner is picked up at home; `allowed` = keeps the route about as short.
 */
export function spotOptions(user, rideId) {
  const ride = one('SELECT * FROM shared_rides WHERE id = ?', rideId);
  if (!ride) throw notFound('Ride');
  if (![ride.passenger_a_id, ride.passenger_b_id].includes(user.id)) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
  const seats = all('SELECT * FROM ride_seats WHERE ride_id = ?', rideId);
  const mine = seats.find((s) => s.passenger_id === user.id);
  const partner = seats.find((s) => s.passenger_id !== user.id);
  if (partner.pickup_mode !== 'home' || mine.pickup_mode === 'home') return [];
  const C = one('SELECT * FROM checkpoints WHERE id = ?', ride.checkpoint_id);
  const firstDrop = seats.find((s) => s.dropoff_order === 1) ?? seats[0];
  const D = one('SELECT * FROM destinations WHERE id = ?', firstDrop.destination_id ?? ride.destination_id);
  const H = { lat: partner.pickup_lat, lng: partner.pickup_lng };
  return all('SELECT id, name, landmark, lat, lng FROM checkpoints WHERE is_active = 1')
    .map((c) => ({ ...c, distanceKm: Math.round(haversineKm(C, c) * 100) / 100 }))
    .filter((c) => c.distanceKm <= 3)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 15)
    .map((c) => ({ ...c, current: (mine.pickup_checkpoint_id ?? ride.checkpoint_id) === c.id, allowed: spotAllowed({ C, S: c, H, D }, offlineDist, config.spotToleranceKm) }));
}
