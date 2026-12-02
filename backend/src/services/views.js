import { config } from '../config.js';
import { all, one } from '../db/index.js';
import { matchingDeadline } from '../domain/bookingRules.js';
import { fareView, toEgp } from '../domain/fare.js';
import { cairoClock, planPickup } from '../domain/schedule.js';
import { addMinutes } from '../lib/clock.js';
import { myRatingsFor, reputation } from './safetyService.js';
import { pairPickupTimes } from './pickupService.js';
import { now } from '../lib/clock.js';
import { haversineKm, round2 } from '../lib/geo.js';

/** D23: before a ride is confirmed, other passengers only see first name + last initial. */
export function displayName(fullName) {
  const parts = String(fullName).trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
}

const area = (id) => (id ? one('SELECT id, name, governorate FROM areas WHERE id = ?', id) : null);
const destination = (id) => one('SELECT id, name, address, lat, lng FROM destinations WHERE id = ?', id);
const checkpoint = (id) => {
  if (!id) return null;
  const c = one(
    `SELECT c.id, c.name, c.landmark, c.lat, c.lng, c.photo_file, a.name AS area_name, a.id AS area_id
     FROM checkpoints c JOIN areas a ON a.id = c.area_id WHERE c.id = ?`, id);
  return c && {
    id: c.id, name: c.name, landmark: c.landmark, lat: c.lat, lng: c.lng, area: { id: c.area_id, name: c.area_name },
    photoUrl: c.photo_file ? `/checkpoints/${c.id}/photo` : null,
  };
};

/** A request as shown to OTHER passengers in the "available rides" feed. */
export function publicRequestView(r) {
  const u = one('SELECT full_name, gender, verification_status FROM users WHERE id = ?', r.passenger_id);
  return {
    id: r.id,
    passenger: {
      displayName: displayName(u.full_name), gender: u.gender, verified: u.verification_status === 'approved',
      reputation: reputation(r.passenger_id),
    },
    destination: destination(r.destination_id),
    travelDate: r.travel_date,
    arrivalTime: r.arrival_time,
    // Estimate only: the exact pickup is fixed once matched (it depends on the shared meeting point).
    pickupTime: r.est_duration_min ? cairoClock(planPickup({ travelDate: r.travel_date, arrivalTime: r.arrival_time, driveMinutes: r.est_duration_min }).pickupAt) : null,
    bookableUntil: matchingDeadline(r.travel_date, r.arrival_time).toISOString(),
    flexMinutes: r.flex_minutes ?? 0,
    womenOnly: !!r.women_only,
    area: area(r.area_id),
    proposedCheckpoint: checkpoint(r.proposed_checkpoint_id),
    estimatedFare: r.estimated_total_fare ? fareView(r.estimated_total_fare) : null,
    createdAt: r.created_at,
  };
}

/** A request as shown to its owner. */
export function ownRequestView(r) {
  const base = publicRequestView(r);
  const incoming = all(
    "SELECT COUNT(*) AS n FROM match_requests WHERE target_request_id = ? AND status = 'pending'", r.id)[0].n;
  const outgoing = all(
    "SELECT COUNT(*) AS n FROM match_requests WHERE requester_request_id = ? AND status = 'pending'", r.id)[0].n;
  let ride = null;
  if (r.shared_ride_id) {
    const s = one('SELECT id, status, driver_id FROM shared_rides WHERE id = ?', r.shared_ride_id);
    // "missed": the driver marked this passenger as a no-show, so the trip went on (or was cancelled) without them.
    const seat = s && one('SELECT board_status FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', s.id, r.passenger_id);
    ride = s && { id: s.id, status: s.status, hasDriver: !!s.driver_id, missed: seat?.board_status === 'no_show' };
  }
  return {
    ...base,
    status: r.status,
    statusReason: r.status_reason,
    pickupMode: r.pickup_mode ?? 'checkpoint',
    returnOf: r.return_of ?? null,
    homeAddress: r.pickup_mode === 'home' ? r.home_address ?? null : null,
    recurringId: r.recurring_id ?? null,
    pendingIncoming: incoming,
    pendingOutgoing: outgoing,
    sharedRide: ride,
  };
}

