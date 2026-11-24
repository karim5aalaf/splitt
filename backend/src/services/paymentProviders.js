import crypto from 'node:crypto';
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';

/**
 * Payment gateway adapters for wallet top-ups.
 *
 * Interface:
 *   createTopUp({ intentId, amountPiasters, user }) → { status: 'succeeded' | 'pending', providerRef, checkoutUrl? }
 *   verifyWebhook(req) → { intentId, succeeded }   (gateways that confirm asynchronously)
 *
 * Only the sandbox adapter is implemented. It confirms instantly and must never be enabled in
 * production. A real gateway (Paymob, Fawry, Kashier, …) is added by implementing the same
 * interface with the merchant's API keys and pointing PAYMENT_PROVIDER at it; the wallet
 * ledger, holds, captures and refunds do not change.
 */
const sandbox = {
  name: 'sandbox',
  createTopUp: ({ intentId }) => ({ status: 'succeeded', providerRef: `sbx_${intentId}_${crypto.randomBytes(4).toString('hex')}` }),
  verifyWebhook: () => { throw new AppError(400, 'NO_WEBHOOK', 'The sandbox provider has no webhooks.'); },
};

// PAYMENT_PROVIDER=disabled → cash-only launch: no top-ups, wallet cannot be chosen.
const PROVIDERS = { sandbox };

export function getProvider() {
  const p = PROVIDERS[config.paymentProvider];
  if (!p) throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payments are not available right now. Please pay cash.');
  return p;
}
