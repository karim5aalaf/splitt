// Launch hardening: SMS codes, password reset, lockout, admin 2FA, headers/CORS, encrypted
// identity documents, push token clean-up, production safety checks, backups, cash-only mode.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import { config } from '../src/config.js';
import { productionProblems } from '../src/lib/productionCheck.js';
import { backupNow } from '../src/services/backupService.js';
import { sendPush, setPushFetch } from '../src/services/notificationService.js';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TODAY_NOON } from './helpers.js';
import { SEED_PASSWORD } from '../src/db/seed.js';

after(() => { setNow(null); setPushFetch(null); });
afterEach(() => { config.corsOrigins = []; config.paymentProvider = 'sandbox'; });

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const later = (seconds) => setNow(new Date(new Date(TODAY_NOON).getTime() + seconds * 1000).toISOString());
const NEW_PHONE = '01234567890';
const newPassenger = (extra = {}) => ({
  role: 'passenger', fullName: 'Laila Mohamed Hassan', phone: NEW_PHONE, password: 'secret123', gender: 'female',
  dateOfBirth: '2004-02-20', nationalId: '30402202134541', acceptTerms: true, homeAreaId: ids.area('Al Hosary'), ...extra,
});

describe('sign-up needs an SMS code', () => {
  let api;
  beforeEach(() => { api = freshApp({ phoneVerification: true }); });

  it('refuses registration without a verified phone, accepts it with one', async () => {
    let r = await api.post('/auth/register').send(newPassenger());
    assert.equal(r.body.error.code, 'PHONE_NOT_VERIFIED');

    const sent = await api.post('/auth/phone-code').send({ phone: NEW_PHONE, purpose: 'register' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.match(sent.body.devCode, /^\d{6}$/, 'development provider returns the code so it can be tested');
    const stored = sql.one('SELECT code_hash FROM phone_codes WHERE phone = ?', NEW_PHONE);
    assert.notEqual(stored.code_hash, sent.body.devCode, 'only a hash is stored');

    const wrong = sent.body.devCode === '000000' ? '111111' : '000000';
    r = await api.post('/auth/phone-code/verify').send({ phone: NEW_PHONE, code: wrong });
    assert.equal(r.body.error.code, 'CODE_INVALID');
    assert.equal(r.body.error.details.attemptsLeft, 4);

    const ok = await api.post('/auth/phone-code/verify').send({ phone: NEW_PHONE, code: sent.body.devCode });
    assert.equal(ok.status, 200);
    // The proof only works for the number it was issued for.
    r = await api.post('/auth/register').send(newPassenger({ phone: '01299999999', phoneVerificationToken: ok.body.verificationToken }));
    assert.equal(r.body.error.code, 'PHONE_NOT_VERIFIED');
    r = await api.post('/auth/register').send(newPassenger({ phoneVerificationToken: ok.body.verificationToken }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.user.phoneVerified, true);
    // A used code can't be used again.
    assert.equal((await api.post('/auth/phone-code/verify').send({ phone: NEW_PHONE, code: sent.body.devCode })).body.error.code, 'CODE_INVALID');
  });

  it('limits codes: registered number, resend wait, hourly cap, expiry, wrong attempts', async () => {
    assert.equal((await api.post('/auth/phone-code').send({ phone: PHONES.ahmed, purpose: 'register' })).body.error.code, 'PHONE_TAKEN');

    const first = await api.post('/auth/phone-code').send({ phone: NEW_PHONE, purpose: 'register' });
    assert.equal(first.status, 200);
    const again = await api.post('/auth/phone-code').send({ phone: NEW_PHONE, purpose: 'register' });
    assert.equal(again.status, 429);
    assert.equal(again.body.error.code, 'CODE_RECENTLY_SENT');

    later(11 * 60); // past the 10-minute validity
    assert.equal((await api.post('/auth/phone-code/verify').send({ phone: NEW_PHONE, code: first.body.devCode })).body.error.code, 'CODE_EXPIRED');

    // 5 codes per hour per number.
    let last;
    for (let i = 1; i <= 4; i++) { later(11 * 60 + i * 61); last = await api.post('/auth/phone-code').send({ phone: NEW_PHONE, purpose: 'register' }); assert.equal(last.status, 200); }
    later(11 * 60 + 5 * 61);
    assert.equal((await api.post('/auth/phone-code').send({ phone: NEW_PHONE, purpose: 'register' })).body.error.code, 'TOO_MANY_CODES');

    // 5 wrong attempts burn the code, even the right one fails afterwards.
    const wrong = last.body.devCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) assert.equal((await api.post('/auth/phone-code/verify').send({ phone: NEW_PHONE, code: wrong })).body.error.code, 'CODE_INVALID');
    assert.equal((await api.post('/auth/phone-code/verify').send({ phone: NEW_PHONE, code: wrong })).body.error.code, 'TOO_MANY_ATTEMPTS');
    assert.equal((await api.post('/auth/phone-code/verify').send({ phone: NEW_PHONE, code: last.body.devCode })).body.error.code, 'TOO_MANY_ATTEMPTS');
  });
});

describe('forgot password and account lockout', () => {
  let api;
  beforeEach(() => { api = freshApp(); });

  it('does not reveal unknown numbers', async () => {
    const r = await api.post('/auth/phone-code').send({ phone: '01277777777', purpose: 'reset' });
    assert.equal(r.status, 200);
    assert.equal(r.body.sent, true);
    assert.equal(r.body.devCode, undefined, 'nothing was sent');
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM phone_codes').n, 0);
  });

  it('resets the password with an SMS code and signs out every other device', async () => {
    const oldToken = (await api.post('/auth/login').send({ phone: PHONES.ahmed, password: SEED_PASSWORD })).body.token;
    const sent = await api.post('/auth/phone-code').send({ phone: PHONES.ahmed, purpose: 'reset' });
    assert.match(sent.body.devCode, /^\d{6}$/);
    assert.equal((await api.post('/auth/reset-password').send({ phone: PHONES.ahmed, code: sent.body.devCode, newPassword: 'short' })).status, 400);
    const r = await api.post('/auth/reset-password').send({ phone: PHONES.ahmed, code: sent.body.devCode, newPassword: 'NewPassw0rd!' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.token);
    assert.equal((await as(api, oldToken).get('/me')).status, 401, 'old sessions end');
    assert.equal((await as(api, r.body.token).get('/me')).status, 200);
    assert.equal((await api.post('/auth/login').send({ phone: PHONES.ahmed, password: SEED_PASSWORD })).status, 401);
    assert.equal((await api.post('/auth/login').send({ phone: PHONES.ahmed, password: 'NewPassw0rd!' })).status, 200);
  });

  it('locks an account after 5 wrong passwords for 15 minutes', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await api.post('/auth/login').send({ phone: PHONES.omar, password: 'wrong-pass' })).status, 401);
    const locked = await api.post('/auth/login').send({ phone: PHONES.omar, password: SEED_PASSWORD });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, 'ACCOUNT_LOCKED');
    later(16 * 60);
    assert.equal((await api.post('/auth/login').send({ phone: PHONES.omar, password: SEED_PASSWORD })).status, 200);
    assert.equal(sql.one('SELECT failed_logins AS f, locked_until AS l FROM users WHERE phone = ?', PHONES.omar).f, 0);
  });

  it('caps sign-in attempts per network', async () => {
    let last;
    for (let i = 0; i < config.login.maxPerIpPer15Min + 1; i++) {
      last = await api.post('/auth/login').send({ phone: `0128${String(i).padStart(7, '0')}`, password: 'whatever' });
    }
    assert.equal(last.status, 429);
    assert.equal(last.body.error.code, 'TOO_MANY_ATTEMPTS');
  });
});

