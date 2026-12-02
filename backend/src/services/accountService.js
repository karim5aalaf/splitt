import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { all, one, run, tx } from '../db/index.js';
import { toEgp } from '../domain/fare.js';
import { now } from '../lib/clock.js';
import { removeDocumentFile } from '../lib/documentFiles.js';
import { badRequest, conflict, forbidden } from '../lib/errors.js';
import { profileView, signToken } from './authService.js';
import { notify } from './notificationService.js';
import { consumeCode, phoneField, sendCode } from './phoneCodeService.js';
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

// ---------- password and phone number, while signed in ----------

const newPasswordField = z.string().min(8, 'Password must be at least 8 characters.').max(128);

/** 403, not 401: a wrong password here must not sign the app out. */
function checkPassword(user, password) {
  if (!bcrypt.compareSync(password ?? '', user.password_hash)) throw forbidden('WRONG_PASSWORD', 'That password is not correct.');
}

/**
 * New password, with the current one. Every other phone is signed out; this one gets a new
 * sign-in so it stays signed in.
 */
export function changePassword(user, raw) {
  const { currentPassword, newPassword } = z.object({ currentPassword: z.string().min(1).max(128), newPassword: newPasswordField }).parse(raw);
  checkPassword(user, currentPassword);
  if (bcrypt.compareSync(newPassword, user.password_hash)) throw badRequest('SAME_PASSWORD', 'Choose a password different from your current one.');
  run('UPDATE users SET password_hash = ?, token_version = token_version + 1, failed_logins = 0, locked_until = NULL WHERE id = ?',
    bcrypt.hashSync(newPassword, 10), user.id);
  notify(user.id, 'password_changed', {});
  const fresh = one('SELECT * FROM users WHERE id = ?', user.id);
  return { token: signToken(fresh), user: profileView(fresh) };
}

const phoneChangeSchema = z.object({ phone: phoneField, password: z.string().min(1).max(128) });

/** New phone number, step 1: the password is right and the number is free → an SMS code goes to the new number. */
export async function requestPhoneChange(user, raw, meta = {}) {
  const { phone, password } = phoneChangeSchema.parse(raw);
  checkPassword(user, password);
  if (phone === user.phone) throw badRequest('SAME_PHONE', 'This is already your phone number.');
  // "register" codes prove a number that has no account yet (and refuse one that has).
  return sendCode(phone, 'register', { ip: meta.ip, lang: user.language });
}

/** Step 2: the code from the SMS (and the password again) → the account uses the new number from now on. */
export function confirmPhoneChange(user, raw) {
  const { phone, password, code } = phoneChangeSchema.extend({ code: z.string().trim().min(4).max(8) }).parse(raw);
  checkPassword(user, password);
  consumeCode(phone, 'register', code);
  tx(() => {
    if (one('SELECT 1 FROM users WHERE phone = ? AND id <> ?', phone, user.id)) throw conflict('PHONE_TAKEN', 'This phone number is already registered.');
    run('UPDATE users SET phone = ?, phone_verified_at = ? WHERE id = ?', phone, now().toISOString(), user.id);
    notify(user.id, 'phone_changed', { last: phone.slice(-3) });
  });
  return profileView(one('SELECT * FROM users WHERE id = ?', user.id));
}
