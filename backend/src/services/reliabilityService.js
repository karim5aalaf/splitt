import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { toEgp } from '../domain/fare.js';
import { addMinutes, now } from '../lib/clock.js';
import { conflict, notFound } from '../lib/errors.js';
import { notify } from './notificationService.js';
import { releaseHolds } from './walletService.js';

/**
 * Lateness and reliability (owner decisions, Phase 5).
 *
 * Passenger late: waiting starts at the later of the driver's arrival at their pickup and their
 * pickup time. 5 minutes are free; minutes 6–10 cost EGP 2.50 each, paid to the driver (at most
 * EGP 12.50). From minute 10 the driver may mark a no-show.
 *
 * Driver late: 10 minutes after a passenger's pickup time are free; each later minute pays that
 * passenger EGP 2.50 (up to EGP 50), taken from the driver. From 15 minutes late (before the driver
 * reached the first pickup) the passengers may cancel free: a driver no-show.
 *
 * Strikes, counted over 90 days (waived ones don't count): 1st = warning, 2nd = EGP 50 fine,
 * 3rd = account suspended until an admin reviews it. A driver no-show fine goes to the passengers.
 */

const ts = () => now().toISOString();
const L = () => config.lateness;
const minutesBetween = (a, b) => Math.floor((b.getTime() - a.getTime()) / 60_000);

function ledger(userId, rideId, amount, reference) {
  if (!amount) return;
  run("INSERT INTO wallet_transactions (user_id, ride_id, kind, amount, reference, created_at) VALUES (?, ?, 'adjustment', ?, ?, ?)",
    userId, rideId, amount, reference, ts());
}

/** When a passenger's waiting time starts: the later of the driver's arrival and the pickup time. */
export function waitStart(seat, ride) {
  const pickup = new Date(seat.pickup_at ?? ride.departure_at);
  const arrived = seat.pickup_arrived_at ? new Date(seat.pickup_arrived_at) : pickup;
  return arrived > pickup ? arrived : pickup;
}

/** The driver may mark a no-show only from 10 minutes of waiting. */
export function noShowAllowedFrom(seat, ride) {
  return addMinutes(waitStart(seat, ride), L().passengerNoShowMinutes);
}

/** On boarding: minutes 6–10 of waiting cost EGP 2.50 each, added to the passenger's share (to the driver). */
export function chargeLateBoarding(ride, seat) {
  const late = minutesBetween(waitStart(seat, ride), now()) - L().passengerFreeMinutes;
  const minutes = Math.max(0, Math.min(late, L().passengerNoShowMinutes - L().passengerFreeMinutes));
  run('UPDATE ride_seats SET boarded_at = ? WHERE ride_id = ? AND passenger_id = ?', ts(), ride.id, seat.passenger_id);
  if (minutes === 0 || config.relaxTripTimeGates) return 0;
  const fee = minutes * L().perMinutePiasters;
  run('UPDATE ride_seats SET late_fee = ?, fare_share = fare_share + ? WHERE ride_id = ? AND passenger_id = ?', fee, fee, ride.id, seat.passenger_id);
  // A wallet payer's late fee leaves the wallet now; it reaches the driver with the fare at the end.
  if (seat.payment_method === 'wallet') ledger(seat.passenger_id, ride.id, -fee, 'late fee');
  notify(seat.passenger_id, 'late_fee', { minutes, fee: toEgp(fee) }, { rideId: ride.id });
  return fee;
}

/** On the driver's arrival at a pickup: each minute after the 10 free ones pays the waiting passenger. */
export function payDriverLateness(ride, seatsHere) {
  if (config.relaxTripTimeGates) return;
  for (const seat of seatsHere) {
    if (seat.board_status !== 'pending' || seat.driver_late_comp) continue;
    const late = minutesBetween(new Date(seat.pickup_at ?? ride.departure_at), now()) - L().driverFreeMinutes;
    if (late <= 0) continue;
    const comp = Math.min(late * L().perMinutePiasters, L().driverCompCapPiasters);
    run('UPDATE ride_seats SET driver_late_comp = ? WHERE ride_id = ? AND passenger_id = ?', comp, ride.id, seat.passenger_id);
    ledger(ride.driver_id, ride.id, -comp, 'late arrival paid to passenger');
    ledger(seat.passenger_id, ride.id, comp, 'driver late: paid to you');
    notify(seat.passenger_id, 'driver_late_paid', { minutes: late, amount: toEgp(comp) }, { rideId: ride.id });
  }
}

/** True when the passengers may cancel free because the driver is 15+ minutes late to the first pickup. */
export function driverLateCancelOpen(ride) {
  return ride.status === 'driver_assigned' && !!ride.driver_id
    && now() >= addMinutes(new Date(ride.departure_at), L().driverCancelMinutes);
}

/**
 * Strike ladder over 90 days. Returns the consequence. A fine is taken from the user's wallet
 * (a negative balance blocks booking/work until settled); \`fineTo\` passengers share it.
 */