describe('admin sign-in with an SMS code', () => {
  it('asks for a code after the password, then signs in', async () => {
    const api = freshApp({ adminTwoFactor: true });
    const step1 = await api.post('/auth/login').send({ phone: PHONES.admin, password: SEED_PASSWORD });
    assert.equal(step1.status, 200);
    assert.equal(step1.body.twoFactorRequired, true);
    assert.equal(step1.body.token, undefined);
    const bad = await api.post('/auth/login').send({ phone: PHONES.admin, password: SEED_PASSWORD, code: step1.body.devCode === '000000' ? '111111' : '000000' });
    assert.equal(bad.body.error.code, 'CODE_INVALID');
    const step2 = await api.post('/auth/login').send({ phone: PHONES.admin, password: SEED_PASSWORD, code: step1.body.devCode });
    assert.equal(step2.status, 200);
    assert.ok(step2.body.token);
    // Passengers are not asked.
    assert.ok((await api.post('/auth/login').send({ phone: PHONES.ahmed, password: SEED_PASSWORD })).body.token);
  });
});

describe('headers, CORS and encrypted identity documents', () => {
  it('sends security headers and hides the framework', async () => {
    const r = await freshApp().get('/health');
    assert.equal(r.status, 200);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['x-frame-options'], 'DENY');
    assert.equal(r.headers['x-powered-by'], undefined);
  });

  it('only allows the configured websites', async () => {
    config.corsOrigins = ['https://app.splitt.example'];
    const api = freshApp();
    assert.equal((await api.get('/meta').set('Origin', 'https://app.splitt.example')).headers['access-control-allow-origin'], 'https://app.splitt.example');
    assert.equal((await api.get('/meta').set('Origin', 'https://evil.example')).headers['access-control-allow-origin'], undefined);
  });

  it('stores documents encrypted, checks real file type and removes replaced files', async () => {
    const api = freshApp();
    const t = await tokens(api);
    const salma = ids.user(PHONES.salma);
    const up = await as(api, t.salma).post('/me/documents/national_id_front').attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const first = sql.one("SELECT file_name FROM user_documents WHERE user_id = ? AND doc_type = 'national_id_front'", salma).file_name;
    const onDisk = fs.readFileSync(path.join(config.uploadDir, first));
    assert.equal(onDisk.subarray(0, 5).toString(), 'SPLT1');
    assert.ok(!onDisk.includes(PNG.subarray(0, 8)), 'no readable image on disk');
    const back = await as(api, t.admin).get(`/admin/users/${salma}/documents/national_id_front`).buffer(true).parse((res, cb) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(back.status, 200);
    assert.ok(Buffer.compare(back.body, PNG) === 0, 'admin sees the original');
    assert.equal(back.headers['cache-control'], 'no-store');

    // A text file pretending to be an image is refused.
    const fake = await as(api, t.salma).post('/me/documents/national_id_back').attach('file', Buffer.from('not really a picture'), { filename: 'id.png', contentType: 'image/png' });
    assert.equal(fake.body.error.code, 'INVALID_FILE');

    await new Promise((r) => setTimeout(r, 5));
    await as(api, t.salma).post('/me/documents/national_id_front').attach('file', PNG, { filename: 'id2.png', contentType: 'image/png' });
    assert.equal(fs.existsSync(path.join(config.uploadDir, first)), false, 'the replaced file is deleted');
  });
});

