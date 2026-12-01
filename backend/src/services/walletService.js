import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { PLATFORM_FEE_PIASTERS, toEgp } from '../domain/fare.js';
import { now } from '../lib/clock.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify } from './notificationService.js';
import { getProvider } from './paymentProviders.js';

const ts = () => now().toISOString();

/**
 * Wallet & in-app payments.
 *
 * Passengers choose cash or wallet. A wallet payer's 50% share is HELD when the pair is formed,
 * RELEASED if the ride is cancelled or expires, and CAPTURED when it completes. At completion the
 * driver's wallet is credited with the wallet-paid shares and the fixed EGP 5 fee is deducted
 * from that credit automatically. Cash payers pay the driver in person.
 *
 * No-show rule (owner decision, see Terms §12): the present passenger either pays the full fare
 * and travels alone or the trip is cancelled at no cost to them. The absent passenger gets a
 * warning the first time and is charged their 50% share from the second no-show on.
 */

export const balanceOf = (userId) => one('SELECT COALESCE(SUM(amount),0) AS b FROM wallet_transactions WHERE user_id = ?', userId).b;

function entry(userId, rideId, kind, amount, reference = null) {
  run('INSERT INTO wallet_transactions (user_id, ride_id, kind, amount, reference, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    userId, rideId, kind, amount, reference, ts());
}

/** Blocks booking while a passenger owes money (e.g. a no-show charge on a cash account). */
export function assertNoDebt(userId) {
  if (balanceOf(userId) < 0) {
    throw forbidden('OUTSTANDING_BALANCE', `Please settle your outstanding balance of EGP ${toEgp(-balanceOf(userId))} before booking.`);
  }
}

/** Wallet payers must be able to cover their share when they agree to a pair. */
export function assertCanPay(userId, sharePiasters) {
  assertNoDebt(userId);
  const u = one('SELECT payment_method FROM users WHERE id = ?', userId);
  if (u.payment_method === 'wallet' && balanceOf(userId) < sharePiasters) {
    throw conflict('INSUFFICIENT_BALANCE',
      `Your wallet balance is EGP ${toEgp(balanceOf(userId))}. Top up at least EGP ${toEgp(sharePiasters)} or switch to cash.`);
  }
}

/**
 * Called inside the match transaction: holds each wallet payer's share. Returns payment method per passenger.
 * @param shares { [passengerId]: piasters } (half the shared fare plus that passenger's own extras)
 */
export function holdShares(rideId, shares) {
  const methods = {};
  for (const [key, sharePiasters] of Object.entries(shares)) {
    const pid = Number(key);
    const { payment_method: m } = one('SELECT payment_method FROM users WHERE id = ?', pid);
    methods[pid] = m;
    if (m === 'wallet') {
      if (balanceOf(pid) < sharePiasters) throw conflict('INSUFFICIENT_BALANCE', 'A passenger no longer has enough wallet balance for this ride.');
      entry(pid, rideId, 'hold', -sharePiasters);
    }
  }
  return methods;
}

/**
 * Money still reserved for a ride (holds minus releases), unless the ride was already paid
 * (captured). A reservation can be replaced when a pickup changes, so this sums every entry.
 */
function openHold(rideId, userId) {
  if (one("SELECT 1 FROM wallet_transactions WHERE ride_id = ? AND user_id = ? AND kind = 'capture'", rideId, userId)) return 0;
  return 0 - one(`SELECT COALESCE(SUM(amount),0) AS n FROM wallet_transactions WHERE ride_id = ? AND user_id = ?
                     AND (kind IN ('hold','release') OR (kind = 'adjustment' AND reference = ?))`, rideId, userId, HOLD_CHANGE).n;
}

/** Refunds every un-captured hold on a cancelled/expired ride. */
export function releaseHolds(rideId) {
  for (const { user_id: uid } of all("SELECT DISTINCT user_id FROM wallet_transactions WHERE ride_id = ? AND kind = 'hold'", rideId)) {
    releaseHold(rideId, uid);
  }
}

/** Refunds one passenger's un-captured hold on a ride. */
export function releaseHold(rideId, userId) {
  const held = openHold(rideId, userId);
  if (held > 0) entry(userId, rideId, 'release', held);
}

const HOLD_CHANGE = 'reservation updated';

/**
 * A wallet payer's share changed (pickup switched): the reservation is raised or lowered to the
 * new amount with one adjustment (the ledger allows one hold and one release per ride).
 */
export function rehold(rideId, userId, newAmount) {
  const diff = newAmount - openHold(rideId, userId);
  if (diff === 0) return;
  if (diff > 0 && balanceOf(userId) < diff) {
    throw conflict('INSUFFICIENT_BALANCE', `This change needs EGP ${toEgp(diff)} more in your wallet. Top up first or switch to cash.`);
  }
  entry(userId, rideId, 'adjustment', -diff, HOLD_CHANGE);
}

/**
 * No-show fee (owner rule: charged from the 2nd no-show). A wallet payer's reserved share is
 * captured; a cash payer gets a negative balance that blocks booking until settled. The amount
 * is credited to the driver (or kept by the platform, see config.noShowChargeRecipient).
 */
export function chargeNoShow(ride, seat, driverId) {
  if (seat.payment_method === 'wallet') entry(seat.passenger_id, ride.id, 'capture', 0, 'no-show fee');
  else entry(seat.passenger_id, ride.id, 'no_show_charge', -seat.fare_share, 'no-show fee');
  if (config.noShowChargeRecipient === 'driver') entry(driverId, ride.id, 'ride_earning', seat.fare_share, 'no-show fee from passenger');
}

/** A wallet passenger who travels alone reserves the absent partner's half too. */
export function holdExtraShare(userId, rideId, amount) {
  if (balanceOf(userId) < amount) {
    throw conflict('INSUFFICIENT_BALANCE', `You need EGP ${toEgp(amount)} more in your wallet to pay the full fare, or choose to pay cash.`);
  }
  entry(userId, rideId, 'adjustment', -amount, 'solo trip: full fare reserved');
}

/**
 * Settles a completed ride. Returns how the platform fee was collected.
 * Only passengers who boarded pay here (no-show fees were handled when the no-show was marked).
 * seats: [{ passenger_id, fare_share, payment_method, board_status }]
 */
export function settleRide(ride, seats) {
  let driverCredit = 0;
  for (const s of seats) {
    if (s.board_status !== 'boarded') continue;
    if (s.payment_method === 'wallet') {
      entry(s.passenger_id, ride.id, 'capture', 0, 'hold captured');
      driverCredit += s.fare_share;
    }
    // cash + boarded: paid to the driver in person.
  }
  if (driverCredit > 0) entry(ride.driver_id, ride.id, 'ride_earning', driverCredit, 'in-app fares');
  const feeFromWallet = driverCredit >= PLATFORM_FEE_PIASTERS;
  if (feeFromWallet) entry(ride.driver_id, ride.id, 'platform_fee', -PLATFORM_FEE_PIASTERS, 'fixed fee deducted in app');
  return { feeFromWallet };
}

const REFERENCE_LABELS = {
  'reservation updated': 'Reservation updated', 'driver bonus': 'Splitt bonus', 'late fee': 'Late fee',
  'driver late: paid to you': 'Driver lateness pay', 'late arrival paid to passenger': 'Late arrival paid to passenger',
  'strike fine': 'Strike fine', 'driver no-show: paid to you': 'Driver no-show compensation', 'strike fine refunded': 'Fine refunded', 'no-show fee refunded': 'No-show fee refunded',
  'no-show fee from passenger': 'No-show fee from a passenger', 'solo trip: full fare reserved': 'Full fare reserved (travelling alone)',
};

const KIND_LABELS = {
  topup: 'Top-up', hold: 'Ride share reserved', release: 'Reservation released', capture: 'Ride paid',
  no_show_charge: 'No-show charge', ride_earning: 'Ride earnings', platform_fee: 'Splitt fee', payout: 'Payout', adjustment: 'Adjustment',
};

export function walletView(user) {
  const tx = all('SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY id DESC LIMIT 100', user.id);
  return {
    currency: 'EGP',
    balance: toEgp(balanceOf(user.id)),
    paymentMethod: user.payment_method,
    provider: config.paymentProvider,
    sandbox: config.paymentProvider === 'sandbox',
    transactions: tx.filter((t) => t.amount !== 0 || t.kind === 'capture').map((t) => ({
      id: t.id, kind: t.kind, label: REFERENCE_LABELS[t.reference] ?? KIND_LABELS[t.kind], amount: toEgp(t.amount), rideId: t.ride_id, createdAt: t.created_at,
      // A ride paid from the wallet moves no money (it was reserved at booking): show what the reservation paid.
      ...(t.kind === 'capture' && t.ride_id ? { paidFromReservation: toEgp(-(one(
        'SELECT COALESCE(SUM(amount), 0) AS n FROM wallet_transactions WHERE user_id = ? AND ride_id = ? AND id < ?', user.id, t.ride_id, t.id).n)) } : {}),
    })),
  };
}

const topUpSchema = z.object({ amount: z.coerce.number().positive().max(config.maxTopUpEgp) });

export function topUp(user, raw) {
  if (user.role !== 'passenger') throw forbidden('PASSENGERS_ONLY', 'Only passengers can top up a wallet.');
  const { amount } = topUpSchema.parse(raw);
  const piasters = Math.round(amount * 100);
  if (piasters < 100) throw badRequest('MIN_TOPUP', 'The minimum top-up is EGP 1.');
  const provider = getProvider();
  return tx(() => {
    const info = run('INSERT INTO payment_intents (user_id, amount, provider, created_at) VALUES (?, ?, ?, ?)', user.id, piasters, provider.name, ts());
    const intentId = Number(info.lastInsertRowid);
    const r = provider.createTopUp({ intentId, amountPiasters: piasters, user });
    run('UPDATE payment_intents SET provider_ref = ?, checkout_url = ?, status = ? WHERE id = ?',
      r.providerRef, r.checkoutUrl ?? null, r.status === 'succeeded' ? 'succeeded' : 'pending', intentId);
    if (r.status === 'succeeded') completeTopUp(intentId);
    return { intentId, status: r.status, checkoutUrl: r.checkoutUrl ?? null, wallet: walletView(one('SELECT * FROM users WHERE id = ?', user.id)) };
  });
}

/** Credits a successful top-up exactly once (also the entry point for gateway webhooks). */
export function completeTopUp(intentId) {
  const i = one('SELECT * FROM payment_intents WHERE id = ?', intentId);
  if (!i || i.completed_at) return;
  run("UPDATE payment_intents SET status = 'succeeded', completed_at = ? WHERE id = ?", ts(), intentId);
  entry(i.user_id, null, 'topup', i.amount, `intent ${intentId}`);
  notify(i.user_id, 'wallet_topup', { amount: toEgp(i.amount) }, { intentId });
}

export function setPaymentMethod(user, method) {
  if (!['cash', 'wallet'].includes(method)) throw badRequest('INVALID_METHOD', 'Choose cash or wallet.');
  if (user.role !== 'passenger') throw forbidden('PASSENGERS_ONLY', 'Only passengers choose a payment method.');
  // Cash-only launch (PAYMENT_PROVIDER=disabled): nobody can switch to the wallet.
  if (method === 'wallet' && config.paymentProvider === 'disabled') {
    throw badRequest('PAYMENTS_UNAVAILABLE', 'Online payments are not available yet. Please pay cash.');
  }
  run('UPDATE users SET payment_method = ? WHERE id = ?', method, user.id);
}

/**
 * Admin: a passenger paid what they owe (e.g. a no-show charge) in cash to Splitt. Needed for a
 * cash-only launch, where there is no online top-up to settle a negative balance.
 */
export function settleDebtInCash(userId) {
  return tx(() => {
    const u = one("SELECT id FROM users WHERE id = ? AND role = 'passenger'", userId);
    if (!u) throw notFound('Passenger');
    const b = balanceOf(userId);
    if (b >= 0) throw conflict('NOTHING_OWED', 'This passenger does not owe anything.');
    entry(userId, null, 'adjustment', -b, 'cash payment received by Splitt');
    return { userId, settled: toEgp(-b), balance: toEgp(balanceOf(userId)) };
  });
}

/** Admin: pays out a driver's positive wallet balance (bank transfer happens outside the app). */
export function payoutDriver(driverId) {
  return tx(() => {
    const b = balanceOf(driverId);
    if (b <= 0) throw conflict('NOTHING_TO_PAY', 'This driver has no balance to pay out.');
    entry(driverId, null, 'payout', -b, 'admin payout');
    notify(driverId, 'wallet_payout', { amount: toEgp(b) });
    return { paid: toEgp(b) };
  });
}

export function driverBalances() {
  return all(`SELECT u.id, u.full_name, COALESCE(SUM(w.amount),0) AS balance FROM users u
              JOIN wallet_transactions w ON w.user_id = u.id WHERE u.role = 'driver' GROUP BY u.id HAVING balance <> 0 ORDER BY balance DESC`)
    .map((r) => ({ driverId: r.id, name: r.full_name, balance: toEgp(r.balance) }));
}