export function matchRequestView(m, viewerRequestId) {
  const requester = one('SELECT * FROM ride_requests WHERE id = ?', m.requester_request_id);
  const target = one('SELECT * FROM ride_requests WHERE id = ?', m.target_request_id);
  const direction = viewerRequestId === m.target_request_id ? 'incoming' : 'outgoing';
  const other = direction === 'incoming' ? requester : target;
  const mine = direction === 'incoming' ? target : requester;
  const myExtra = direction === 'incoming' ? m.target_extra ?? 0 : m.requester_extra ?? 0;
  // Two drop-offs: who is dropped first follows the shortest route (dropoff_first).
  let dropoff = null;
  if (m.dropoff_first) {
    const firstReq = m.dropoff_first === 'target' ? target : requester;
    const secondReq = firstReq === target ? requester : target;
    const d1 = destination(firstReq.destination_id);
    const d2 = destination(secondReq.destination_id);
    dropoff = {
      youAreDroppedFirst: firstReq.id === mine.id,
      first: { id: d1.id, name: d1.name },
      second: { id: d2.id, name: d2.name },
      secondLegKm: m.second_leg_km,
      freeKm: config.dropoffFreeKm,
    };
  }
  return {
    id: m.id,
    direction,
    status: m.status,
    myRequestId: direction === 'incoming' ? target.id : requester.id,
    otherPassenger: publicRequestView(other).passenger,
    otherArea: area(other.area_id),
    destination: destination(target.destination_id),
    myDestination: destination(mine.destination_id),
    dropoff,
    travelDate: target.travel_date,
    arrivalTime: target.arrival_time,
    pickupTime: m.proposed_duration_min
      ? cairoClock(planPickup({ travelDate: target.travel_date, arrivalTime: target.arrival_time, driveMinutes: m.proposed_duration_min }).pickupAt)
      : null,
    proposedCheckpoint: checkpoint(m.proposed_checkpoint_id),
    pickup: joinPickupView(m, target, direction === 'incoming' ? 0 : 1),
    fare: fareView(m.proposed_total_fare, { extras: (m.target_extra ?? 0) + (m.requester_extra ?? 0), myExtra }),
    createdAt: m.created_at,
    respondedAt: m.responded_at,
  };
}

/** The viewer's pickup in a join request: meeting point or home, its charge, the order and time. */
function joinPickupView(m, target, viewerIndex) {
  const pj = m.plan_json ? JSON.parse(m.plan_json) : null;
  const stops = pj?.stops ?? [{ passengers: [0, 1], kind: 'checkpoint', offsetMin: 0 }];
  const order = stops.findIndex((st) => st.passengers.includes(viewerIndex)) + 1;
  const partner = stops.find((st) => st.passengers.includes(1 - viewerIndex));
  const times = m.proposed_duration_min
    ? pairPickupTimes({ pickups: { stops }, estDurationMin: m.proposed_duration_min }, target.travel_date, target.arrival_time)
    : [null, null];
  return {
    mode: stops[order - 1].kind,
    order,
    stops: stops.length,
    homeFare: toEgp(pj?.homeFares?.[viewerIndex] ?? 0),
    partnerAtHome: partner.kind === 'home',
    pickupTime: times[viewerIndex],
  };
}

/**
 * What the driver should do now, stop by stop:
 *   arrive (at pickup n) → mark (passengers there) → … → leave → drop off (n) → complete.
 * 'wait' = the other passenger is deciding after a no-show.
 */
