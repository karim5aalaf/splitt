import { extraDistanceCharge } from './fare.js';

/**
 * Pickup cases (owner decisions, Phase 3). Each passenger chooses the free meeting point or a
 * paid home pickup. The pair's meeting checkpoint C is always worked out; it is the baseline that
 * home charges are measured against.
 *
 *   1. checkpoint + checkpoint: one stop at C.
 *   2. checkpoint + home: the checkpoint passenger first (at C, or at another meeting point of
 *      their own choice that keeps the route short: a "spot"), then the home passenger.
 *      Home extra = (C → home → destination) − (C → destination).
 *   3. home + home: the order with the shorter route; the extra route compared with meeting at C
 *      is shared in proportion to how far each home is from C.
 *
 * A home pickup costs the extra km × the per-km price, rounded up to EGP 5, and at least EGP 5.
 * D is the first drop-off (a second drop-off is charged separately, see dropoffs.js).
 */

export const HOME_PICKUP_MIN_PIASTERS = 500;

export const homePickupCharge = (km, tariff) => Math.max(HOME_PICKUP_MIN_PIASTERS, extraDistanceCharge(Math.max(0, km), tariff));

/**
 * @param p.passengers [{ mode: 'checkpoint'|'home'|'spot', point?: {lat,lng} }] (home address, or the chosen spot)
 * @param p.checkpoint the pair's meeting checkpoint {lat,lng}
 * @param p.dest the first drop-off {lat,lng}
 * @param dist (a, b) => { km, min } road distance and drive time
 * @returns {{
 *   stops: { passengers: number[], kind: 'checkpoint'|'home'|'spot', point: {lat,lng}, offsetMin: number }[],
 *   homeKm: number[], homeFares: number[], routeKm: number, routeMin: number,
 * }}  offsetMin = minutes after the first pickup (driving + a stop at each earlier pickup)
 */
export function planPickups({ passengers, checkpoint: C, dest: D, tariff, stopMinutes = 3 }, dist) {
  const modes = passengers.map((p) => p.mode ?? 'checkpoint');
  const homes = modes.map((m, i) => (m === 'home' ? i : -1)).filter((i) => i >= 0);
  const homeKm = [0, 0];
  let order; // [{ passengers, kind, point }]

  if (homes.length === 0) {
    order = [{ passengers: [0, 1], kind: 'checkpoint', point: C }];
  } else if (homes.length === 1) {
    const h = homes[0];
    const x = 1 - h;
    const H = passengers[h].point;
    const spot = modes[x] === 'spot' && passengers[x].point ? passengers[x].point : null;
    order = [
      { passengers: [x], kind: spot ? 'spot' : 'checkpoint', point: spot ?? C },
      { passengers: [h], kind: 'home', point: H },
    ];
    homeKm[h] = Math.max(0, dist(C, H).km + dist(H, D).km - dist(C, D).km);
  } else {
    const [H0, H1] = [passengers[0].point, passengers[1].point];
    const via01 = dist(H0, H1).km + dist(H1, D).km;
    const via10 = dist(H1, H0).km + dist(H0, D).km;
    const first = via10 < via01 ? 1 : 0;
    const second = 1 - first;
    order = [
      { passengers: [first], kind: 'home', point: passengers[first].point },
      { passengers: [second], kind: 'home', point: passengers[second].point },
    ];
    const extra = Math.max(0, Math.min(via01, via10) - dist(C, D).km);
    const w = [dist(H0, C).km, dist(H1, C).km];
    const sum = w[0] + w[1];
    homeKm[0] = sum > 0 ? (extra * w[0]) / sum : extra / 2;
    homeKm[1] = sum > 0 ? (extra * w[1]) / sum : extra / 2;
  }

  // Route from the first pickup to the first drop-off, and when each later pickup happens.
  let routeKm = 0;
  let routeMin = 0;
  const stops = order.map((s, i) => {
    if (i > 0) {
      const leg = dist(order[i - 1].point, s.point);
      routeKm += leg.km;
      routeMin += leg.min;
    }
    return { ...s, offsetMin: i === 0 ? 0 : routeMin + i * stopMinutes };
  });
  const last = dist(order[order.length - 1].point, D);
  routeKm += last.km;
  routeMin += last.min;

  const homeFares = modes.map((m, i) => (m === 'home' ? homePickupCharge(homeKm[i], tariff) : 0));
  return { stops, homeKm: homeKm.map((k) => Math.round(k * 100) / 100), homeFares, routeKm: Math.round(routeKm * 100) / 100, routeMin };
}

/**
 * Case 2: the checkpoint passenger may wait at another meeting point, free, if it keeps the
 * route about as short: (spot → home → D) is at most `toleranceKm` longer than (C → home → D).
 */
export function spotAllowed({ C, S, H, D }, dist, toleranceKm) {
  return dist(S, H).km + dist(H, D).km <= dist(C, H).km + dist(H, D).km + toleranceKm;
}
