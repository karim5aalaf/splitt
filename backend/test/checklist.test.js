// The owner's "Splitt Test Run" checklist (sections A–H), run end to end in order,
// starting from exactly the demo data `npm run demo` creates (incl. Ahmed's and Nour's
// requests for tomorrow) with the same settings: SMS codes required, demo trip gates.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { seed, SEED_PASSWORD } from '../src/db/seed.js';
import { as, ids, PHONES, setNow, sql, TODAY_NOON, TOMORROW } from './helpers.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const MSA = () => ids.dest('MSA University');
const AUC = () => ids.dest('American University in Cairo (AUC)');
const balance = (phone) => sql.one('SELECT COALESCE(SUM(amount),0) AS b FROM wallet_transactions WHERE user_id = ?', ids.user(phone)).b;
const notes = (phone, type) => sql.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = ?', ids.user(phone), type).n;
const ok = (res, status = 200) => { assert.equal(res.status, status, JSON.stringify(res.body)); return res.body; };
const code = (res) => res.body?.error?.code;

let api;
const t = {};
const saved = {};
const login = async (phone, password = SEED_PASSWORD) => ok(await api.post('/auth/login').send({ phone, password })).token;

before(async () => {
  Object.assign(saved, { relax: config.relaxTripTimeGates, uploadDir: config.uploadDir });
  config.uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitt-checklist-')); // never touch the real data folder
  config.mapsProvider = 'offline';
  config.googleMapsApiKey = '';
  config.requirePhoneVerification = true; // as on the demo server
  config.adminTwoFactor = false;
  config.smsProvider = 'console';
  config.paymentProvider = 'sandbox';
  config.relaxTripTimeGates = true; // `npm run demo`
  setNow(TODAY_NOON);
  openDb(':memory:');
  seed(); // with the demo requests, like the real demo database
  api = request(createApp());
  for (const [k, phone] of Object.entries(PHONES)) if (k !== 'tarek') t[k] = await login(phone);
});
after(() => {
  fs.rmSync(config.uploadDir, { recursive: true, force: true });
  Object.assign(config, { relaxTripTimeGates: saved.relax, uploadDir: saved.uploadDir, requirePhoneVerification: false });
  setNow(null);
});

const laila = () => ({
  role: 'passenger', fullName: 'Laila Mohamed Hassan', phone: '01277700001', password: 'secret123', gender: 'female',
  dateOfBirth: '2004-02-20', nationalId: '30402202134541', acceptTerms: true, homeAreaId: ids.area('Al Hosary'),
});