export function addStrike(userId, rideId, reason, { fineTo = [] } = {}) {
  const since = addMinutes(now(), -config.strikes.windowDays * 24 * 60).toISOString();
  const count = one('SELECT COUNT(*) AS n FROM strikes WHERE user_id = ? AND waived_at IS NULL AND created_at >= ?', userId, since).n + 1;
  const consequence = count >= config.strikes.suspendAt ? 'suspended' : count === 2 ? 'fine' : 'warning';
  // Passengers' fines are the no-show charge (half the fare), handled by the no-show rules.
  const fine = consequence !== 'warning' && reason !== 'passenger_no_show' ? config.strikes.finePiasters : 0;
  run('INSERT INTO strikes (user_id, ride_id, reason, consequence, fine, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    userId, rideId, reason, consequence, fine, ts());
  if (fine) {
    ledger(userId, rideId, -fine, 'strike fine');
    const each = fineTo.length ? Math.floor(fine / fineTo.length) : 0;
    for (const pid of fineTo) ledger(pid, rideId, each, 'driver no-show: paid to you');
  }
  if (consequence === 'suspended') run('UPDATE users SET is_active = 0 WHERE id = ?', userId);
  // A passenger's no-show alert already explains the warning or charge; only a suspension needs its own alert.
  if (reason !== 'passenger_no_show' || consequence === 'suspended') {
    notify(userId, 'strike', { reason, consequence, count, fine: toEgp(fine), days: config.strikes.windowDays }, { rideId });
  }
  return { consequence, count, fine };
}

/**
 * Driver no-show: the passengers cancelled after 15 minutes of lateness, or the driver never came
 * (automatic, 60 minutes after pickup). The ride is cancelled, nobody pays, the driver gets a strike.
 */
export function driverNoShow(ride, { cancelledBy = null } = {}) {
  run("UPDATE shared_rides SET status = 'cancelled', status_reason = 'driver_no_show', cancelled_at = ?, cancelled_by = ? WHERE id = ?",
    ts(), cancelledBy, ride.id);
  run("UPDATE ride_seats SET payment_status = 'void' WHERE ride_id = ? AND payment_status <> 'paid'", ride.id);
  releaseHolds(ride.id);
  run("UPDATE ride_requests SET status = 'cancelled', status_reason = 'driver_no_show', updated_at = ? WHERE id IN (?, ?)",
    ts(), ride.request_a_id, ride.request_b_id);
  run("INSERT INTO ride_events (ride_id, actor_id, event, detail, created_at) VALUES (?, ?, 'driver_no_show', ?, ?)",
    ride.id, cancelledBy ?? ride.driver_id, cancelledBy ? 'cancelled by passenger' : 'automatic', ts());
  const passengers = [ride.passenger_a_id, ride.passenger_b_id];
  for (const pid of passengers) notify(pid, 'driver_no_show', { date: ride.travel_date, time: ride.arrival_time }, { rideId: ride.id });
  notify(ride.driver_id, 'driver_no_show', { forDriver: true, date: ride.travel_date, time: ride.arrival_time }, { rideId: ride.id });
  return addStrike(ride.driver_id, ride.id, 'driver_no_show', { fineTo: passengers });
}

/** Admin: strikes in the last 90 days (or one user's). */
export function listStrikes({ userId } = {}) {
  const since = addMinutes(now(), -config.strikes.windowDays * 24 * 60).toISOString();
  // A passenger's no-show "fine" is the no-show fee kept on their seat.
  const cols = `SELECT s.*, u.full_name, u.role, u.is_active,
    (SELECT rs.no_show_fee FROM ride_seats rs WHERE rs.ride_id = s.ride_id AND rs.passenger_id = s.user_id AND s.reason = 'passenger_no_show') AS no_show_fee
    FROM strikes s JOIN users u ON u.id = s.user_id`;
  const rows = userId
    ? all(`${cols} WHERE s.user_id = ? ORDER BY s.id DESC`, userId)
    : all(`${cols} WHERE s.created_at >= ? ORDER BY s.id DESC LIMIT 200`, since);
  return rows.map((s) => ({
    id: s.id, userId: s.user_id, name: s.full_name, role: s.role, userActive: !!s.is_active, rideId: s.ride_id, reason: s.reason,
    consequence: s.consequence, fine: toEgp(s.fine || s.no_show_fee || 0), createdAt: s.created_at, waivedAt: s.waived_at, waiveNote: s.waive_note,
  }));
}

/** Strikes that count for a user right now (last 90 days, not waived). */
export const activeStrikes = (userId) => {
  const since = addMinutes(now(), -config.strikes.windowDays * 24 * 60).toISOString();
  return one('SELECT COUNT(*) AS n FROM strikes WHERE user_id = ? AND waived_at IS NULL AND created_at >= ?', userId, since).n;
};

/**
 * Admin: waive a strike (a genuine emergency such as an accident or breakdown). Any fine is
 * refunded to the user; the passengers keep what they received (Splitt covers it).
 */
export function waiveStrike(admin, strikeId, note) {
  return tx(() => {
    const s = one('SELECT * FROM strikes WHERE id = ?', strikeId);
    if (!s) throw notFound('Strike');
    if (s.waived_at) throw conflict('ALREADY_WAIVED', 'This strike was already waived.');
    run('UPDATE strikes SET waived_at = ?, waived_by = ?, waive_note = ? WHERE id = ?', ts(), admin.id, note ?? null, s.id);
    if (s.fine) ledger(s.user_id, s.ride_id, s.fine, 'strike fine refunded');
    // A passenger's charged no-show: the fee is refunded too (the driver keeps it; Splitt covers it).
    const fee = s.reason === 'passenger_no_show'
      ? one('SELECT no_show_fee FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', s.ride_id, s.user_id)?.no_show_fee ?? 0 : 0;
    if (fee) ledger(s.user_id, s.ride_id, fee, 'no-show fee refunded');
    notify(s.user_id, 'strike_waived', {}, { rideId: s.ride_id });
    return listStrikes({ userId: s.user_id }).find((x) => x.id === s.id);
  });
}

/** Admin: suspend or reactivate an account (e.g. after reviewing a third strike). */
export function setUserActive(userId, active) {
  const u = one('SELECT id FROM users WHERE id = ?', userId);
  if (!u) throw notFound('User');
  run('UPDATE users SET is_active = ? WHERE id = ?', active ? 1 : 0, userId);
  if (active) notify(userId, 'account_reactivated', {});
  return { userId, active: !!active };
}