export function driverNextStep(s, seats) {
  if (['completed', 'cancelled', 'expired', 'awaiting_driver'].includes(s.status)) return null;
  const orders = [...new Set(seats.map((x) => x.pickup_order ?? 1))].sort((a, b) => a - b);
  const pendingNoShowChoice = seats.some((x) => x.board_status === 'no_show') && seats.some((x) => x.board_status !== 'no_show') && s.solo_status !== 'accepted';
  for (const o of orders) {
    const here = seats.filter((x) => (x.pickup_order ?? 1) === o);
    if (!here.some((x) => x.board_status === 'pending')) continue;
    if (!here.every((x) => x.pickup_arrived_at)) {
      if (pendingNoShowChoice) return { action: 'wait' };
      return { action: 'arrive', stop: o, last: o === orders[orders.length - 1] };
    }
    return { action: 'mark', stop: o, passengerIds: here.filter((x) => x.board_status === 'pending').map((x) => x.passenger_id) };
  }
  if (pendingNoShowChoice) return { action: 'wait' };
  if (!seats.some((x) => x.board_status === 'boarded')) return { action: 'cancel' };
  if (s.status === 'driver_arrived') return { action: 'start' };
  const drops = [...new Set(seats.filter((x) => x.board_status === 'boarded' && !x.dropped_at).map((x) => x.dropoff_order ?? 1))].sort((a, b) => a - b);
  if (drops.length > 1) return { action: 'dropoff', stop: drops[0] };
  return { action: 'complete' };
}

function vehicleView(driverId) {
  const d = one('SELECT * FROM driver_profiles WHERE user_id = ?', driverId);
  return d && {
    make: d.vehicle_make, model: d.vehicle_model, year: d.vehicle_year, color: d.vehicle_color,
    plateNumber: d.plate_number, frontPassengerSeats: d.front_passenger_seats, rearSeats: d.rear_seats,
  };
}

/**
 * Where the driver is, for a passenger still waiting to be picked up: only during the ride, from
 * an hour before pickup, and only while the position is fresh. Nobody else sees it.
 */
function liveDriverLocation(s, seat, pickups) {
  if (!seat || seat.board_status !== 'pending' || s.driver_lat == null || !s.driver_located_at) return null;
  if (!['driver_assigned', 'driver_arrived', 'in_progress'].includes(s.status)) return null;
  if (now() - new Date(s.driver_located_at) > config.liveLocation.freshMinutes * 60_000) return null;
  const stop = pickups.find((p) => p.passengerIds.includes(seat.passenger_id));
  const here = { lat: s.driver_lat, lng: s.driver_lng };
  return {
    ...here,
    at: s.driver_located_at,
    // Straight-line distance to this passenger's pickup.
    distanceKm: stop?.lat != null ? round2(haversineKm(here, { lat: stop.lat, lng: stop.lng })) : null,
  };
}

const CONFIRMED = new Set(['driver_assigned', 'driver_arrived', 'in_progress', 'completed']);

/**
 * Shared ride as seen by a passenger, a driver or an admin. Contact details are only included
 * for the three people in a confirmed ride (D23).
 */
