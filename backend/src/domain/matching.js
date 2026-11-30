import { badRequest, conflict } from '../lib/errors.js';
import { minutesOfDay } from '../lib/clock.js';

/** Minutes between two HH:MM slots. */
export const slotGap = (a, b) => Math.abs(minutesOfDay(a) - minutesOfDay(b));

/**
 * Time compatibility. The shared ride arrives at the TARGET's (posted) arrival time. By default the
 * joining passenger must want exactly that slot; if they opted into flexible time (±15 / ±30 min),
 * the target's time may be within their window. The target sees the time before accepting.
 */
export const timeCompatible = (requester, target) => slotGap(requester.arrival_time, target.arrival_time) <= (requester.flex_minutes ?? 0);

/** Women-only: if either request asks for it, both passengers must be female. */
export function genderCompatible(requester, target, requesterGender, targetGender) {
  if (!requester.women_only && !target.women_only) return true;
  return requesterGender === 'female' && targetGender === 'female';
}

/**
 * Passenger matching conditions (brief section 4 + phase 2 options). Pure checks on two ride
 * requests: same or nearby destination (checked by the caller with coordinates), same date, compatible departure time, two different passengers,
 * both still open, and the women-only preference respected.
 * Geography (area compatibility + checkpoint) is checked by the checkpoint selector.
 */
export function assertPairCompatible(requester, target, genders = {}, { destinationsNearby = false } = {}) {
  if (requester.passenger_id === target.passenger_id) {
    throw badRequest('SELF_MATCH', 'You cannot join your own ride request.');
  }
  if (target.status !== 'open') throw conflict('TARGET_NOT_OPEN', 'This ride request is no longer available.');
  if (requester.status !== 'open') throw conflict('REQUEST_NOT_OPEN', 'Your ride request is no longer open for matching.');
  if (requester.destination_id !== target.destination_id && !destinationsNearby) {
    throw badRequest('DESTINATION_MISMATCH', 'Both passengers must be going to the same place, or to places close to each other.');
  }
  if (requester.travel_date !== target.travel_date) {
    throw badRequest('DATE_MISMATCH', 'Both passengers must travel on the same date.');
  }
  if (!timeCompatible(requester, target)) {
    throw badRequest('TIME_MISMATCH', requester.flex_minutes
      ? `This ride arrives at ${target.arrival_time}, outside your ±${requester.flex_minutes} min flexibility.`
      : 'Both passengers must have the same arrival time. Turn on flexible time to match nearby times.');
  }
  if (genders.requester && genders.target && !genderCompatible(requester, target, genders.requester, genders.target)) {
    throw badRequest('WOMEN_ONLY', 'This is a women-only ride.');
  }
}

/** Human-readable explanations for checkpoint-selection failures. */
export const GEO_REASON_MESSAGES = {
  AREAS_NOT_COMPATIBLE: 'You are in different areas with no shared meeting checkpoint, so you cannot be matched.',
  NO_CHECKPOINT_IN_AREA: 'There is no active meeting checkpoint in your area yet.',
  NO_CHECKPOINT_WITHIN_REACH: 'No meeting checkpoint is close enough to both passengers.',
};
