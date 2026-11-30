/**
 * Fare rules (brief section 8). All amounts are INTEGER piasters (EGP 1 = 100 pt).
 *
 *   passenger share  = total / 2          (no passenger service fee)
 *   platform fee     = EGP 5, fixed        (charged to the driver, per COMPLETED ride)
 *   driver net       = total − EGP 5
 *
 * The fee is a constant on purpose: it is not read from settings and is never a percentage.
 */
export const PLATFORM_FEE_PIASTERS = 500;
export const PASSENGERS_PER_RIDE = 2;
export const PASSENGER_SERVICE_FEE_PIASTERS = 0;

export const DEFAULT_TARIFF = Object.freeze({
  baseFare: 2500, // EGP 25
  perKm: 600, // EGP 6 per road km (owner decision, launch tariff)
  minFare: 6000, // EGP 60
  roundTo: 500, // totals are rounded UP to the nearest EGP 5
});

/** Validates a tariff so that every total it produces is splittable and covers the fee. */
export function validateTariff(t) {
  const ints = ['baseFare', 'perKm', 'minFare', 'roundTo'];
  for (const k of ints) {
    if (!Number.isInteger(t[k]) || t[k] < 0) throw new Error(`Tariff ${k} must be a non-negative integer (piasters).`);
  }
  if (t.roundTo < 100 || t.roundTo % 100 !== 0) throw new Error('Tariff roundTo must be a whole number of pounds.');
  if (t.minFare <= PLATFORM_FEE_PIASTERS) throw new Error('Minimum fare must be greater than the EGP 5 platform fee.');
  return t;
}

/** Total ride fare for a road distance. Always a whole number of pounds, so it splits exactly in two. */
export function estimateTotalFare(roadKm, tariff = DEFAULT_TARIFF) {
  if (!(roadKm >= 0)) throw new Error('Distance must be a non-negative number.');
  const raw = Math.max(tariff.minFare, tariff.baseFare + Math.ceil(roadKm * tariff.perKm));
  return Math.ceil(raw / tariff.roundTo) * tariff.roundTo;
}

/** Splits a total ride fare according to the business model. */
export function splitFare(totalPiasters) {
  if (!Number.isInteger(totalPiasters)) throw new Error('Fare must be an integer number of piasters.');
  if (totalPiasters <= PLATFORM_FEE_PIASTERS) throw new Error('Fare must exceed the EGP 5 platform fee.');
  if (totalPiasters % PASSENGERS_PER_RIDE !== 0) throw new Error('Fare must split evenly between two passengers.');
  return {
    total: totalPiasters,
    perPassenger: totalPiasters / PASSENGERS_PER_RIDE,
    passengerServiceFee: PASSENGER_SERVICE_FEE_PIASTERS,
    platformFee: PLATFORM_FEE_PIASTERS,
    driverNet: totalPiasters - PLATFORM_FEE_PIASTERS,
  };
}

/** Converts piasters to an EGP number for API responses (e.g. 25050 → 250.5). */
export const toEgp = (piasters) => (piasters == null ? null : piasters / 100);

/** API shape used by both passenger and driver screens, so they always show identical numbers. */
export function fareView(totalPiasters) {
  const s = splitFare(totalPiasters);
  return {
    currency: 'EGP',
    total: toEgp(s.total),
    perPassenger: toEgp(s.perPassenger),
    passengerServiceFee: toEgp(s.passengerServiceFee),
    platformFee: toEgp(s.platformFee),
    driverNet: toEgp(s.driverNet),
  };
}