export function rideView(s, viewer) {
  const isParty = [s.passenger_a_id, s.passenger_b_id, s.driver_id].includes(viewer.id);
  // A passenger marked as a no-show is off the trip: they no longer see the driver's or partner's phone.
  const removed = viewer.role === 'passenger'
    && one('SELECT board_status FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', s.id, viewer.id)?.board_status === 'no_show';
  const showContacts = (CONFIRMED.has(s.status) && isParty && !removed) || viewer.role === 'admin';
  const seats = all(
    `SELECT rs.*, u.full_name, u.gender, u.phone FROM ride_seats rs JOIN users u ON u.id = rs.passenger_id
     WHERE rs.ride_id = ? ORDER BY rs.seat, rs.passenger_id`, s.id);
  const departureAt = new Date(s.departure_at);
  const mySeatRow = seats.find((x) => x.passenger_id === viewer.id);
  const myPickupAt = mySeatRow?.pickup_at ? new Date(mySeatRow.pickup_at) : departureAt;
  // Pickups in driving order. A home position is shown only to that passenger, the ride's driver
  // once the ride is confirmed, and admins; the other passenger never sees it.
  const driverCanSeeHomes = (viewer.id === s.driver_id && CONFIRMED.has(s.status)) || viewer.role === 'admin';
  const pickupStops = new Map();
  for (const x of [...seats].sort((p, q) => (p.pickup_order ?? 1) - (q.pickup_order ?? 1))) {
    const key = x.pickup_order ?? 1;
    if (!pickupStops.has(key)) {
      const kind = x.pickup_mode ?? 'checkpoint';
      const cpRow = kind === 'home' ? null : checkpoint(x.pickup_checkpoint_id ?? s.checkpoint_id);
      const exact = kind !== 'home' || x.passenger_id === viewer.id || driverCanSeeHomes;
      pickupStops.set(key, {
        order: key,
        kind,
        at: x.pickup_at ?? s.departure_at,
        name: cpRow ? cpRow.name : exact ? x.pickup_address ?? null : null,
        lat: cpRow ? cpRow.lat : exact ? x.pickup_lat : null,
        lng: cpRow ? cpRow.lng : exact ? x.pickup_lng : null,
        checkpointId: cpRow?.id ?? null,
        passengerIds: [],
        arrivedAt: x.pickup_arrived_at ?? null,
      });
    }
    pickupStops.get(key).passengerIds.push(x.passenger_id);
  }
  const switchUntil = addMinutes(departureAt, -config.pickupSwitchLockMinutes);
  const partnerRow = mySeatRow ? seats.find((x) => x.passenger_id !== viewer.id) : null;
  // Drop-offs in driving order; passengers going to the same place share one stop.
  const stops = new Map();
  for (const x of [...seats].sort((p, q) => (p.dropoff_order ?? 1) - (q.dropoff_order ?? 1))) {
    const destId = x.destination_id ?? s.destination_id;
    if (!stops.has(destId)) stops.set(destId, { order: stops.size + 1, destination: destination(destId), passengerIds: [], droppedAt: x.dropped_at ?? null });
    stops.get(destId).passengerIds.push(x.passenger_id);
  }
  const events = all('SELECT event, detail, created_at FROM ride_events WHERE ride_id = ? ORDER BY id', s.id);

  const view = {
    id: s.id,
    status: s.status,
    statusReason: s.status_reason,
    // Who cancelled, from the viewer's side, and until when a partner's request can still reopen.
    cancelledBy: s.cancelled_by == null ? null : s.cancelled_by === viewer.id ? 'me' : s.cancelled_by === s.driver_id ? 'driver' : 'passenger',
    cancelledAt: s.cancelled_at ?? null,
    rematchUntil: matchingDeadline(s.travel_date, s.arrival_time).toISOString(),
    passengerCount: seats.length,
    destination: destination(s.destination_id),
    myDestination: mySeatRow ? destination(mySeatRow.destination_id ?? s.destination_id) : null,
    dropoffs: [...stops.values()],
    checkpoint: checkpoint(s.checkpoint_id),
    travelDate: s.travel_date,
    // Passengers chose the arrival; pickup (departureAt) is worked back from it with a safety margin.
    arrivalTime: s.arrival_time,
    arrivalAt: s.arrival_at ?? null,
    // A passenger sees their own pickup time; the driver sees the first pickup.
    pickupTime: cairoClock(myPickupAt),
    firstPickupTime: cairoClock(departureAt),
    pickups: [...pickupStops.values()],
    departureAt: s.departure_at,
    checkpointArrivalAt: s.checkpoint_arrival_at,
    passengerArriveBy: addMinutes(myPickupAt, -config.passengerArrivalLeadMinutes).toISOString(),
    opensToDriversAt: s.drivers_notified_at ?? addMinutes(departureAt, -config.driverVisibleMinutes).toISOString(),
    driverBonus: toEgp(s.driver_bonus ?? 0),
    // Whole trip: to the first drop-off, plus the second leg when there are two drop-offs.
    distanceKm: round2((s.distance_km ?? 0) + (one('SELECT second_leg_km FROM match_requests WHERE id = ?', s.match_request_id)?.second_leg_km ?? 0)),
    estDurationMin: s.est_duration_min,
    fare: fareView(s.total_fare, { extras: s.extras_fare ?? 0, myExtra: mySeatRow ? mySeatRow.extra_fare ?? 0 : null }),
    // Whether this passenger has a live trip link (so the app can offer "Stop sharing").
    tripShared: mySeatRow ? !!one('SELECT 1 FROM trip_shares WHERE ride_id = ? AND passenger_id = ? AND revoked_at IS NULL', s.id, viewer.id) : false,
    requiredSeats: { front: s.required_front_seats, rear: s.required_rear_seats },
    womenOnly: !!s.women_only,
    // No-show handling: 'pending' = the present passenger must choose full fare or cancel.
    soloStatus: s.solo_status ?? null,
    soloDeadline: s.solo_requested_at ? addMinutes(new Date(s.solo_requested_at), config.soloDecisionMinutes).toISOString() : null,
    seating: seats.map((x) => ({
      passengerId: x.passenger_id,
      name: showContacts ? x.full_name : displayName(x.full_name),
      gender: x.gender,
      seat: x.seat,
      fareShare: toEgp(x.fare_share),
      extraFare: toEgp(x.extra_fare ?? 0),
      homeFare: toEgp(x.home_fare ?? 0),
      lateFee: toEgp(x.late_fee ?? 0),
      driverLateComp: toEgp(x.driver_late_comp ?? 0),
      pickupMode: x.pickup_mode ?? 'checkpoint',
      pickupOrder: x.pickup_order ?? 1,
      pickupAt: x.pickup_at ?? s.departure_at,
      destinationId: x.destination_id ?? s.destination_id,
      dropoffOrder: x.dropoff_order ?? 1,
      paymentStatus: x.payment_status,
      paymentMethod: x.payment_method,
      boardStatus: x.board_status,
      noShowFee: toEgp(x.no_show_fee ?? 0),
      reputation: reputation(x.passenger_id),
      phone: showContacts ? x.phone : undefined,
      isMe: x.passenger_id === viewer.id,
    })),
    driver: null,
    timeline: events.map((e) => ({ event: e.event, detail: e.detail, at: e.created_at })),
    myRatings: isParty && s.status === 'completed' ? myRatingsFor(s.id, viewer.id) : [],
    createdAt: s.created_at,
  };
  if (s.driver_id) {
    const d = one('SELECT id, full_name, phone FROM users WHERE id = ?', s.driver_id);
    view.driver = {
      id: d.id,
      name: showContacts ? d.full_name : displayName(d.full_name),
      phone: showContacts ? d.phone : undefined,
      vehicle: vehicleView(d.id),
      reputation: reputation(d.id),
    };
  }
  if (viewer.id === s.driver_id) {
    view.nextStep = driverNextStep(s, seats);
    view.shareLocationFrom = config.relaxTripTimeGates ? new Date(0).toISOString() : addMinutes(departureAt, -config.liveLocation.leadMinutes).toISOString();
  }
  view.driverLocation = liveDriverLocation(s, mySeatRow, view.pickups);
  const mySeat = seats.find((x) => x.passenger_id === viewer.id);
  if (mySeat) {
    view.mySeat = {
      seat: mySeat.seat, fareShare: toEgp(mySeat.fare_share), paymentMethod: mySeat.payment_method, boardStatus: mySeat.board_status,
      pickupMode: mySeat.pickup_mode ?? 'checkpoint', pickupOrder: mySeat.pickup_order ?? 1, pickupAt: mySeat.pickup_at ?? s.departure_at,
      homeFare: toEgp(mySeat.home_fare ?? 0), dropoffFare: toEgp(mySeat.dropoff_fare ?? 0),
      homeAddress: mySeat.pickup_mode === 'home' ? mySeat.pickup_address ?? null : null,
      lateFee: toEgp(mySeat.late_fee ?? 0), driverLateComp: toEgp(mySeat.driver_late_comp ?? 0),
    };
    // The driver is 15+ minutes late to the first pickup: the passenger may cancel free.
    view.driverLateCancel = s.status === 'driver_assigned' && !!s.driver_id
      && now() >= addMinutes(departureAt, config.lateness.driverCancelMinutes);
    // The way back of a round trip starts where the passenger is, so its pickup cannot be moved.
    view.wayBack = !!one('SELECT return_of FROM ride_requests WHERE id = ?', s.passenger_a_id === viewer.id ? s.request_a_id : s.request_b_id)?.return_of;
    // Switching home ↔ meeting point: until 1 hour before pickup, while no trip has started.
    view.pickupChange = {
      allowed: ['awaiting_driver', 'driver_assigned'].includes(s.status) && now() < switchUntil && !view.wayBack,
      until: switchUntil.toISOString(),
      partnerAtHome: partnerRow?.pickup_mode === 'home',
    };
  }
  return view;
}
