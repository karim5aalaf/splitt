import { config } from '../config.js';

/**
 * With NODE_ENV=production the server refuses to start on settings that are only safe on a
 * developer's computer. Returns the list of problems (empty = fine).
 */
export function productionProblems() {
  if (!config.isProduction) return [];
  const p = [];
  if (!process.env.JWT_SECRET || config.jwtSecret.length < 32) p.push('JWT_SECRET must be set to a random string of at least 32 characters.');
  const key = config.fileEncryptionKey ? Buffer.from(config.fileEncryptionKey, 'base64') : null;
  if (!key || key.length !== 32) p.push('FILE_ENCRYPTION_KEY must be set (32 bytes, base64) — run: npm run gen-key');
  if (config.smsProvider === 'console') p.push('SMS_PROVIDER is "console" (codes only printed in the log). Configure a real SMS provider.');
  if (!config.requirePhoneVerification) p.push('REQUIRE_PHONE_VERIFICATION must not be false.');
  if (config.paymentProvider === 'sandbox') p.push('PAYMENT_PROVIDER is "sandbox" (fake top-ups). Use a real provider or "disabled" for cash-only.');
  if (config.relaxTripTimeGates) p.push('Demo mode (--demo / RELAX_TRIP_TIME_GATES) is on.');
  if (config.corsOrigins.length === 0) p.push('CORS_ORIGINS must list the web addresses allowed to call the API (e.g. https://app.splitt.example).');
  if (!config.adminTwoFactor) p.push('ADMIN_2FA must not be false.');
  if (!config.alertWebhookUrl) p.push('ALERT_WEBHOOK_URL is not set — nobody would hear about errors.');
  return p;
}
