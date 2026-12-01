import { z } from 'zod';
import { all, one, run, tx } from '../db/index.js';
import { now } from '../lib/clock.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify } from './notificationService.js';
import { matchPartnersDirectly } from './passengerService.js';
import { generateDue, insertRecurring } from './recurringService.js';

/**
 * Weekly partners (owner decision, Phase 6). After sharing a ride, either passenger can propose
 * "ride together every week" on chosen weekdays. When the other accepts, each gets a repeating
 * booking (copied from their own trip, including the way back and home pickup), and every time
 * both trips are posted for the same day they are matched automatically, without asking again.
 * Either partner can stop it at any time; one-off cancellations work as usual.
 */

const ts = () => now().toISOString();
const proposeSchema = z.object({ weekdays: z.array(z.coerce.number().int().min(0).max(6)).min(1, 'Pick at least one day.') });
const firstName = (id) => one('SELECT full_name FROM users WHERE id = ?', id).full_name.split(' ')[0];

function view(p, viewerId) {
  const otherId = p.passenger_a_id === viewerId ? p.passenger_b_id : p.passenger_a_id;
  const ride = p.ride_id ? one('SELECT destination_id, arrival_time FROM shared_rides WHERE id = ?', p.ride_id) : null;
  return {
    id: p.id,
    status: p.status,
    direction: p.passenger_a_id === viewerId ? 'outgoing' : 'incoming',
    partner: { id: otherId, name: firstName(otherId) },
    weekdays: p.weekdays.split(',').map(Number),
    destination: ride ? one('SELECT id, name FROM destinations WHERE id = ?', ride.destination_id) : null,
    arrivalTime: ride?.arrival_time ?? null,
    createdAt: p.created_at,
  };
}

const between = (a, b) => one(
  `SELECT * FROM partnerships WHERE status IN ('proposed','active')
     AND ((passenger_a_id = ? AND passenger_b_id = ?) OR (passenger_a_id = ? AND passenger_b_id = ?))`, a, b, b, a);

/** Passenger: propose riding together every week with the partner of this ride. */
export function proposePartner(user, rideId, raw) {
  const { weekdays } = proposeSchema.parse(raw ?? {});
  return tx(() => {
    const ride = one('SELECT * FROM shared_rides WHERE id = ?', rideId);
    if (!ride) throw notFound('Ride');
    if (![ride.passenger_a_id, ride.passenger_b_id].includes(user.id)) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
    const missed = one("SELECT COUNT(*) AS n FROM ride_seats WHERE ride_id = ? AND board_status = 'no_show'", ride.id).n > 0;
    if (['cancelled', 'expired'].includes(ride.status) || missed) throw conflict('RIDE_NOT_SHARED', 'You can only invite someone you actually shared a ride with.');
    const other = ride.passenger_a_id === user.id ? ride.passenger_b_id : ride.passenger_a_id;
    if (between(user.id, other)) throw conflict('ALREADY_PARTNERS', 'You already ride together every week, or an invitation is waiting.');
    const info = run('INSERT INTO partnerships (passenger_a_id, passenger_b_id, ride_id, weekdays, created_at) VALUES (?, ?, ?, ?, ?)',
      user.id, other, ride.id, [...new Set(weekdays)].sort().join(','), ts());
    const id = Number(info.lastInsertRowid);
    notify(other, 'partner_proposed', { name: firstName(user.id), weekdays }, { partnershipId: id, rideId: ride.id });
    return view(one('SELECT * FROM partnerships WHERE id = ?', id), user.id);
  });
}

export function listPartnerships(user) {
  return all(`SELECT * FROM partnerships WHERE (passenger_a_id = ? OR passenger_b_id = ?) AND status IN ('proposed','active') ORDER BY id DESC`,
    user.id, user.id).map((p) => view(p, user.id));
}

/** Each partner's repeating booking: the one their trip came from, or a new one copied from that trip. */
function recurringFor(passengerId, ride, weekdays) {
  const reqId = ride.passenger_a_id === passengerId ? ride.request_a_id : ride.request_b_id;
  const r = one('SELECT * FROM ride_requests WHERE id = ?', reqId);
  if (r.recurring_id && one('SELECT 1 FROM recurring_bookings WHERE id = ?', r.recurring_id)) {
    const rec = one('SELECT * FROM recurring_bookings WHERE id = ?', r.recurring_id);
    const days = [...new Set([...rec.weekdays.split(',').map(Number), ...weekdays])].sort();
    run('UPDATE recurring_bookings SET weekdays = ?, is_active = 1 WHERE id = ?', days.join(','), rec.id);
    return rec.id;
  }
  const back = one("SELECT arrival_time FROM ride_requests WHERE return_of = ? AND status <> 'cancelled'", r.id);
  return insertRecurring(passengerId, {
    destinationId: r.destination_id, areaId: r.area_id, arrivalTime: r.arrival_time, flexMinutes: r.flex_minutes,
    womenOnly: !!r.women_only, weekdays, returnArrivalTime: back?.arrival_time,
    pickupMode: r.pickup_mode === 'home' ? 'home' : 'checkpoint', lat: r.home_lat, lng: r.home_lng, homeAddress: r.home_address,
  });
}

