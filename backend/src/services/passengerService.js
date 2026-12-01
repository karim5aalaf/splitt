import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { arrivalInstant, assertBookable, bookableDates, isValidSlot, matchingDeadline } from '../domain/bookingRules.js';
import { fareView, splitFare } from '../domain/fare.js';
import { assertPairCompatible, genderCompatible, slotGap, timeCompatible } from '../domain/matching.js';
import { cairoClock, planPickup } from '../domain/schedule.js';
import { minutesOfDay, now } from '../lib/clock.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { destinationsNearby, getActiveArea, getActiveDestination, getTariff, loadGeo, nearestArea, planPair, planRide } from './geoService.js';
import { ensureCheckpointsNear, planPairPrecise } from './routePlanner.js';
import { distFor, homePoint, pairPickupTimes, pickupOfRequest, pickupPoints, planJson, withPickups } from './pickupService.js';
import { passengerPoint } from '../domain/checkpointSelector.js';
import { haversineKm } from '../lib/geo.js';
import { notify } from './notificationService.js';
import { time as clockText } from '../i18n/notifications.js';
import { cancelByPassenger, createSharedRide, getRideOr404, openRideToDrivers } from './rideService.js';
import { matchRequestView, ownRequestView, publicRequestView, rideView } from './views.js';
import { assertCanPay, assertNoDebt } from './walletService.js';

