import { config } from '../config.js';
import { AppError } from '../lib/errors.js';

/** Egyptian mobile 01XXXXXXXXX → international +201XXXXXXXXX. */
export const toE164 = (phone) => `+20${phone.slice(1)}`;

/**
 * SMS providers. Add a local Egyptian gateway the same way: an object with `send(phone, text)`
 * that throws when the message was not accepted, then set SMS_PROVIDER to its name.
 */
const providers = {
  // Development only: the message is printed in the server log. Refused in production.
  console: {
    async send(phone, text) {
      if (!process.env.NODE_TEST_CONTEXT) console.log(`[SMS → ${phone}] ${text}`);
    },
  },
  twilio: {
    async send(phone, text) {
      const { accountSid, authToken, from } = config.twilio;
      if (!accountSid || !authToken || !from) throw new Error('Twilio is not configured (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM).');
      const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: toE164(phone), From: from, Body: text }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Twilio ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    },
  },
};

let override = null;
/** Tests can capture messages instead of sending them. */
export function setSmsSender(fn) { override = fn; }

export async function sendSms(phone, text) {
  const provider = providers[config.smsProvider];
  if (!override && !provider) throw new AppError(500, 'SMS_NOT_CONFIGURED', `Unknown SMS provider "${config.smsProvider}".`);
  try {
    await (override ?? provider.send)(phone, text);
  } catch (e) {
    console.error('[sms] sending failed:', e.message);
    throw new AppError(502, 'SMS_FAILED', 'We could not send the SMS right now. Please try again in a minute.');
  }
}