export function acceptPartner(user, id) {
  const p = tx(() => {
    const row = one('SELECT * FROM partnerships WHERE id = ?', id);
    if (!row) throw notFound('Invitation');
    if (row.passenger_b_id !== user.id) throw forbidden('NOT_YOURS', 'Only the invited passenger can accept.');
    if (row.status !== 'proposed') throw conflict('NOT_PENDING', 'This invitation is no longer waiting.');
    const ride = one('SELECT * FROM shared_rides WHERE id = ?', row.ride_id);
    const days = row.weekdays.split(',').map(Number);
    const ra = recurringFor(row.passenger_a_id, ride, days);
    const rb = recurringFor(row.passenger_b_id, ride, days);
    run("UPDATE partnerships SET status = 'active', recurring_a_id = ?, recurring_b_id = ?, responded_at = ? WHERE id = ?", ra, rb, ts(), row.id);
    notify(row.passenger_a_id, 'partner_accepted', { name: firstName(user.id) }, { partnershipId: row.id });
    return one('SELECT * FROM partnerships WHERE id = ?', row.id);
  });
  generateDue({ onlyId: p.recurring_a_id });
  generateDue({ onlyId: p.recurring_b_id });
  autoMatchPartnerships();
  return view(one('SELECT * FROM partnerships WHERE id = ?', id), user.id);
}

export function declinePartner(user, id) {
  return tx(() => {
    const row = one('SELECT * FROM partnerships WHERE id = ?', id);
    if (!row) throw notFound('Invitation');
    if (row.passenger_b_id !== user.id) throw forbidden('NOT_YOURS', 'Only the invited passenger can decline.');
    if (row.status !== 'proposed') throw conflict('NOT_PENDING', 'This invitation is no longer waiting.');
    run("UPDATE partnerships SET status = 'declined', responded_at = ? WHERE id = ?", ts(), row.id);
    notify(row.passenger_a_id, 'partner_declined', { name: firstName(user.id) }, { partnershipId: row.id });
    return { ok: true };
  });
}

/** Either partner stops riding together (or withdraws an invitation). Repeating bookings stay. */
export function endPartner(user, id) {
  return tx(() => {
    const row = one('SELECT * FROM partnerships WHERE id = ?', id);
    if (!row) throw notFound('Partnership');
    if (![row.passenger_a_id, row.passenger_b_id].includes(user.id)) throw forbidden('NOT_YOURS', 'This is not your partnership.');
    if (!['proposed', 'active'].includes(row.status)) throw conflict('NOT_ACTIVE', 'This has already ended.');
    run("UPDATE partnerships SET status = 'ended', ended_at = ? WHERE id = ?", ts(), row.id);
    const other = row.passenger_a_id === user.id ? row.passenger_b_id : row.passenger_a_id;
    if (row.status === 'active') notify(other, 'partner_ended', { name: firstName(user.id) }, { partnershipId: row.id });
    return { ok: true };
  });
}

/**
 * Minute job (and right after an acceptance): for each active partnership, both partners' open
 * trips on the same day — the way there with the way there, the way back with the way back — are
 * matched directly. A pair that no longer fits (paused, different time, wallet too low) is skipped.
 */
export function autoMatchPartnerships() {
  let matched = 0;
  for (const p of all("SELECT * FROM partnerships WHERE status = 'active'")) {
    const mine = (rid) => all("SELECT * FROM ride_requests WHERE recurring_id = ? AND status = 'open' ORDER BY travel_date", rid);
    const as = mine(p.recurring_a_id);
    const bs = mine(p.recurring_b_id);
    for (const a of as) {
      const b = bs.find((x) => x.travel_date === a.travel_date && !!x.return_of === !!a.return_of && x.status === 'open');
      if (!b) continue;
      try {
        if (matchPartnersDirectly(a, b, p.id)) { matched++; b.status = 'matched'; }
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        for (const pid of [a.passenger_id, b.passenger_id]) notify(pid, 'partner_match_failed', { date: a.travel_date, reason: e.code }, { partnershipId: p.id });
      }
    }
  }
  return matched;
}
