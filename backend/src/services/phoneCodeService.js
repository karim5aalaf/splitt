import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import { one, run, tx } from '../db/index.js';
import { now } from '../lib/clock.js';
import { AppError, badRequest, conflict } from '../lib/errors.js';
import { createLimiter } from '../lib/rateLimit.js';
import { sendSms } from './smsService.js';

/**
 * One-time SMS codes:
 *  - register: prove you own the phone number before an account is created;
 *  - reset:    "Forgot password";
 *  - login:    second step of an admin sign-in.
 * Only a keyed hash of each code is stored. Codes expire, allow a few attempts, can be resent
 * after a short wait and are capped per phone and per IP address (SMS costs money).
 */
export const phoneField = z.string().trim().regex(/^01[0125]\d{8}$/, 'Enter an Egyptian mobile number like 01012345678.');
const codeField = z.string().trim().regex(/^\d{4,8}$/, 'Enter the code from the SMS.');

const ipLimiter = createLimiter({ windowMs: 3_600_000, max: config.phoneCode.maxPerIpPerHour });

const hashCode = (phone, purpose, code) =>
  crypto.createHmac('sha256', config.jwtSecret).update(`${phone}:${purpose}:${code}`).digest('hex');

const MESSAGES = {
  en: (code, min) => `Splitt code: ${code}. Valid for ${min} minutes. Never share it with anyone, even Splitt staff.`,
  ar: (code, min) => `كود Splitt: ${code}. صالح لمدة ${min} دقائق. لا تشاركه مع أي شخص، حتى موظفي Splitt.`,
};

const devOnly = (code) => (config.smsProvider === 'console' && !config.isProduction ? { devCode: code } : {});

/** Sends a new code. For reset/login of an unknown number nothing is sent, but the answer looks the same. */
export async function sendCode(phone, purpose, { ip = 'unknown', lang = 'en' } = {}) {
  const pc = config.phoneCode;
  if (!ipLimiter.hit(ip)) {
    throw new AppError(429, 'TOO_MANY_CODES', 'Too many code requests from this network. Try again later.', { retryAfterSeconds: ipLimiter.retryAfter(ip) });
  }
  const user = one('SELECT id, language FROM users WHERE phone = ?', phone);
  if (purpose === 'register' && user) throw conflict('PHONE_TAKEN', 'This phone number is already registered.');
  const reply = { sent: true, expiresInSeconds: pc.ttlMinutes * 60, resendInSeconds: pc.resendSeconds };
  if (purpose !== 'register' && !user) return reply; // don't reveal which numbers have accounts

  const t = now();
  const last = one('SELECT created_at FROM phone_codes WHERE phone = ? AND purpose = ? ORDER BY id DESC LIMIT 1', phone, purpose);
  if (last) {
    const wait = pc.resendSeconds - Math.floor((t - new Date(last.created_at)) / 1000);
    if (wait > 0) throw new AppError(429, 'CODE_RECENTLY_SENT', `Please wait ${wait} seconds before asking for a new code.`, { retryAfterSeconds: wait });
  }
  const hourAgo = new Date(t.getTime() - 3_600_000).toISOString();
  if (one('SELECT COUNT(*) AS n FROM phone_codes WHERE phone = ? AND created_at > ?', phone, hourAgo).n >= pc.maxPerHour) {
    throw new AppError(429, 'TOO_MANY_CODES', 'Too many codes for this number. Try again in an hour.');
  }

  const code = String(crypto.randomInt(0, 10 ** pc.length)).padStart(pc.length, '0');
  const id = tx(() => {
    run('UPDATE phone_codes SET consumed_at = ? WHERE phone = ? AND purpose = ? AND consumed_at IS NULL', t.toISOString(), phone, purpose);
    return Number(run(
      'INSERT INTO phone_codes (phone, purpose, code_hash, ip, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      phone, purpose, hashCode(phone, purpose, code), ip, t.toISOString(), new Date(t.getTime() + pc.ttlMinutes * 60_000).toISOString(),
    ).lastInsertRowid);
  });
  const language = user?.language ?? lang;
  try {
    await sendSms(phone, (MESSAGES[language] ?? MESSAGES.en)(code, pc.ttlMinutes));
  } catch (e) {
    run('DELETE FROM phone_codes WHERE id = ?', id); // let the user retry immediately
    throw e;
  }
  return { ...reply, ...devOnly(code) };
}

/**
 * Checks and uses up a code. Must NOT run inside a transaction that may roll back: wrong
 * attempts have to stay counted.
 */
export function consumeCode(phone, purpose, code) {
  const row = one('SELECT * FROM phone_codes WHERE phone = ? AND purpose = ? AND consumed_at IS NULL ORDER BY id DESC LIMIT 1', phone, purpose);
  const invalid = () => badRequest('CODE_INVALID', 'This code is not correct. Check the SMS and try again.');
  if (!row) throw invalid();
  if (row.expires_at <= now().toISOString()) throw badRequest('CODE_EXPIRED', 'This code has expired. Ask for a new one.');
  if (row.attempts >= config.phoneCode.maxAttempts) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Ask for a new one.');
  const ok = crypto.timingSafeEqual(Buffer.from(row.code_hash, 'hex'), Buffer.from(hashCode(phone, purpose, codeField.parse(code)), 'hex'));
  if (!ok) {
    run('UPDATE phone_codes SET attempts = attempts + 1 WHERE id = ?', row.id);
    const left = config.phoneCode.maxAttempts - row.attempts - 1;
    if (left <= 0) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Ask for a new one.');
    throw badRequest('CODE_INVALID', 'This code is not correct. Check the SMS and try again.', { attemptsLeft: left });
  }
  run('UPDATE phone_codes SET consumed_at = ? WHERE id = ?', now().toISOString(), row.id);
}

// ---------- HTTP-facing helpers ----------
const requestSchema = z.object({ phone: phoneField, purpose: z.enum(['register', 'reset']), lang: z.enum(['en', 'ar']).optional() });

export function requestCode(raw, meta = {}) {
  const q = requestSchema.parse(raw);
  return sendCode(q.phone, q.purpose, { ip: meta.ip, lang: q.lang });
}

/** Sign-up step 2: the code is right → a short-lived proof that is sent with the registration. */
export function verifyRegistrationCode(raw) {
  const q = z.object({ phone: phoneField, code: codeField }).parse(raw);
  consumeCode(q.phone, 'register', q.code);
  return { verificationToken: jwt.sign({ ph: q.phone, pv: 'register' }, config.jwtSecret, { expiresIn: '30m' }) };
}

/** Registration accepts only a phone number proven with an SMS code (unless switched off for development). */
export function assertPhoneVerified(phone, token) {
  if (!config.requirePhoneVerification) return false;
  const fail = () => badRequest('PHONE_NOT_VERIFIED', 'Confirm your phone number with the SMS code first.');
  if (!token) throw fail();
  try {
    const p = jwt.verify(token, config.jwtSecret);
    if (p.pv !== 'register' || p.ph !== phone) throw fail();
  } catch {
    throw fail();
  }
  return true;
}
