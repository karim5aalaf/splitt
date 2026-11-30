import request from 'supertest';
import { config } from '../src/config.js';
import { createApp } from '../src/app.js';
import { one, openDb, run } from '../src/db/index.js';
import { seed, SEED_PASSWORD } from '../src/db/seed.js';
import { REQUIRED_DOCS } from '../src/services/authService.js';
import { setNow } from '../src/lib/clock.js';

// Wednesday 2026-03-11, 12:00 Cairo (UTC+2, no DST in March). "Tomorrow" = 2026-03-12.
export const TODAY_NOON = '2026-03-11T10:00:00Z';
export const TODAY = '2026-03-11';
export const TOMORROW = '2026-03-12';

/** Late driver dispatch (rides open to drivers 2 h before pickup) has its own tests (dispatch.test.js). */
export const DRIVER_VISIBLE_MINUTES = 120;

export function freshApp({ at = TODAY_NOON, maps = 'offline', phoneVerification = false, adminTwoFactor = false, lateDispatch = false } = {}) {
  // Tests never touch the internet; map tests inject a fake network with setFetch.
  config.mapsProvider = maps;
  // Most tests exercise other rules, so drivers may see matched rides at once (3-day window).
  config.driverVisibleMinutes = lateDispatch ? DRIVER_VISIBLE_MINUTES : 3 * 24 * 60;
  config.googleMapsApiKey = '';
  // Sign-up SMS codes and admin 2FA have their own tests (security.test.js); elsewhere they're off.
  config.requirePhoneVerification = phoneVerification;
  config.adminTwoFactor = adminTwoFactor;
  config.smsProvider = 'console';
  config.paymentProvider = 'sandbox';
  setNow(at);
  openDb(':memory:');
  seed({ demoRequests: false });
  return request(createApp());
}

export async function login(api, phone) {
  const res = await api.post('/auth/login').send({ phone, password: SEED_PASSWORD });
  if (res.status !== 200) throw new Error(`login failed for ${phone}: ${JSON.stringify(res.body)}`);
  return res.body.token;
}

/** Small helper so tests read like: as(api, token).post('/x').send({...}) */
export function as(api, token) {
  const wrap = (m) => (url) => api[m](url).set('Authorization', `Bearer ${token}`);
  return { get: wrap('get'), post: wrap('post'), patch: wrap('patch'), put: wrap('put') };
}

export const ids = {
  area: (name) => one('SELECT id FROM areas WHERE name = ?', name).id,
  dest: (name) => one('SELECT id FROM destinations WHERE name = ?', name).id,
  user: (phone) => one('SELECT id FROM users WHERE phone = ?', phone).id,
};

export const PHONES = {
  admin: '01000000000',
  ahmed: '01011111111', // male, Al Hosary
  mariam: '01022222222', // female, Al Hosary
  omar: '01033333333', // male, 6th of October – Districts (linked to Al Hosary)
  nour: '01044444444', // female, New Cairo
  youssef: '01055555555', // male, Fifth Settlement
  salma: '01066666666', // female, Al Hosary, PENDING verification
  mahmoud: '01111111111', // driver: Al Hosary, October, Zayed
  hany: '01122222222', // driver: New Cairo, Fifth, Nasr
  tarek: '01133333333', // driver: PENDING
};

export async function tokens(api) {
  const out = {};
  for (const [k, phone] of Object.entries(PHONES)) out[k] = await login(api, phone);
  return out;
}

/** Records the required documents for a user (as if uploaded) so an admin may approve them. */
export function giveDocs(userId) {
  const role = one('SELECT role FROM users WHERE id = ?', userId).role;
  for (const type of REQUIRED_DOCS[role]) {
    run(`INSERT OR IGNORE INTO user_documents (user_id, doc_type, file_name, mime_type, uploaded_at)
         VALUES (?, ?, ?, 'image/png', '2026-03-11T10:00:00Z')`, userId, type, `test-${userId}-${type}.png.enc`);
  }
}

export const sql = { one, run };
export { setNow };