describe('push notifications, backups, production checks, cash-only', () => {
  it('drops push tokens that Expo says are no longer registered', async () => {
    const api = freshApp();
    const t = await tokens(api);
    await as(api, t.ahmed).post('/me/push-token').send({ token: 'ExponentPushToken[good]' });
    await as(api, t.ahmed).post('/me/push-token').send({ token: 'ExponentPushToken[gone]' });
    assert.equal((await as(api, t.ahmed).post('/me/push-token').send({ token: 'not-a-token' })).status, 400);
    const sent = [];
    setPushFetch(async (_url, init) => {
      const msgs = JSON.parse(init.body);
      sent.push(...msgs);
      return { ok: true, json: async () => ({ data: msgs.map((m) => (m.to.includes('gone') ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok', id: 'x' })) }) };
    });
    await sendPush(ids.user(PHONES.ahmed), 'Hi', 'Body', { rideId: 1 });
    assert.equal(sent.length, 2);
    assert.equal(sent[0].channelId, 'default');
    assert.deepEqual(sql.one('SELECT json_group_array(token) AS t FROM push_tokens WHERE user_id = ?', ids.user(PHONES.ahmed)).t, '["ExponentPushToken[good]"]');
    // Signing out removes this device.
    await as(api, t.ahmed).post('/me/push-token/remove').send({ token: 'ExponentPushToken[good]' });
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM push_tokens').n, 0);
  });

  it('writes database backups and keeps only the newest ones', () => {
    freshApp();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitt-backup-'));
    const keep = config.backupKeep;
    config.backupKeep = 2;
    try {
      for (let i = 0; i < 3; i++) backupNow(dir);
      const files = fs.readdirSync(dir);
      assert.ok(files.length <= 2 && files.length >= 1, files.join(','));
      assert.ok(fs.statSync(path.join(dir, files[0])).size > 1000);
    } finally {
      config.backupKeep = keep;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses unsafe settings in production', () => {
    const saved = { isProduction: config.isProduction, smsProvider: config.smsProvider };
    config.isProduction = true;
    try {
      const problems = productionProblems().join('\n');
      for (const k of ['JWT_SECRET', 'FILE_ENCRYPTION_KEY', 'SMS_PROVIDER', 'PAYMENT_PROVIDER', 'CORS_ORIGINS', 'ALERT_WEBHOOK_URL']) assert.match(problems, new RegExp(k));
    } finally {
      Object.assign(config, saved);
    }
    assert.deepEqual(productionProblems(), [], 'development is not blocked');
  });

  it('cash-only mode: no wallet top-ups and the wallet cannot be chosen', async () => {
    const api = freshApp();
    const t = await tokens(api);
    config.paymentProvider = 'disabled';
    assert.equal((await as(api, t.ahmed).patch('/me').send({ paymentMethod: 'wallet' })).body.error.code, 'PAYMENTS_UNAVAILABLE');
    assert.equal((await as(api, t.ahmed).post('/wallet/topups').send({ amount: 100 })).body.error.code, 'PAYMENTS_UNAVAILABLE');
    assert.equal((await api.get('/auth/settings')).body.paymentsEnabled, false);

    // A no-show charge can still be settled: the passenger pays cash, the admin records it.
    const ahmed = ids.user(PHONES.ahmed);
    sql.run("INSERT INTO wallet_transactions (user_id, kind, amount, reference, created_at) VALUES (?, 'no_show_charge', -3000, 'no-show fee', '2026-03-11T09:00:00Z')", ahmed);
    assert.equal((await as(api, t.ahmed).get('/me')).body.walletBalance, -30);
    assert.equal((await as(api, t.ahmed).post('/passenger/requests').send({})).status, 403, 'debt blocks booking');
    const s = await as(api, t.admin).post(`/admin/users/${ahmed}/settle-debt`);
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.settled, 30);
    assert.equal((await as(api, t.ahmed).get('/me')).body.walletBalance, 0);
    assert.equal((await as(api, t.admin).post(`/admin/users/${ahmed}/settle-debt`)).body.error.code, 'NOTHING_OWED');
    assert.equal((await as(api, t.ahmed).post(`/admin/users/${ahmed}/settle-debt`)).status, 403, 'admins only');
  });
});