const ts = () => now().toISOString();
const coord = (min, max) => z.coerce.number().min(min).max(max).optional();
const boolish = z.union([z.boolean(), z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1')]);
const flex = z.coerce.number().int().refine((n) => config.flexOptions.includes(n), `Flexibility must be one of: ${config.flexOptions.join(', ')} minutes.`);
const locationShape = { areaId: z.coerce.number().int().positive().optional(), lat: coord(-90, 90), lng: coord(-180, 180) };
const preferenceShape = { flexMinutes: flex.optional(), womenOnly: boolish.optional() };
// Pickup: the free meeting point (default) or home (exact position; only the ride's driver ever sees it).
const pickupShape = { pickupMode: z.enum(['checkpoint', 'home']).optional(), homeAddress: z.string().trim().max(200).optional() };

/** Passengers must have an approved identity before booking or joining (D15). */
export function assertCanBook(user) {
  if (user.role !== 'passenger') throw forbidden('PASSENGERS_ONLY', 'Only passengers can book rides.');
  if (user.verification_status !== 'approved') {
    throw forbidden('NOT_VERIFIED', 'Your identity is still being verified. You can book once your account is approved.');
  }
}

function homeAreaId(user) {
  return one('SELECT home_area_id FROM passenger_profiles WHERE user_id = ?', user.id)?.home_area_id ?? null;
}

function resolveLocation(user, input) {
  if ((input.lat == null) !== (input.lng == null)) throw badRequest('INVALID_LOCATION', 'Provide both latitude and longitude.');
  // An exact pickup position (from map search or GPS) decides the area by itself.
  const areaId = input.areaId ?? (input.lat != null ? nearestArea(input.lat, input.lng).area.id : homeAreaId(user));
  if (!areaId) throw badRequest('AREA_REQUIRED', 'Select the area you will travel from.');
  getActiveArea(areaId);
  // Store only an approximate position (~100 m) — enough to pick the fairest checkpoint.
  const r3 = (n) => (n == null ? null : Math.round(n * 1000) / 1000);
  return { areaId, lat: r3(input.lat), lng: r3(input.lng) };
}

const point = (r) => ({ areaId: r.area_id, lat: r.pickup_lat, lng: r.pickup_lng, fixed: returnStartOf(r) });
/** The way back's pickup: the point at the place the passenger went to (null for other requests). */
function returnStartOf(r) {
  if (!r.return_of || !r.proposed_checkpoint_id || r.pickup_lat == null) return null;
  const cp = one('SELECT * FROM checkpoints WHERE id = ? AND is_active = 1', r.proposed_checkpoint_id);
  return cp && haversineKm(cp, { lat: r.pickup_lat, lng: r.pickup_lng }) <= 0.2 ? cp : null;
}

/** Pickup point for the way back, at the destination itself: an existing meeting point right there, or a new one used only for the way back. */
function returnStartFor(dest, areaId) {
  const near = all('SELECT * FROM checkpoints WHERE is_active = 1').find((c) => haversineKm(c, dest) * 1000 < config.sameCheckpointMeters);
  if (near) return near;
  const own = one("SELECT * FROM checkpoints WHERE source = 'return_start' AND area_id = ? AND name IN (?, ?)", areaId, dest.name, `${dest.name} (pickup)`);
  if (own) return own;
  const name = one('SELECT 1 FROM checkpoints WHERE area_id = ? AND name = ?', areaId, dest.name) ? `${dest.name} (pickup)` : dest.name;
  const info = run("INSERT INTO checkpoints (area_id, name, landmark, lat, lng, is_active, source) VALUES (?, ?, ?, ?, ?, 1, 'return_start')",
    areaId, name, dest.address ?? null, dest.lat, dest.lng);
  return one('SELECT * FROM checkpoints WHERE id = ?', Number(info.lastInsertRowid));
}
const destRow = (id) => one('SELECT * FROM destinations WHERE id = ?', id);
/** Fare as one passenger of the pair sees it (index 0 = the posted request, 1 = the joining passenger). */
const pairFare = (plan, viewerIndex) => fareView(plan.totalFare, { extras: plan.extras[0] + plan.extras[1], myExtra: plan.extras[viewerIndex] });
/** Pickup details for the viewer: their own pickup and home charge, and whether the partner is collected at home. */
function pickupView(plan, viewerIndex, times) {
  const stops = plan.pickups?.stops ?? [{ passengers: [0, 1], kind: 'checkpoint' }];
  const order = stops.findIndex((st) => st.passengers.includes(viewerIndex)) + 1;
  const mine = stops[order - 1];
  const partnerStop = stops.find((st) => st.passengers.includes(1 - viewerIndex));
  return {
    mode: mine.kind,
    order,
    stops: stops.length,
    homeFare: toEgpPiasters(plan.homeFares?.[viewerIndex] ?? 0),
    partnerAtHome: partnerStop.kind === 'home',
    pickupTime: times[viewerIndex],
  };
}
const toEgpPiasters = (p) => p / 100;

/** Drop-off details for the viewer: null when both go to the same place. */
function dropoffView(plan, viewerIndex, dests) {
  if (!plan.dropoffs) return null;
  return {
    youAreDroppedFirst: plan.dropoffs.first === viewerIndex,
    first: { id: dests[plan.dropoffs.first].id, name: dests[plan.dropoffs.first].name },
    second: { id: dests[plan.dropoffs.second].id, name: dests[plan.dropoffs.second].name },
    secondLegKm: plan.dropoffs.secondLegKm,
    freeKm: config.dropoffFreeKm,
  };
}
const genderOf = (userId) => one('SELECT gender FROM users WHERE id = ?', userId).gender;

function assertPreferences(user, prefs) {
  if (prefs.womenOnly && user.gender !== 'female') throw badRequest('WOMEN_ONLY_FEMALE', 'Only female passengers can request a women-only ride.');
}

/** D24: no two active requests for the same passenger closer than the configured gap. */
function assertNoOverlap(passengerId, travelDate, arrivalTime, ignoreId = 0) {
  const active = all(
    "SELECT id, arrival_time FROM ride_requests WHERE passenger_id = ? AND travel_date = ? AND status IN ('open','matched') AND id <> ?",
    passengerId, travelDate, ignoreId);
  const t = minutesOfDay(arrivalTime);
  const clash = active.find((r) => Math.abs(minutesOfDay(r.arrival_time) - t) < config.passengerRequestGapMinutes);
  if (clash) {
    throw conflict('OVERLAPPING_REQUEST',
      `You already have an active ride arriving at ${clockText('en', clash.arrival_time)} that day. Cancel it first or pick a time at least ${config.passengerRequestGapMinutes} minutes apart.`);
  }
}

function insertRequest(user, { travelDate, arrivalTime, destinationId, flexMinutes = 0, womenOnly = false, recurringId = null, home = null }, loc, { requireCheckpoint = true } = {}) {
  const dest = getActiveDestination(destinationId);
  assertNoOverlap(user.id, travelDate, arrivalTime);
  // The proposed checkpoint is only a preview; a passenger joining someone else's ride gets the pair's checkpoint instead.
  const plan = planRide([loc], dest, { throwOnFail: requireCheckpoint });
  const info = run(
    `INSERT INTO ride_requests (passenger_id, destination_id, area_id, travel_date, arrival_time, pickup_lat, pickup_lng,
       proposed_checkpoint_id, estimated_total_fare, est_duration_min, flex_minutes, women_only, recurring_id,
       pickup_mode, home_lat, home_lng, home_address, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    user.id, dest.id, loc.areaId, travelDate, arrivalTime, loc.lat, loc.lng, plan.checkpoint?.id ?? null, plan.totalFare ?? null,
    plan.estDurationMin ?? null, flexMinutes, womenOnly ? 1 : 0, recurringId,
    home ? 'home' : 'checkpoint', home?.point.lat ?? null, home?.point.lng ?? null, home?.address ?? null, ts(), ts());
  return one('SELECT * FROM ride_requests WHERE id = ?', Number(info.lastInsertRowid));
}

const createSchema = z.object({
  travelDate: z.string(),
  arrivalTime: z.string(),
  destinationId: z.coerce.number().int().positive(),
  ...locationShape,
  ...preferenceShape,
  ...pickupShape,
  // Round trip: when to be back (same day unless returnDate is given).
  returnArrivalTime: z.string().optional(),
  returnDate: z.string().optional(),
});

/**
 * Where the way back ends: the passenger's own meeting point (a well-known public place near them),
 * kept as a destination so others going back to the same place can be matched.
 */
function returnDestinationFor(checkpointId) {
  const cp = one('SELECT * FROM checkpoints WHERE id = ?', checkpointId);
  const key = `cp:${cp.id}`;
  const found = one('SELECT * FROM destinations WHERE place_id = ?', key);
  if (found) return found;
  let name = cp.name;
  if (one('SELECT 1 FROM destinations WHERE name = ?', name)) name = `${cp.name} (${t_area(cp.area_id)})`;
  const info = run("INSERT INTO destinations (name, address, lat, lng, is_active, place_id, source, is_featured) VALUES (?, ?, ?, ?, 1, ?, 'checkpoint', 0)",
    name, cp.landmark ?? null, cp.lat, cp.lng, key);
  return one('SELECT * FROM destinations WHERE id = ?', Number(info.lastInsertRowid));
}
const t_area = (id) => one('SELECT name FROM areas WHERE id = ?', id)?.name ?? '';

/** Round trip: the way back, from the destination to the passenger's meeting point (inside the booking transaction). */
function insertReturn(user, input, outbound, recurringId) {
  const date = input.returnDate ?? input.travelDate;
  assertBookable(date, input.returnArrivalTime);
  const outAt = arrivalInstant(input.travelDate, input.arrivalTime);
  if (arrivalInstant(date, input.returnArrivalTime) < new Date(outAt.getTime() + 60 * 60_000)) {
    throw badRequest('RETURN_TOO_EARLY', 'The way back must arrive at least 1 hour after the way there.');
  }
  const dest = getActiveDestination(input.destinationId);
  let area;
  try { area = nearestArea(dest.lat, dest.lng).area; } catch {
    throw badRequest('RETURN_NOT_SERVED', `Splitt cannot pick up at ${dest.name} yet, so the way back can't be booked.`);
  }
  if (!outbound.proposed_checkpoint_id) throw badRequest('RETURN_NOT_SERVED', 'There is no meeting point near you to come back to yet.');
  const back = returnDestinationFor(outbound.proposed_checkpoint_id);
  const r3 = (n) => Math.round(n * 1000) / 1000;
  const req = insertRequest(user, {
    travelDate: date, arrivalTime: input.returnArrivalTime, destinationId: back.id,
    flexMinutes: input.flexMinutes ?? 0, womenOnly: !!input.womenOnly, recurringId,
  }, { areaId: area.id, lat: r3(dest.lat), lng: r3(dest.lng), fixed: returnStartFor(dest, area.id) }, { requireCheckpoint: false });
  run('UPDATE ride_requests SET return_of = ? WHERE id = ?', outbound.id, req.id);
  return one('SELECT * FROM ride_requests WHERE id = ?', req.id);
}

/** Home pickup: the exact home position (from the booking location) is kept for the driver and remembered. */
function homeFromInput(user, input, loc) {
  if (input.pickupMode !== 'home') return null;
  const area = one('SELECT center_lat AS lat, center_lng AS lng FROM areas WHERE id = ?', loc.areaId);
  const point = homePoint(input, area);
  const address = input.homeAddress ?? null;
  run(`INSERT INTO passenger_profiles (user_id, saved_home_lat, saved_home_lng, saved_home_address) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET saved_home_lat = excluded.saved_home_lat, saved_home_lng = excluded.saved_home_lng,
         saved_home_address = excluded.saved_home_address`, user.id, point.lat, point.lng, address);
  return { point, address };
}

/** Posts a request after all booking rules (shared by manual booking and repeating bookings). */
export function postRequest(user, raw, { recurringId = null } = {}) {
  assertCanBook(user);
  assertNoDebt(user.id);
  const input = createSchema.parse(raw);
  assertBookable(input.travelDate, input.arrivalTime);
  assertPreferences(user, input);
  const loc = resolveLocation(user, input);
  if (input.returnArrivalTime && !isValidSlot(input.returnArrivalTime)) throw badRequest('INVALID_TIME', `Return time must be a ${config.slotMinutes}-minute slot.`);
  return tx(() => {
    const out = insertRequest(user, { ...input, recurringId, home: homeFromInput(user, input, loc) }, loc);
    if (input.returnArrivalTime) out.returnRequest = insertReturn(user, input, out, recurringId);
    return out;
  });
}

/**
 * Stage 2: passenger books a ride (12 hours to 7 days ahead). If their area has no meeting point in
 * reach yet, real public places around them are loaded from the map service first.
 */
export async function createRequest(user, raw) {
  let req;
  try {
    req = postRequest(user, raw);
  } catch (e) {
    if (!(e instanceof AppError) || !['NO_CHECKPOINT_IN_AREA', 'NO_CHECKPOINT_WITHIN_REACH'].includes(e.code)) throw e;
    const loc = resolveLocation(user, createSchema.parse(raw));
    const added = await ensureCheckpointsNear(passengerPoint(loc, loadGeo().areasById), loc.areaId);
    if (!added) throw e;
    req = postRequest(user, raw);
  }
  suggestMatchesFor(req);
  const back = req.returnRequest ?? null;
  if (back) suggestMatchesFor(back);
  return {
    request: ownRequestView(req),
    suggestedMatches: findCandidates(user, { requestId: req.id }),
    returnRequest: back ? ownRequestView(back) : null,
    returnMatches: back ? findCandidates(user, { requestId: back.id }) : [],
  };
}

/**
 * Automatic matching suggestions: tell owners of open requests that a newly posted request is one
 * they could join (same destination/date, compatible time and gender preference, shared checkpoint).
 * Each pair is suggested at most once.
 */
export function suggestMatchesFor(newReq) {
  const newUser = one('SELECT gender FROM users WHERE id = ?', newReq.passenger_id);
  const dest = one('SELECT * FROM destinations WHERE id = ?', newReq.destination_id);
  const area = one('SELECT name FROM areas WHERE id = ?', newReq.area_id);
  const geo = loadGeo();
  const tariff = getTariff();
  const others = all(
    `SELECT r.*, u.gender FROM ride_requests r JOIN users u ON u.id = r.passenger_id
     WHERE r.status = 'open' AND r.travel_date = ? AND r.passenger_id <> ?
       AND u.is_active = 1 AND u.verification_status = 'approved'`,
    newReq.travel_date, newReq.passenger_id);
  let sent = 0;
  for (const r of others) {
    if (sent >= config.maxSuggestionsPerRequest) break;
    if (!timeCompatible(r, newReq) || !genderCompatible(r, newReq, r.gender, newUser.gender)) continue;
    const otherDest = destRow(r.destination_id);
    if (!destinationsNearby(dest, otherDest)) continue;
    const sp = planPair([point(newReq), point(r)], [dest, otherDest], { throwOnFail: false, geo, tariff });
    if (!sp.checkpoint || withPickups(sp, [pickupOfRequest(newReq), pickupOfRequest(r)], [dest, otherDest]).homeTooFar) continue;
    const ins = run('INSERT OR IGNORE INTO match_suggestions (request_id, suggested_request_id, created_at) VALUES (?, ?, ?)', r.id, newReq.id, ts());
    if (ins.changes === 0) continue;
    notify(r.passenger_id, 'match_suggestion', { area: area.name, destination: dest.name, time: newReq.arrival_time },
      { requestId: r.id, suggestedRequestId: newReq.id });
    sent++;
  }
  return sent;
}

export function listMyRequests(user) {
  return all('SELECT * FROM ride_requests WHERE passenger_id = ? ORDER BY travel_date DESC, arrival_time DESC, id DESC', user.id)
    .map(ownRequestView);
}

function getOwnRequest(user, id) {
  const r = one('SELECT * FROM ride_requests WHERE id = ?', id);
  if (!r) throw notFound('Ride request');
  if (r.passenger_id !== user.id) throw forbidden('NOT_YOUR_REQUEST', 'This is not your ride request.');
  return r;
}

export function getMyRequest(user, id) {
  return ownRequestView(getOwnRequest(user, id));
}

/** Closes every other pending join request that involves the given ride requests and tells the other side. */
function closePendingMatchesFor(requestIds, newStatus, reason, skipMatchId = 0) {
  const marks = requestIds.map(() => '?').join(',');
  const pending = all(
    `SELECT * FROM match_requests WHERE status = 'pending' AND id <> ?
       AND (requester_request_id IN (${marks}) OR target_request_id IN (${marks}))`,
    skipMatchId, ...requestIds, ...requestIds);
  for (const m of pending) {
    run('UPDATE match_requests SET status = ?, responded_at = ? WHERE id = ?', newStatus, ts(), m.id);
    for (const reqId of [m.requester_request_id, m.target_request_id]) {
      if (requestIds.includes(reqId)) continue;
      const other = one('SELECT passenger_id FROM ride_requests WHERE id = ?', reqId);
      notify(other.passenger_id, 'match_request_closed', { reason }, { matchRequestId: m.id, requestId: reqId });
    }
  }
}

const requestPickupSchema = z.object({
  mode: z.enum(['checkpoint', 'home']),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  address: z.string().trim().max(200).optional(),
});

/**
 * Switch an open request between the meeting point and home pickup. Join requests already sent
 * were agreed on the old pickup, so they are closed (both sides are told and can ask again).
 */
export function changeRequestPickup(user, id, raw) {
  const input = requestPickupSchema.parse(raw ?? {});
  return tx(() => {
    const r = getOwnRequest(user, id);
    if (r.status !== 'open') throw conflict('PICKUP_LOCKED', 'Once you are matched, change the pickup from the ride screen.');
    const home = homeFromInput(user, { pickupMode: input.mode, lat: input.lat, lng: input.lng, homeAddress: input.address }, { areaId: r.area_id });
    run('UPDATE ride_requests SET pickup_mode = ?, home_lat = ?, home_lng = ?, home_address = ?, updated_at = ? WHERE id = ?',
      home ? 'home' : 'checkpoint', home?.point.lat ?? null, home?.point.lng ?? null, home?.address ?? null, ts(), r.id);
    closePendingMatchesFor([r.id], 'superseded', 'request_changed');
    return ownRequestView(one('SELECT * FROM ride_requests WHERE id = ?', r.id));
  });
}

export function cancelRequest(user, id) {
  return tx(() => {
    const r = getOwnRequest(user, id);
    if (r.status === 'matched') {
      cancelByPassenger(user, r.shared_ride_id, 'Passenger cancelled their booking');
    } else if (r.status === 'open') {
      run("UPDATE ride_requests SET status = 'cancelled', status_reason = 'cancelled_by_you', updated_at = ? WHERE id = ?", ts(), r.id);
      closePendingMatchesFor([r.id], 'cancelled', 'request_cancelled');
    } else {
      throw conflict('CANNOT_CANCEL', `This request is already ${r.status}.`);
    }
    return ownRequestView(one('SELECT * FROM ride_requests WHERE id = ?', r.id));
  });
}

const feedSchema = z.object({
  travelDate: z.string().optional(),
  destinationId: z.coerce.number().int().positive().optional(),
  arrivalTime: z.string().optional(),
  requestId: z.coerce.number().int().positive().optional(),
  ...locationShape,
  ...preferenceShape,
});

/**
 * Stage 3: requests from other passengers that this passenger could join. Every result has
 * already passed the geographic, time and women-only checks and carries the checkpoint + fare
 * the pair would get. With `requestId`, only matches for that request are returned.
 */
export function findCandidates(user, raw = {}) {
  assertCanBook(user);
  const q = feedSchema.parse(raw);
  let me; // the (real or hypothetical) requester
  const filters = { dates: bookableDates() };
  if (q.requestId) {
    const own = getOwnRequest(user, q.requestId);
    if (own.status !== 'open') return [];
    me = own;
    Object.assign(filters, { dates: [own.travel_date], destinationId: own.destination_id });
  } else {
    const loc = resolveLocation(user, q);
    if (q.arrivalTime && !isValidSlot(q.arrivalTime)) throw badRequest('INVALID_TIME', `Arrival time must be a ${config.slotMinutes}-minute slot.`);
    me = {
      passenger_id: user.id, area_id: loc.areaId, pickup_lat: loc.lat, pickup_lng: loc.lng,
      arrival_time: q.arrivalTime ?? null, flex_minutes: q.flexMinutes ?? 0, women_only: q.womenOnly && user.gender === 'female' ? 1 : 0,
    };
    if (q.travelDate) filters.dates = filters.dates.filter((d) => d === q.travelDate);
    if (q.destinationId) filters.destinationId = q.destinationId;
  }
  if (filters.dates.length === 0) return [];

  const params = [user.id, ...filters.dates];
  let sql = `SELECT r.*, u.gender FROM ride_requests r JOIN users u ON u.id = r.passenger_id
             WHERE r.status = 'open' AND r.passenger_id <> ? AND u.is_active = 1 AND u.verification_status = 'approved'
               AND r.travel_date IN (${filters.dates.map(() => '?').join(',')})`;
  sql += ' ORDER BY r.travel_date, r.arrival_time, r.id LIMIT 300';

  const geo = loadGeo();
  const tariff = getTariff();
  const myRequestIds = all("SELECT id FROM ride_requests WHERE passenger_id = ? AND status IN ('open','matched')", user.id).map((r) => r.id);
  const myDest = filters.destinationId ? destRow(filters.destinationId) : null;
  const out = [];
  for (const target of all(sql, ...params)) {
    // Joining is booking: only requests still at least 12 hours before their arrival are shown.
    if (matchingDeadline(target.travel_date, target.arrival_time) <= now()) continue;
    if (me.arrival_time && !timeCompatible(me, target)) continue;
    if (!genderCompatible(me, target, user.gender, target.gender)) continue;
    const dest = destRow(target.destination_id);
    if (myDest && !destinationsNearby(dest, myDest)) continue; // Phase 2: same place or within 3 km
    const dests = [dest, myDest ?? dest];
    const base = planPair([point(target), point(me)], dests, { throwOnFail: false, geo, tariff });
    if (!base.checkpoint) continue; // R9: geographically incompatible → never shown
    const plan = withPickups(base, [pickupOfRequest(target), pickupOfRequest(me)], dests);
    if (plan.homeTooFar) continue; // a home pickup would make this pair's trip too long
    const times = pairPickupTimes(plan, target.travel_date, target.arrival_time);
    const sent = myRequestIds.length
      ? one(`SELECT id, status FROM match_requests WHERE target_request_id = ? AND requester_request_id IN (${myRequestIds.map(() => '?').join(',')})`,
          target.id, ...myRequestIds)
      : null;
    out.push({
      ...publicRequestView(target),
      pairPreview: {
        checkpoint: { id: plan.checkpoint.id, name: plan.checkpoint.name, landmark: plan.checkpoint.landmark },
        distancesKm: plan.distancesKm,
        fare: pairFare(plan, 1),
        dropoff: dropoffView(plan, 1, dests),
        pickup: pickupView(plan, 1, times),
        minutesFromMyTime: me.arrival_time ? slotGap(me.arrival_time, target.arrival_time) : 0,
        pickupTime: times[1],
      },
      myJoinRequest: sent ? { id: sent.id, status: sent.status } : null,
    });
  }
  return out;
}

const joinSchema = z.object({
  targetRequestId: z.coerce.number().int().positive(),
  myRequestId: z.coerce.number().int().positive().optional(),
  destinationId: z.coerce.number().int().positive().optional(), // joining without a request: where I am going (default: the same place)
  ...locationShape,
  ...preferenceShape,
});

/** Finds or creates the requester's own request for the target's destination/date/slot. */
function requesterRequestFor(user, target, input, { create }) {
  if (input.myRequestId) return getOwnRequest(user, input.myRequestId);
  const destinationId = input.destinationId ?? target.destination_id;
  const existing = one(
    `SELECT * FROM ride_requests WHERE passenger_id = ? AND status = 'open' AND travel_date = ? AND arrival_time = ? AND destination_id = ?`,
    user.id, target.travel_date, target.arrival_time, destinationId);
  if (existing) return existing;
  const loc = resolveLocation(user, input);
  assertPreferences(user, input);
  const fields = { travelDate: target.travel_date, arrivalTime: target.arrival_time, destinationId,
    flexMinutes: 0, womenOnly: !!input.womenOnly };
  if (!create) return { id: 0, passenger_id: user.id, status: 'open', destination_id: destinationId, travel_date: target.travel_date,
    arrival_time: target.arrival_time, area_id: loc.areaId, pickup_lat: loc.lat, pickup_lng: loc.lng, flex_minutes: 0, women_only: fields.womenOnly ? 1 : 0 };
  return insertRequest(user, fields, loc, { requireCheckpoint: false });
}

function validateJoin(user, input, { create, plan: givenPlan, skipPlan = false }) {
  const target = one('SELECT * FROM ride_requests WHERE id = ?', input.targetRequestId);
  if (!target) throw notFound('Ride request');
  assertBookable(target.travel_date, target.arrival_time); // D3: joining is booking
  const targetUser = one('SELECT is_active, verification_status, gender FROM users WHERE id = ?', target.passenger_id);
  if (!targetUser.is_active || targetUser.verification_status !== 'approved') throw conflict('TARGET_NOT_OPEN', 'This ride request is no longer available.');
  if (target.passenger_id === user.id) throw badRequest('SELF_MATCH', 'You cannot join your own ride request.');
  const mine = requesterRequestFor(user, target, input, { create });
  const dest = getActiveDestination(target.destination_id);
  const myDest = getActiveDestination(mine.destination_id);
  assertPairCompatible(mine, target, { requester: user.gender, target: targetUser.gender },
    { destinationsNearby: destinationsNearby(dest, myDest) });
  const dests = [dest, myDest];
  const pickups = [pickupOfRequest(target), pickupOfRequest(mine)];
  const plan = skipPlan ? null : givenPlan ?? withPickups(planPair([point(target), point(mine)], dests), pickups, dests); // throws AREAS_NOT_COMPATIBLE etc.
  if (plan?.homeTooFar) throw badRequest('HOME_TOO_FAR', 'A home pickup would make this trip too long. Choose the meeting point instead, or another ride.');
  return { target, mine, plan, dest, dests, pickups };
}

/** Validates the join, then picks the best checkpoint with real routes (Google/OpenStreetMap) when available. */
async function preciseJoinPlan(user, input) {
  const pre = validateJoin(user, input, { create: false, skipPlan: true });
  const base = await planPairPrecise([point(pre.target), point(pre.mine)], pre.dests);
  const plan = withPickups(base, pre.pickups, pre.dests, await distFor(pickupPoints(base, pre.pickups, pre.dests)));
  if (plan.homeTooFar) throw badRequest('HOME_TOO_FAR', 'A home pickup would make this trip too long. Choose the meeting point instead, or another ride.');
  return { ...pre, plan };
}

/** Shows Passenger B the checkpoint, pickup and arrival times and fare share BEFORE they send a join request. */
export async function previewJoin(user, raw) {
  assertCanBook(user);
  const input = joinSchema.parse(raw);
  const { target, mine, plan, dests } = await preciseJoinPlan(user, input);
  const times = pairPickupTimes(plan, target.travel_date, target.arrival_time);
  return {
    target: publicRequestView(target),
    arrivalTime: target.arrival_time,
    pickupTime: times[1],
    pickup: pickupView(plan, 1, times),
    minutesFromMyTime: slotGap(mine.arrival_time, target.arrival_time),
    checkpoint: { id: plan.checkpoint.id, name: plan.checkpoint.name, landmark: plan.checkpoint.landmark, lat: plan.checkpoint.lat, lng: plan.checkpoint.lng },
    distancesKm: plan.distancesKm,
    pickupMinutes: plan.pickupMinutes ?? null,
    routeSource: plan.source,
    fare: pairFare(plan, 1),
    dropoff: dropoffView(plan, 1, dests),
  };
}

/** Stage 4: Passenger B asks to join Passenger A's request. Nothing is confirmed until A accepts. */
export async function sendJoinRequest(user, raw) {
  assertCanBook(user);
  const input = joinSchema.parse(raw);
  const { plan: precise } = await preciseJoinPlan(user, input); // network calls happen outside the transaction
  const result = tx(() => {
    const { target, mine, plan } = validateJoin(user, input, { create: true, plan: precise });
    assertCanPay(user.id, splitFare(plan.totalFare).perPassenger + plan.extras[1]);
    const dropFirst = plan.dropoffs ? (plan.dropoffs.first === 0 ? 'target' : 'requester') : null;

    const reverse = one("SELECT id FROM match_requests WHERE requester_request_id = ? AND target_request_id = ? AND status = 'pending'",
      target.id, mine.id);
    if (reverse) throw conflict('THEY_ALREADY_ASKED', 'This passenger has already asked to join you — accept their request instead.');

    const existing = one('SELECT * FROM match_requests WHERE requester_request_id = ? AND target_request_id = ?', mine.id, target.id);
    let matchId;
    if (existing) {
      if (existing.status === 'pending') throw conflict('ALREADY_REQUESTED', 'You have already asked to join this ride.');
      if (existing.status === 'rejected') throw conflict('PREVIOUSLY_REJECTED', 'This passenger declined your earlier request.');
      if (existing.status === 'accepted') throw conflict('ALREADY_MATCHED', 'You are already matched with this ride.');
      run(`UPDATE match_requests SET status = 'pending', proposed_checkpoint_id = ?, proposed_total_fare = ?, proposed_distance_km = ?,
             proposed_duration_min = ?, target_extra = ?, requester_extra = ?, dropoff_first = ?, second_leg_km = ?, plan_json = ?,
             created_at = ?, responded_at = NULL WHERE id = ?`,
        plan.checkpoint.id, plan.totalFare, plan.roadKm, plan.estDurationMin, plan.extras[0], plan.extras[1], dropFirst,
        plan.dropoffs?.secondLegKm ?? null, planJson(plan), ts(), existing.id);
      matchId = existing.id;
    } else {
      const info = run(
        `INSERT INTO match_requests (requester_request_id, target_request_id, proposed_checkpoint_id, proposed_total_fare,
           proposed_distance_km, proposed_duration_min, target_extra, requester_extra, dropoff_first, second_leg_km, plan_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, mine.id, target.id, plan.checkpoint.id, plan.totalFare, plan.roadKm, plan.estDurationMin,
        plan.extras[0], plan.extras[1], dropFirst, plan.dropoffs?.secondLegKm ?? null, planJson(plan), ts());
      matchId = Number(info.lastInsertRowid);
    }
    notify(target.passenger_id, 'match_request_received',
      { checkpoint: plan.checkpoint.name, date: target.travel_date, time: target.arrival_time, share: pairFare(plan, 0).myShare },
      { matchRequestId: matchId, requestId: target.id });
    return one('SELECT * FROM match_requests WHERE id = ?', matchId);
  });
  return matchRequestView(result, result.requester_request_id);
}

export function listMatchRequests(user) {
  const rows = all(
    `SELECT m.*, CASE WHEN rt.passenger_id = ? THEN m.target_request_id ELSE m.requester_request_id END AS my_req
     FROM match_requests m
       JOIN ride_requests rr ON rr.id = m.requester_request_id
       JOIN ride_requests rt ON rt.id = m.target_request_id
     WHERE rr.passenger_id = ? OR rt.passenger_id = ?
     ORDER BY CASE m.status WHEN 'pending' THEN 0 ELSE 1 END, m.id DESC LIMIT 100`,
    user.id, user.id, user.id);
  return rows.map((m) => matchRequestView(m, m.my_req));
}

function getMatchForUser(user, id) {
  const m = one('SELECT * FROM match_requests WHERE id = ?', id);
  if (!m) throw notFound('Join request');
  const requester = one('SELECT * FROM ride_requests WHERE id = ?', m.requester_request_id);
  const target = one('SELECT * FROM ride_requests WHERE id = ?', m.target_request_id);
  return { m, requester, target };
}

/**
 * Stage 5 + 6: Passenger A accepts. Atomically:
 *   - both requests must still be open (prevents a third passenger / double matching),
 *   - the checkpoint both saw is assigned, seats and the locked fare are written,
 *   - wallet payers' shares are held,
 *   - every other pending join request touching either passenger's request is closed,
 *   - drivers serving the checkpoint area are notified (Stage 7).
 */
export function acceptMatchRequest(user, id) {
  assertCanBook(user);
  // Failures that must still persist a status change are returned (committed) and thrown afterwards.
  const result = tx(() => {
    const { m, requester, target } = getMatchForUser(user, id);
    if (target.passenger_id !== user.id) throw forbidden('NOT_YOUR_REQUEST', 'Only the passenger who posted the ride can accept.');
    if (m.status !== 'pending') throw conflict('NOT_PENDING', `This join request is already ${m.status}.`);
    if (requester.status !== 'open' || target.status !== 'open') {
      run("UPDATE match_requests SET status = 'superseded', responded_at = ? WHERE id = ?", ts(), m.id);
      return { error: conflict('NO_LONGER_AVAILABLE', 'One of the passengers is no longer available for this ride.') };
    }
    assertBookable(target.travel_date, target.arrival_time);
    const requesterUser = one('SELECT is_active, verification_status FROM users WHERE id = ?', requester.passenger_id);
    if (!requesterUser.is_active || requesterUser.verification_status !== 'approved') {
      throw conflict('NO_LONGER_AVAILABLE', 'This passenger can no longer be matched.');
    }
    const cp = one('SELECT is_active FROM checkpoints WHERE id = ?', m.proposed_checkpoint_id);
    if (!cp?.is_active) {
      run("UPDATE match_requests SET status = 'cancelled', responded_at = ? WHERE id = ?", ts(), m.id);
      notify(requester.passenger_id, 'match_request_closed', { reason: 'checkpoint_unavailable' }, { matchRequestId: m.id });
      return { error: conflict('CHECKPOINT_UNAVAILABLE', 'The proposed meeting point is no longer available. Ask the passenger to send a new request.') };
    }
    const share = splitFare(m.proposed_total_fare).perPassenger + (m.target_extra ?? 0);
    assertCanPay(target.passenger_id, share);

    const created = createSharedRide(m, target, requester); // A = target (original poster), B = requester
    run("UPDATE match_requests SET status = 'accepted', responded_at = ? WHERE id = ?", ts(), m.id);
    for (const r of [target, requester]) {
      // Conditional update guards against a concurrent match of the same request.
      const ch = run("UPDATE ride_requests SET status = 'matched', shared_ride_id = ?, status_reason = NULL, updated_at = ? WHERE id = ? AND status = 'open'",
        created.rideId, ts(), r.id);
      if (ch.changes !== 1) throw conflict('NO_LONGER_AVAILABLE', 'One of the passengers is no longer available for this ride.');
    }
    closePendingMatchesFor([target.id, requester.id], 'superseded', 'matched_elsewhere', m.id);

    const seatOf = (pid) => created.seating.seats.find((s) => s.passengerId === pid).seat;
    for (const r of [target, requester]) {
      notify(r.passenger_id, 'passengers_matched',
        { checkpoint: created.checkpoint.name, date: target.travel_date, time: created.pickupTimeOf(r.passenger_id), seat: seatOf(r.passenger_id), share: created.shareOf(r.passenger_id) / 100 },
        { rideId: created.rideId });
    }
    // Drivers see the ride from 2 hours before pickup (the minute job opens it); in demo mode right away.
    if (config.relaxTripTimeGates) openRideToDrivers(created.rideId);
    return { rideId: created.rideId };
  });
  if (result.error) throw result.error;
  return rideView(getRideOr404(result.rideId), user);
}

export function rejectMatchRequest(user, id) {
  return tx(() => {
    const { m, requester, target } = getMatchForUser(user, id);
    if (target.passenger_id !== user.id) throw forbidden('NOT_YOUR_REQUEST', 'Only the passenger who posted the ride can decline.');
    if (m.status !== 'pending') throw conflict('NOT_PENDING', `This join request is already ${m.status}.`);
    run("UPDATE match_requests SET status = 'rejected', responded_at = ? WHERE id = ?", ts(), m.id);
    notify(requester.passenger_id, 'match_request_rejected', {}, { matchRequestId: m.id, requestId: requester.id });
    return matchRequestView(one('SELECT * FROM match_requests WHERE id = ?', m.id), target.id);
  });
}

export function cancelMatchRequest(user, id) {
  return tx(() => {
    const { m, requester, target } = getMatchForUser(user, id);
    if (requester.passenger_id !== user.id) throw forbidden('NOT_YOUR_REQUEST', 'Only the passenger who sent this request can withdraw it.');
    if (m.status !== 'pending') throw conflict('NOT_PENDING', `This join request is already ${m.status}.`);
    run("UPDATE match_requests SET status = 'cancelled', responded_at = ? WHERE id = ?", ts(), m.id);
    notify(target.passenger_id, 'match_request_closed', { reason: 'withdrawn' }, { matchRequestId: m.id, requestId: target.id });
    return matchRequestView(one('SELECT * FROM match_requests WHERE id = ?', m.id), requester.id);
  });
}

export function listMyRides(user) {
  return all('SELECT * FROM shared_rides WHERE passenger_a_id = ? OR passenger_b_id = ? ORDER BY departure_at DESC, id DESC', user.id, user.id)
    .map((r) => rideView(r, user));
}

export function getMyRide(user, id) {
  const r = getRideOr404(id);
  if (![r.passenger_a_id, r.passenger_b_id].includes(user.id)) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
  return rideView(r, user);
}

export function cancelMyRide(user, id) {
  return rideView(cancelByPassenger(user, id), user);
}

export { genderOf };

/**
 * Weekly partners: matches two partners' trips for the same day directly (no join request to
 * answer: they agreed once for every week). Returns false when the pair no longer fits.
 */
export function matchPartnersDirectly(targetReq, requesterReq, partnershipId) {
  return tx(() => {
    const target = one('SELECT * FROM ride_requests WHERE id = ?', targetReq.id);
    const mine = one('SELECT * FROM ride_requests WHERE id = ?', requesterReq.id);
    if (target.status !== 'open' || mine.status !== 'open') return false;
    if (matchingDeadline(target.travel_date, target.arrival_time) <= now()) return false;
    const tu = one('SELECT * FROM users WHERE id = ?', target.passenger_id);
    const ru = one('SELECT * FROM users WHERE id = ?', mine.passenger_id);
    if (!tu.is_active || !ru.is_active || tu.verification_status !== 'approved' || ru.verification_status !== 'approved') return false;
    const dest = getActiveDestination(target.destination_id);
    const myDest = getActiveDestination(mine.destination_id);
    assertPairCompatible(mine, target, { requester: ru.gender, target: tu.gender }, { destinationsNearby: destinationsNearby(dest, myDest) });
    const dests = [dest, myDest];
    const plan = withPickups(planPair([point(target), point(mine)], dests), [pickupOfRequest(target), pickupOfRequest(mine)], dests);
    if (plan.homeTooFar) return false;
    const half = splitFare(plan.totalFare).perPassenger;
    assertCanPay(target.passenger_id, half + plan.extras[0]);
    assertCanPay(mine.passenger_id, half + plan.extras[1]);
    const dropFirst = plan.dropoffs ? (plan.dropoffs.first === 0 ? 'target' : 'requester') : null;
    const info = run(
      `INSERT INTO match_requests (requester_request_id, target_request_id, proposed_checkpoint_id, proposed_total_fare,
         proposed_distance_km, proposed_duration_min, target_extra, requester_extra, dropoff_first, second_leg_km, plan_json,
         status, created_at, responded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'accepted', ?, ?)`,
      mine.id, target.id, plan.checkpoint.id, plan.totalFare, plan.roadKm, plan.estDurationMin, plan.extras[0], plan.extras[1],
      dropFirst, plan.dropoffs?.secondLegKm ?? null, planJson(plan), ts(), ts());
    const m = one('SELECT * FROM match_requests WHERE id = ?', Number(info.lastInsertRowid));
    const created = createSharedRide(m, target, mine);
    for (const r of [target, mine]) {
      const ch = run("UPDATE ride_requests SET status = 'matched', shared_ride_id = ?, status_reason = NULL, updated_at = ? WHERE id = ? AND status = 'open'",
        created.rideId, ts(), r.id);
      if (ch.changes !== 1) throw conflict('NO_LONGER_AVAILABLE', 'One of the passengers is no longer available for this ride.');
    }
    closePendingMatchesFor([target.id, mine.id], 'superseded', 'matched_elsewhere', m.id);
    const name = (u) => u.full_name.split(' ')[0];
    notify(target.passenger_id, 'partner_matched', { name: name(ru), date: target.travel_date, time: created.pickupTimeOf(target.passenger_id) }, { rideId: created.rideId, partnershipId });
    notify(mine.passenger_id, 'partner_matched', { name: name(tu), date: target.travel_date, time: created.pickupTimeOf(mine.passenger_id) }, { rideId: created.rideId, partnershipId });
    if (config.relaxTripTimeGates) openRideToDrivers(created.rideId);
    return true;
  });
}
