import { extraDistanceCharge } from './fare.js';

/**
 * Two drop-offs (owner decision, Phase 2). Two passengers whose destinations are close (within
 * config.nearbyDestinationKm) share the car from the meeting point to the FIRST drop-off; the
 * passenger dropped second then rides on alone.
 *
 *   order        = the shortest route: the destination nearer to the meeting point is first
 *   shared fare  = fare for meeting point → first drop-off, split 50/50
 *   second extra = (first drop-off → second drop-off) − freeKm, at the per-km price,
 *                  rounded up to EGP 5 (nothing when that leg is within the free km)
 *
 * @param legs { toA, toB, between }: each { km, min } (road distance and drive time)
 *             A = passenger 0's destination, B = passenger 1's destination
 * @returns {{ first: 0|1, second: 0|1, sharedKm, sharedMin, secondLegKm, secondLegMin, extras: [number, number] }}
 */
export function planDropoffs(legs, freeKm, tariff) {
  const viaAFirst = legs.toA.km + legs.between.km;
  const viaBFirst = legs.toB.km + legs.between.km;
  const first = viaBFirst < viaAFirst ? 1 : 0; // ties: the posted request's passenger first
  const second = 1 - first;
  const shared = first === 0 ? legs.toA : legs.toB;
  const extras = [0, 0];
  extras[second] = extraDistanceCharge(Math.max(0, legs.between.km - freeKm), tariff);
  return {
    first,
    second,
    sharedKm: shared.km,
    sharedMin: shared.min,
    secondLegKm: legs.between.km,
    secondLegMin: legs.between.min,
    extras,
  };
}
