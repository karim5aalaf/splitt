import { haversineKm, round2 } from '../lib/geo.js';

/** Key for the undirected area-link set. */
export const linkKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

/** D8: two areas are compatible if they are the same area or an admin has linked them. */
export function areasCompatible(areaA, areaB, linkSet) {
  return areaA === areaB || linkSet.has(linkKey(areaA, areaB));
}

/** A passenger's position: their optional approximate location, otherwise their area's centre. */
export function passengerPoint(p, areasById) {
  if (p.lat != null && p.lng != null) return { lat: p.lat, lng: p.lng };
  const area = areasById.get(p.areaId);
  if (!area) throw new Error(`Unknown area ${p.areaId}`);
  return { lat: area.center_lat, lng: area.center_lng };
}

/**
 * Cost of meeting at a checkpoint — the same formula is used with kilometres (offline) and with
 * real road drive times (seconds):
 *
 *   detour(p) = way to the checkpoint + shared ride to the destination − going straight there
 *   cost      = Σ detour(p) + 0.5 × (difference between the two detours)
 *
 * i.e. the least extra travel for the pair, shared fairly. Checkpoints "on the way" to the
 * destination win; checkpoints behind a passenger (away from the destination) lose.
 * Without `direct`, detours fall back to the plain trip lengths.
 */
export function meetingCost(legs, toDestination, direct = null) {
  // Each passenger's detour = (to the checkpoint + checkpoint → destination) − going straight there.
  // Fairness compares detours, not pickup legs: someone who simply lives further away is not
  // treated unfairly by a longer leg, but nobody should be sent backwards for the other's sake.
  const detours = legs.map((leg, i) => Math.max(0, leg + toDestination - (direct?.[i] ?? 0)));
  const sum = detours.reduce((s, x) => s + x, 0);
  const imbalance = detours.length > 1 ? Math.max(...detours) - Math.min(...detours) : 0;
  return sum + 0.5 * imbalance;
}

/**
 * Automatic checkpoint selection (brief section 5, decision D9).
 *
 * 1. Identify each passenger's area (and exact pickup position when known).
 * 2. Check that the areas are compatible (same area or linked). Otherwise → no checkpoint.
 * 3. Candidates = active checkpoints located in the passengers' areas.
 * 4. Drop candidates further than maxKm from any passenger (keeps distant people apart).
 * 5. Choose the candidate with the lowest meetingCost (total trip of both + fairness),
 *    ties broken by lowest id (deterministic).
 *
 * Works for one passenger (the "proposed" checkpoint shown on a fresh request) or two.
 *
 * @returns {{checkpoint: object|null, distancesKm?: number[], reason?: string, candidatesConsidered: number}}
 */
export function selectCheckpoint({ passengers, areasById, linkSet, checkpoints, destination, maxKm }) {
  if (passengers.length < 1 || passengers.length > 2) throw new Error('Checkpoint selection needs one or two passengers.');

  if (passengers.length === 2 && !areasCompatible(passengers[0].areaId, passengers[1].areaId, linkSet)) {
    return { checkpoint: null, reason: 'AREAS_NOT_COMPATIBLE', candidatesConsidered: 0 };
  }

  const areaIds = new Set(passengers.map((p) => p.areaId));
  const points = passengers.map((p) => passengerPoint(p, areasById));
  const candidates = checkpoints.filter((c) => c.is_active && areaIds.has(c.area_id));
  if (candidates.length === 0) return { checkpoint: null, reason: 'NO_CHECKPOINT_IN_AREA', candidatesConsidered: 0 };

  const scored = [];
  for (const c of candidates) {
    const distances = points.map((pt) => haversineKm(pt, c));
    if (Math.max(...distances) > maxKm) continue;
    const toDest = destination ? haversineKm(c, destination) : 0;
    const direct = destination ? points.map((pt) => haversineKm(pt, destination)) : null;
    scored.push({ c, distances, cost: meetingCost(distances, toDest, direct) });
  }
  if (scored.length === 0) {
    return { checkpoint: null, reason: 'NO_CHECKPOINT_WITHIN_REACH', candidatesConsidered: candidates.length };
  }

  const EPS = 1e-9;
  scored.sort((x, y) => (Math.abs(x.cost - y.cost) > EPS ? x.cost - y.cost : x.c.id - y.c.id));
  const best = scored[0];
  return {
    checkpoint: best.c,
    distancesKm: best.distances.map(round2),
    candidatesConsidered: candidates.length,
  };
}
