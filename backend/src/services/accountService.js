import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { all, one, run, tx } from '../db/index.js';
import { toEgp } from '../domain/fare.js';
import { now } from '../lib/clock.js';
import { removeDocumentFile } from '../lib/documentFiles.js';
import { conflict, forbidden } from '../lib/errors.js';
import { endPartner } from './partnerService.js';
import { cancelRequest } from './passengerService.js';
import { balanceOf } from './walletService.js';

const ACTIVE_RIDE = "('awaiting_driver','driver_assigned','driver_arrived','in_progress')";

/**
 * What stops an account from being deleted right now (an upcoming ride, money in the wallet),
 * so the app can explain it before the person types their password.
 */
export function deletionBlockers(user) {
  const blockers = [];
  if (user.role === 'passenger') {
    const ride = one(`SELECT r.id FROM ride_requests q JOIN shared_rides r ON r.id = q.shared_ride_id
                      WHERE q.passenger_id = ? AND q.status = 'matched' AND r.status IN ${ACTIVE_RIDE} ORDER BY r.departure_at LIMIT 1`, user.id);
    if (ride) blockers.push({ code: 'HAS_UPCOMING_RIDE', rideId: ride.id });
  }
  if (user.role === 'driver') {
    const ride = one(`SELECT id FROM shared_rides WHERE driver_id = ? AND status IN ('driver_assigned','driver_arrived','in_progress')
                      ORDER BY departure_at LIMIT 1`, user.id);
    if (ride) blockers.push({ code: 'HAS_UPCOMING_RIDE', rideId: ride.id });
  }
  const balance = balanceOf(user.id);
  if (balance > 0) blockers.push({ code: 'WALLET_NOT_EMPTY', amount: toEgp(balance) });
  if (balance < 0) blockers.push({ code: 'OUTSTANDING_BALANCE', amount: toEgp(-balance) });
  return blockers;
}

const BLOCKER_MESSAGES = {
  HAS_UPCOMING_RIDE: (b) => `You have an upcoming ride (#${b.rideId}). Cancel it or finish it first, then delete your account.`,
  WALLET_NOT_EMPTY: (b) => `Your Splitt wallet still has EGP ${b.amount}. Ask Splitt support to pay it out first.`,
  OUTSTANDING_BALANCE: (b) => `You owe EGP ${b.amount}. Please settle it first.`,
};

/**
 * Deletes the person's account (Apple / Google requirement; Law 151/2020 right to deletion).
 * Their name, phone, email, national ID, licence and plate are removed and their ID photos are
 * deleted at once. Ride, payment and acceptance records stay, without those details, as the
 * Privacy Policy says (tax and legal obligations, disputes). Open bookings are cancelled first.
 * The same phone number and national ID can sign up again later.
 */
export function deleteAccount(user, raw) {
  const { password } = z.object({ password: z.string().min(1).max(128) }).parse(raw);
  if (user.role === 'admin') throw forbidden('ADMIN_ACCOUNT', 'Admin accounts are removed by another admin.');
  // 403, not 401: a wrong password here must not sign the app out.
  if (!bcrypt.compareSync(password, user.password_hash)) throw forbidden('WRONG_PASSWORD', 'That password is not correct.');
  const [blocker] = deletionBlockers(user);
  if (blocker) throw conflict(blocker.code, BLOCKER_MESSAGES[blocker.code](blocker), blocker);

  const files = [];
  tx(() => {
    // Bookings still waiting for a partner close normally (anyone who asked to join is told).
    for (const r of all("SELECT id FROM ride_requests WHERE passenger_id = ? AND status = 'open'", user.id)) cancelRequest(user, r.id);
    for (const p of all("SELECT id FROM partnerships WHERE (passenger_a_id = ? OR passenger_b_id = ?) AND status IN ('proposed','active')", user.id, user.id)) {
      endPartner(user, p.id);
    }
    run('UPDATE recurring_bookings SET is_active = 0 WHERE passenger_id = ?', user.id);
    run('UPDATE trip_shares SET revoked_at = COALESCE(revoked_at, ?) WHERE passenger_id = ?', now().toISOString(), user.id);
    run("UPDATE driver_changes SET status = 'cancelled' WHERE driver_id = ? AND status = 'pending'", user.id);

    files.push(...all('SELECT file_name FROM user_documents WHERE user_id = ?', user.id).map((d) => d.file_name));
    files.push(...all('SELECT file_name FROM driver_changes WHERE driver_id = ?', user.id).map((d) => d.file_name));
    run('DELETE FROM user_documents WHERE user_id = ?', user.id);
    run('DELETE FROM push_tokens WHERE user_id = ?', user.id);
    run('DELETE FROM notifications WHERE user_id = ?', user.id);
    run('DELETE FROM phone_codes WHERE phone = ?', user.phone);
    run('DELETE FROM driver_service_areas WHERE driver_id = ?', user.id);

    const gone = `deleted-${user.id}`;
    run(
      `UPDATE users SET full_name = 'Deleted user', phone = ?, email = NULL, national_id = ?, password_hash = ?,
              date_of_birth = '1900-01-01', is_active = 0, token_version = token_version + 1, deleted_at = ?
       WHERE id = ?`,
      gone, gone, bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 4), now().toISOString(), user.id,
    );
    run('UPDATE driver_profiles SET license_number = ?, plate_number = ? WHERE user_id = ?', gone, gone, user.id);
    run("UPDATE passenger_profiles SET saved_home_lat = NULL, saved_home_lng = NULL, saved_home_address = NULL WHERE user_id = ?", user.id);
  });
  for (const f of files) removeDocumentFile(f);
  return { ok: true };
}