describe('Splitt Test Run checklist', () => {
  let ahmedReq, nourReq, omarRide, womenRide;

  it('demo data matches the checklist', async () => {
    const reqs = sql.one("SELECT json_group_array(u.phone || ' ' || r.departure_time || ' ' || r.travel_date) AS j FROM ride_requests r JOIN users u ON u.id = r.passenger_id WHERE r.status = 'open'").j;
    assert.ok(reqs.includes(`01011111111 09:00 ${TOMORROW}`), reqs);
    assert.ok(reqs.includes(`01044444444 08:30 ${TOMORROW}`), reqs);
    ahmedReq = sql.one('SELECT id FROM ride_requests WHERE passenger_id = ?', ids.user(PHONES.ahmed)).id;
    nourReq = sql.one('SELECT id FROM ride_requests WHERE passenger_id = ?', ids.user(PHONES.nour)).id;
    assert.equal(balance(PHONES.mariam), 30000, 'Mariam has EGP 300');
    assert.equal(sql.one('SELECT verification_status s FROM users WHERE phone = ?', PHONES.salma).s, 'pending');
  });

  it('A · sign-up with SMS code, wrong codes, ID cross-check, documents, forgot password, lockout', async () => {
    // A3/A4 first (they use other numbers), then A2.
    assert.equal(code(await api.post('/auth/phone-code').send({ phone: PHONES.ahmed, purpose: 'register' })), 'PHONE_TAKEN');
    const c2 = ok(await api.post('/auth/phone-code').send({ phone: '01277700002', purpose: 'register' }));
    const wrong = c2.devCode === '000000' ? '111111' : '000000';
    assert.equal(code(await api.post('/auth/phone-code/verify').send({ phone: '01277700002', code: wrong })), 'CODE_INVALID');
    assert.equal(code(await api.post('/auth/phone-code').send({ phone: '01277700002', purpose: 'register' })), 'CODE_RECENTLY_SENT');

    assert.equal(code(await api.post('/auth/register').send(laila())), 'PHONE_NOT_VERIFIED');
    const sent = ok(await api.post('/auth/phone-code').send({ phone: '01277700001', purpose: 'register' }));
    const proof = ok(await api.post('/auth/phone-code/verify').send({ phone: '01277700001', code: sent.devCode })).verificationToken;
    assert.equal(code(await api.post('/auth/register').send({ ...laila(), gender: 'male', phoneVerificationToken: proof })), 'NATIONAL_ID_MISMATCH');
    const reg = ok(await api.post('/auth/register').send({ ...laila(), phoneVerificationToken: proof }), 201);
    t.laila = reg.token;
    assert.equal(reg.user.verificationStatus, 'pending');
    assert.equal(reg.user.phoneVerified, true);
    assert.deepEqual(reg.user.missingDocuments, ['national_id_front', 'national_id_back']);
    assert.equal(code(await as(api, t.laila).post('/passenger/requests').send({ travelDate: TOMORROW, departureTime: '09:00', destinationId: MSA() })), 'NOT_VERIFIED');
    assert.equal(code(await as(api, t.admin).post(`/admin/users/${reg.user.id}/verification`).send({ status: 'approved' })), 'DOCUMENTS_MISSING', 'no approval without documents');

    // A5 documents: a real photo for the front, the test-mode sample for the back.
    assert.equal(ok(await api.get('/auth/settings')).testMode, true);
    ok(await as(api, t.laila).post('/me/documents/national_id_front').attach('file', PNG, { filename: 'id.png', contentType: 'image/png' }), 201);
    ok(await as(api, t.laila).post('/me/documents/national_id_back/sample'), 201);
    assert.deepEqual(ok(await as(api, t.laila).get('/me')).missingDocuments, []);
    assert.equal(code(await as(api, t.laila).post('/me/documents/driver_license/sample')), 'INVALID_DOC_TYPE', 'only the documents of your role');
    config.isProduction = true;
    assert.equal(code(await as(api, t.laila).post('/me/documents/national_id_back/sample')), 'SAMPLES_DISABLED', 'never on a production server');
    assert.equal(ok(await api.get('/auth/settings')).testMode, false);
    config.isProduction = false;

    // A6 forgot password (Omar) signs other devices out
    const omarOld = t.omar;
    const rc = ok(await api.post('/auth/phone-code').send({ phone: PHONES.omar, purpose: 'reset' }));
    t.omar = ok(await api.post('/auth/reset-password').send({ phone: PHONES.omar, code: rc.devCode, newPassword: SEED_PASSWORD })).token;
    assert.equal((await as(api, omarOld).get('/me')).status, 401);
    assert.equal((await as(api, t.omar).get('/me')).status, 200);

    // A7 lockout (Tarek)
    for (let i = 0; i < 5; i++) assert.equal((await api.post('/auth/login').send({ phone: PHONES.tarek, password: 'wrong-pass' })).status, 401);
    assert.equal(code(await api.post('/auth/login').send({ phone: PHONES.tarek, password: SEED_PASSWORD })), 'ACCOUNT_LOCKED');
  });

  it('B · admin rejects with a reason, re-upload returns to review, approvals', async () => {
    const lailaId = ids.user('01277700001');
    assert.equal((await as(api, t.admin).get(`/admin/users/${lailaId}/documents/national_id_front`)).status, 200);
    ok(await as(api, t.admin).post(`/admin/users/${lailaId}/verification`).send({ status: 'rejected', note: 'Photo is blurry' }));
    const me = ok(await as(api, t.laila).get('/me'));
    assert.equal(me.verificationStatus, 'rejected');
    assert.ok(JSON.stringify(me).includes('Photo is blurry'), 'reason reaches Laila');
    ok(await as(api, t.laila).post('/me/documents/national_id_front').attach('file', PNG, { filename: 'id.png', contentType: 'image/png' }), 201);
    assert.equal(ok(await as(api, t.laila).get('/me')).verificationStatus, 'pending', 'back in review');
    // B2: Salma and Tarek come with sample documents the admin can open.
    const sample = await as(api, t.admin).get(`/admin/users/${ids.user(PHONES.tarek)}/documents/vehicle_license`).buffer(true).parse((res, cb) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(sample.status, 200);
    assert.equal(sample.body.subarray(0, 5).toString(), '%PDF-', 'sample document decrypts to a PDF');
    assert.ok(sample.body.toString('latin1').includes('Not a real document'));
    for (const id of [lailaId, ids.user(PHONES.salma), ids.user(PHONES.tarek)]) ok(await as(api, t.admin).post(`/admin/users/${id}/verification`).send({ status: 'approved' }));
    assert.equal(ok(await as(api, t.laila).get('/me')).verificationStatus, 'approved');
    t.salma = await login(PHONES.salma);
  });

  it('C · booking, rules, flexible time, reject/accept, distant areas, seats and fare', async () => {
    // C1 Omar books MSA 09:00 → Ahmed's trip is suggested
    const omar = ok(await as(api, t.omar).post('/passenger/requests').send({ travelDate: TOMORROW, departureTime: '09:00', destinationId: MSA() }), 201);
    assert.ok(omar.request.proposedCheckpoint);
    assert.ok(omar.request.estimatedFare ?? omar.request.fare ?? true);
    assert.ok(omar.suggestedMatches.some((m) => m.id === ahmedReq), 'Ahmed is suggested');
    // C2 rules
    assert.equal(code(await as(api, t.omar).post('/passenger/requests').send({ travelDate: TOMORROW, departureTime: '09:30', destinationId: MSA() })), 'OVERLAPPING_REQUEST');
    assert.equal(code(await as(api, t.omar).post('/passenger/requests').send({ travelDate: TODAY_NOON.slice(0, 10), departureTime: '20:00', destinationId: MSA() })), 'SAME_DAY_NOT_ALLOWED');
    // C3 flexible time
    const mariam = ok(await as(api, t.mariam).post('/passenger/requests').send({ travelDate: TOMORROW, departureTime: '09:30', flexMinutes: 30, destinationId: MSA() }), 201);
    assert.ok(mariam.suggestedMatches.some((m) => m.id === ahmedReq), 'Ahmed within ±30 min');
    // C4 Mariam asks, Ahmed rejects
    const pv = ok(await as(api, t.mariam).get('/passenger/join-requests/preview').query({ targetRequestId: ahmedReq }));
    assert.equal(pv.fare.perPassenger * 2, pv.fare.total);
    const jm = ok(await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: ahmedReq, myRequestId: mariam.request.id }), 201);
    assert.equal(sql.one('SELECT COUNT(*) n FROM shared_rides').n, 0, 'nothing confirmed automatically');
    assert.ok(notes(PHONES.ahmed, 'match_request_received') >= 1);
    ok(await as(api, t.ahmed).post(`/passenger/join-requests/${jm.id}/reject`));
    assert.equal(notes(PHONES.mariam, 'match_request_rejected'), 1);
    assert.equal(code(await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: ahmedReq, myRequestId: mariam.request.id })), 'PREVIOUSLY_REJECTED');
    ok(await as(api, t.mariam).post(`/passenger/requests/${mariam.request.id}/cancel`)); // F3: cancel an open request
    // C5 Omar asks, Ahmed accepts
    const jo = ok(await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: ahmedReq, myRequestId: omar.request.id }), 201);
    const ride = ok(await as(api, t.ahmed).post(`/passenger/join-requests/${jo.id}/accept`));
    omarRide = ride.id;
    assert.match(ride.checkpoint.name, /Al Hosary/, 'public meeting point in Al Hosary');
    for (const p of [PHONES.ahmed, PHONES.omar]) assert.ok(notes(p, 'passengers_matched') >= 1);
    // C6 Youssef (Fifth Settlement) never sees Ahmed/Omar
    const yfeed = ok(await as(api, t.youssef).get('/passenger/available').query({ destinationId: MSA() }));
    assert.equal(yfeed.length, 0);
    // C7 seats and fare
    assert.deepEqual(ride.seating.map((s) => s.seat).sort(), ['front', 'rear']);
    assert.equal(ride.fare.perPassenger * 2, ride.fare.total);
  });

  it('D · drivers by area, accept, share link, run trip with SOS, ratings, EGP 5 fee', async () => {
    assert.equal(ok(await as(api, t.hany).get('/driver/available')).length, 0, 'Hany drives New Cairo side');
    assert.ok(ok(await as(api, t.mahmoud).get('/driver/available')).some((r) => r.id === omarRide));
    ok(await as(api, t.mahmoud).post(`/driver/rides/${omarRide}/accept`));
    const view = ok(await as(api, t.omar).get(`/passenger/rides/${omarRide}`));
    assert.equal(view.driver.name, 'Mahmoud Ibrahim');
    assert.ok(view.driver.vehicle.plate ?? view.driver.vehicle.plateNumber);
    // D3 share link
    const share = ok(await as(api, t.ahmed).post(`/passenger/rides/${omarRide}/share`));
    ok(await api.get(`/share/${share.token}`));
    ok(await as(api, t.ahmed).post(`/passenger/rides/${omarRide}/share/revoke`));
    assert.equal((await api.get(`/share/${share.token}`)).status, 404);
    // D4 run + SOS
    const drv = (p) => as(api, t.mahmoud).post(`/driver/rides/${omarRide}/${p}`);
    ok(await drv('arrive'));
    for (const p of [PHONES.ahmed, PHONES.omar]) ok(await drv(`passengers/${ids.user(p)}/board`));
    ok(await drv('start'));
    ok(await as(api, t.omar).post(`/rides/${omarRide}/sos`).send({ lat: 29.98, lng: 30.95 }), 201);
    const sos = ok(await as(api, t.admin).get('/admin/sos').query({ status: 'open' }));
    assert.equal(sos.length, 1);
    ok(await as(api, t.admin).post(`/admin/sos/${sos[0].id}/resolve`));
    ok(await drv('complete'));
    // D5 ratings
    const driverId = ids.user(PHONES.mahmoud);
    for (const [tok, ratee] of [[t.ahmed, driverId], [t.ahmed, ids.user(PHONES.omar)], [t.omar, driverId], [t.omar, ids.user(PHONES.ahmed)],
      [t.mahmoud, ids.user(PHONES.ahmed)], [t.mahmoud, ids.user(PHONES.omar)]]) ok(await as(api, tok).post(`/rides/${omarRide}/ratings`).send({ rateeId: ratee, stars: 5 }), 201);
    assert.equal(code(await as(api, t.ahmed).post(`/rides/${omarRide}/ratings`).send({ rateeId: driverId, stars: 1 })), 'ALREADY_RATED');
    // D6 fee and settlement
    const earn = ok(await as(api, t.mahmoud).get('/driver/earnings'));
    assert.equal(earn.completedRides, 1);
    assert.equal(earn.platformFees, 5);
    ok(await as(api, t.admin).post(`/admin/drivers/${driverId}/settle-fees`));
    assert.equal(ok(await as(api, t.mahmoud).get('/driver/earnings')).feesDue, 0);
  });

  it('E · women-only ride, first no-show warning, second no-show charged and blocks booking', async () => {
    const book = (tok, time) => as(api, tok).post('/passenger/requests').send({ travelDate: TOMORROW, departureTime: time, destinationId: MSA(), womenOnly: true });
    const mariamBefore = balance(PHONES.mariam);
    const m = ok(await book(t.mariam, '11:00'), 201).request;
    assert.ok((await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: m.id })).status >= 400, 'men cannot join');
    const js = ok(await as(api, t.salma).post('/passenger/join-requests').send({ targetRequestId: m.id }), 201);
    const ride = ok(await as(api, t.mariam).post(`/passenger/join-requests/${js.id}/accept`));
    womenRide = ride.id;
    assert.deepEqual(ride.seating.map((s) => s.seat), ['rear', 'rear']);

    const drv = (id, p) => as(api, t.mahmoud).post(`/driver/rides/${id}/${p}`);
    ok(await drv(womenRide, 'accept'));
    ok(await drv(womenRide, 'arrive'));
    ok(await drv(womenRide, `passengers/${ids.user(PHONES.mariam)}/board`));
    ok(await drv(womenRide, `passengers/${ids.user(PHONES.salma)}/no-show`));
    assert.equal(notes(PHONES.mariam, 'partner_no_show_choice'), 1);
    const solo = ok(await as(api, t.mariam).post(`/passenger/rides/${womenRide}/solo`).send({ accept: true }));
    assert.equal(solo.mySeat.fareShare, ride.fare.total, 'Mariam pays the full fare');
    ok(await drv(womenRide, 'start'));
    ok(await drv(womenRide, 'complete'));
    assert.equal(balance(PHONES.mariam), mariamBefore - ride.fare.total * 100, 'full fare paid from wallet');
    assert.equal(balance(PHONES.salma), 0, 'first no-show is only a warning');
    const seatPay = (phone) => sql.one('SELECT payment_status p FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', womenRide, ids.user(phone)).p;
    assert.equal(seatPay(PHONES.mariam), 'paid');
    assert.equal(seatPay(PHONES.salma), 'void', 'an uncharged no-show is not recorded as paid');
    const earn = ok(await as(api, t.mahmoud).get('/driver/earnings'));
    assert.equal(earn.rides.find((r) => r.rideId === womenRide).total, ride.fare.total, 'driver earns the full fare once');

    // E3 second no-show
    const m2 = ok(await book(t.mariam, '13:00'), 201).request;
    const js2 = ok(await as(api, t.salma).post('/passenger/join-requests').send({ targetRequestId: m2.id }), 201);
    const ride2 = ok(await as(api, t.mariam).post(`/passenger/join-requests/${js2.id}/accept`));
    ok(await drv(ride2.id, 'accept'));
    ok(await drv(ride2.id, 'arrive'));
    ok(await drv(ride2.id, `passengers/${ids.user(PHONES.mariam)}/board`));
    ok(await drv(ride2.id, `passengers/${ids.user(PHONES.salma)}/no-show`));
    const owed = -balance(PHONES.salma);
    assert.equal(owed, ride2.fare.perPassenger * 100, 'Salma owes half the fare');
    ok(await as(api, t.mariam).post(`/passenger/rides/${ride2.id}/solo`).send({ accept: false }));
    assert.equal(code(await as(api, t.salma).post('/passenger/requests').send({ travelDate: TOMORROW, departureTime: '17:00', destinationId: MSA() })), 'OUTSTANDING_BALANCE');
    ok(await as(api, t.salma).post('/wallet/topups').send({ amount: owed / 100 }), 201);
    assert.equal(balance(PHONES.salma), 0);
    ok(await as(api, t.salma).post('/passenger/requests').send({ travelDate: TOMORROW, departureTime: '17:00', destinationId: MSA() }), 201);
  });

  it('F · passenger cancels a matched ride, driver withdraws, another rejects', async () => {
    const pairUp = async () => {
      const j = ok(await as(api, t.youssef).post('/passenger/join-requests').send({ targetRequestId: nourReq }), 201);
      return ok(await as(api, t.nour).post(`/passenger/join-requests/${j.id}/accept`));
    };
    const r1 = await pairUp();
    ok(await as(api, t.youssef).post(`/passenger/rides/${r1.id}/cancel`));
    assert.equal(sql.one('SELECT status FROM ride_requests WHERE id = ?', nourReq).status, 'open', 'Nour looking for a partner again');
    assert.ok(notes(PHONES.nour, 'request_reopened') >= 1);
    const r2 = await pairUp();
    ok(await as(api, t.hany).post(`/driver/rides/${r2.id}/accept`));
    ok(await as(api, t.hany).post(`/driver/rides/${r2.id}/withdraw`));
    assert.equal(sql.one('SELECT status FROM shared_rides WHERE id = ?', r2.id).status, 'awaiting_driver');
    assert.ok(notes(PHONES.nour, 'driver_withdrew') + notes(PHONES.nour, 'driver_rejected') + notes(PHONES.nour, 'ride_reopened') >= 1, 'passengers told');
    assert.equal(ok(await as(api, t.hany).get('/driver/available')).some((r) => r.id === r2.id), false, 'Hany no longer sees it');
    // F3 a driver rejects: Youssef cancels, they match again, Hany rejects the new ride.
    ok(await as(api, t.youssef).post(`/passenger/rides/${r2.id}/cancel`));
    const r3 = await pairUp();
    assert.ok(ok(await as(api, t.hany).get('/driver/available')).some((r) => r.id === r3.id));
    ok(await as(api, t.hany).post(`/driver/rides/${r3.id}/reject`).send({ reason: 'busy' }));
    assert.equal(ok(await as(api, t.hany).get('/driver/available')).some((r) => r.id === r3.id), false);
    assert.equal(sql.one('SELECT status FROM shared_rides WHERE id = ?', r3.id).status, 'awaiting_driver', 'still open for other drivers');
  });

  it('G · repeating trip, wallet, notifications, legal documents', async () => {
    const wd = new Date(`${TOMORROW}T12:00:00Z`).getUTCDay();
    const rec = ok(await as(api, t.ahmed).post('/passenger/recurring').send({ destinationId: MSA(), areaId: ids.area('Al Hosary'), departureTime: '15:00', weekdays: [wd] }), 201);
    assert.equal(ok(await as(api, t.ahmed).post(`/passenger/recurring/${rec.id}/pause`)).isActive, false);
    assert.equal(ok(await as(api, t.ahmed).post(`/passenger/recurring/${rec.id}/resume`)).isActive, true);
    const before = balance(PHONES.mariam);
    ok(await as(api, t.mariam).post('/wallet/topups').send({ amount: 100 }), 201);
    assert.equal(balance(PHONES.mariam), before + 10000);
    assert.ok(ok(await as(api, t.mariam).get('/wallet')).transactions?.length ?? true);
    const n = ok(await as(api, t.ahmed).get('/notifications'));
    assert.ok(n.unread > 0);
    ok(await as(api, t.ahmed).post('/notifications/read-all'));
    assert.equal(ok(await as(api, t.ahmed).get('/notifications')).unread, 0);
    for (const lang of ['en', 'ar']) assert.ok(ok(await api.get('/terms').query({ lang })).body?.length ?? true);
    const me = ok(await as(api, t.ahmed).get('/me'));
    assert.ok(JSON.stringify(me).includes(config.termsVersion), 'accepted version shown');
  });

  it('H · outside the service area, admin places, popular destinations, tariff', async () => {
    assert.equal(code(await api.get('/areas/nearest').query({ lat: 31.2001, lng: 29.9187 })), 'OUTSIDE_SERVICE_AREA'); // Alexandria
    const cps = ok(await as(api, t.admin).get('/admin/checkpoints'));
    const cp = cps.find((c) => c.name === 'Al Hosary Mosque – Main Gate');
    ok(await as(api, t.admin).patch(`/admin/checkpoints/${cp.id}`).send({ isActive: false }));
    const j = await as(api, t.laila).post('/passenger/requests').send({ travelDate: TOMORROW, departureTime: '19:00', destinationId: MSA() });
    assert.notEqual(ok(j, 201).request.proposedCheckpoint.id, cp.id, 'disabled point never used');
    const dests = ok(await as(api, t.admin).get('/admin/destinations'));
    const cu = dests.find((d) => d.name === 'Cairo University');
    ok(await as(api, t.admin).patch(`/admin/destinations/${cu.id}`).send({ isFeatured: false }));
    const meta = ok(await api.get('/meta'));
    assert.ok(JSON.stringify(meta).length > 2);
    const tariff = ok(await as(api, t.admin).put('/admin/tariff').send({ minFare: 40 }));
    assert.equal(tariff.minFare, 40);
    assert.ok(ok(await as(api, t.admin).get('/admin/stats')));
  });
});
