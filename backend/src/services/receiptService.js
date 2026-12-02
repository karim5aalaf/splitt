import { all, one } from '../db/index.js';
import { toEgp } from '../domain/fare.js';
import { cairoClock } from '../domain/schedule.js';
import { conflict, forbidden } from '../lib/errors.js';
import { round2 } from '../lib/geo.js';
import { getRideOr404 } from './rideService.js';

/**
 * Receipt of a completed trip.
 *  - Passenger: what they paid and why (half the fare, their own extras, any late fee), how they
 *    paid, and any money paid to them because the driver was late. Splitt charges passengers no fee.
 *  - Driver: a trip statement: what each passenger paid, no-show fees, bonus, the fixed Splitt fee
 *    and lateness paid to passengers, and what the driver keeps.
 * Lines carry a `key` (the app shows it in the person's language) and an amount in EGP.
 */
export function rideReceipt(user, rideId) {
  const ride = getRideOr404(rideId);
  const isDriver = ride.driver_id === user.id;
  const seat = one('SELECT * FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, user.id);
  if (!isDriver && !seat) throw forbidden('NOT_YOUR_RIDE', 'This is not your ride.');
  if (ride.status !== 'completed' || (seat && seat.board_status !== 'boarded')) {
    throw conflict('NO_RECEIPT', 'A receipt is available once you have completed the trip.');
  }
  const driver = one(`SELECT u.full_name, p.vehicle_make, p.vehicle_model, p.vehicle_color, p.plate_number
                      FROM users u JOIN driver_profiles p ON p.user_id = u.id WHERE u.id = ?`, ride.driver_id);
  const secondLeg = one('SELECT second_leg_km FROM match_requests WHERE id = ?', ride.match_request_id)?.second_leg_km ?? 0;
  const common = {
    rideId: ride.id,
    travelDate: ride.travel_date,
    startedAt: ride.started_at,
    completedAt: ride.completed_at,
    distanceKm: round2((ride.distance_km ?? 0) + secondLeg),
    driver: { name: driver.full_name, vehicle: `${driver.vehicle_color} ${driver.vehicle_make} ${driver.vehicle_model}`, plateNumber: driver.plate_number },
    currency: 'EGP',
  };

  if (seat) {
    const cp = seat.pickup_mode === 'home' ? null
      : one('SELECT name FROM checkpoints WHERE id = ?', seat.pickup_checkpoint_id ?? ride.checkpoint_id);
    const dest = one('SELECT name FROM destinations WHERE id = ?', seat.destination_id ?? ride.destination_id);
    const extra = seat.extra_fare ?? 0;
    const home = seat.home_fare ?? 0;
    const late = seat.late_fee ?? 0;
    const base = seat.fare_share - extra - late;
    // Travelling alone after the partner's no-show: the whole shared fare.
    const solo = base >= ride.total_fare;
    const lines = [
      { key: solo ? 'full_fare' : 'half_fare', amount: toEgp(base) },
      home ? { key: 'home_pickup', amount: toEgp(home) } : null,
      extra - home > 0 ? { key: 'extra_dropoff', amount: toEgp(extra - home) } : null,
      late ? { key: 'late_fee', amount: toEgp(late) } : null,
      { key: 'service_fee', amount: 0 },
    ].filter(Boolean);
    return {
      ...common,
      kind: 'passenger',
      number: `SPL-${ride.id}-${user.id}`,
      passengerName: user.full_name,
      pickup: { kind: seat.pickup_mode === 'home' ? 'home' : 'checkpoint', name: cp?.name ?? seat.pickup_address ?? null, time: cairoClock(seat.pickup_at ?? ride.departure_at) },
      destination: dest.name,
      lines,
      total: toEgp(seat.fare_share),
      paymentMethod: seat.payment_method,
      // Paid into the wallet because the driver came late (not part of the fare).
      lateCompensation: toEgp(seat.driver_late_comp ?? 0),
    };
  }

  const seats = all('SELECT s.*, u.full_name FROM ride_seats s JOIN users u ON u.id = s.passenger_id WHERE s.ride_id = ? ORDER BY s.pickup_order, s.passenger_id', ride.id);
  const first = (n) => String(n).split(' ')[0];
  const lines = [];
  for (const s of seats) {
    if (s.board_status === 'boarded') lines.push({ key: 'passenger_paid', name: first(s.full_name), method: s.payment_method, amount: toEgp(s.fare_share) });
    if (s.board_status === 'no_show' && s.no_show_fee) lines.push({ key: 'no_show_fee', name: first(s.full_name), amount: toEgp(s.no_show_fee) });
  }
  if (ride.driver_bonus) lines.push({ key: 'bonus', amount: toEgp(ride.driver_bonus) });
  lines.push({ key: 'splitt_fee', amount: -toEgp(ride.platform_fee) });
  const comp = seats.reduce((sum, s) => sum + (s.driver_late_comp ?? 0), 0);
  if (comp) lines.push({ key: 'late_comp_paid', amount: -toEgp(comp) });
  const cash = seats.filter((s) => s.board_status === 'boarded' && s.payment_method !== 'wallet').reduce((sum, s) => sum + s.fare_share, 0);
  return {
    ...common,
    kind: 'driver',
    number: `SPL-${ride.id}-D`,
    pickupTime: cairoClock(ride.departure_at),
    lines,
    total: round2(lines.reduce((sum, l) => sum + l.amount, 0)),
    cashCollected: toEgp(cash),
    feeStatus: one('SELECT status FROM platform_fees WHERE ride_id = ?', ride.id)?.status ?? null,
  };
}
