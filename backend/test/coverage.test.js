// Full-coverage QA: every endpoint and error path not exercised by the other test files.
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

const MSA = () => ids.dest('MSA University');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const book = (api, tok, body = {}) =>
  as(api, tok).post('/passenger/requests').send({ travelDate: TOMORROW, departureTime: '09:00', destinationId: MSA(), ...body });
const notes = (phone, type) => sql.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = ?', ids.user(phone), type).n;

let api, t;
beforeEach(async () => { api = freshApp(); t = await tokens(api); });

async function pair() {
  const a = (await book(api, t.ahmed)).body.request;
  const j = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
  const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.id}/accept`)).body;
  return { a, j, ride };
}

describe('security and request handling', () => {
  it('rejects bad credentials, missing/invalid tokens and wrong roles', async () => {
    assert.equal((await api.post('/auth/login').send({ phone: PHONES.ahmed, password: 'wrong-pass' })).status, 401);
    assert.equal((await api.get('/me')).status, 401);
    assert.equal((await api.get('/me').set('Authorization', 'Bearer not-a-token')).status, 401);
    assert.equal((await as(api, t.ahmed).get('/driver/available')).body.error.code, 'WRONG_ROLE');
    assert.equal((await as(api, t.mahmoud).get('/admin/stats')).status, 403);
    assert.equal((await as(api, t.ahmed).get('/admin/users')).status, 403);
    assert.equal((await as(api, t.mahmoud).post('/passenger/requests').send({})).status, 403);
  });

  it('returns clean JSON errors for malformed input and unknown routes', async () => {
    const bad = await api.post('/auth/login').set('Content-Type', 'application/json').send('{"phone":');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'BAD_JSON');
    assert.equal((await api.get('/nope')).status, 404);
    const v = await api.post('/auth/register').send({ role: 'passenger', phone: '123' });
    assert.equal(v.body.error.code, 'VALIDATION_ERROR');
  });

  it('refuses under-18 registrations', async () => {
    const r = await api.post('/auth/register').send({
      role: 'passenger', fullName: 'Young Person Test', phone: '01233333333', password: 'secret123', gender: 'male',
      dateOfBirth: '2010-01-01', nationalId: '31001010112351', acceptTerms: true, homeAreaId: ids.area('Al Hosary'),
    });
    assert.equal(r.body.error.code, 'UNDERAGE');
  });
});

describe('profile, documents and verification', () => {
  it('updates email, home area, service areas and payment method with role checks', async () => {
    const p = await as(api, t.ahmed).patch('/me').send({ email: 'ahmed@example.com', homeAreaId: ids.area('Maadi') });
    assert.equal(p.body.email, 'ahmed@example.com');
    assert.equal(p.body.homeArea.name, 'Maadi');
    assert.equal((await as(api, t.mariam).patch('/me').send({ email: 'ahmed@example.com' })).body.error.code, 'EMAIL_TAKEN');
    const d = await as(api, t.mahmoud).patch('/me').send({ serviceAreaIds: [ids.area('Maadi')] });
    assert.deepEqual(d.body.driver.serviceAreas.map((a) => a.name), ['Maadi']);
    assert.equal((await as(api, t.mahmoud).patch('/me').send({ paymentMethod: 'wallet' })).status, 403);
  });

  it('accepts images, rejects wrong types, and admin review flows back to the user', async () => {
    const up = await as(api, t.salma).post('/me/documents/national_id_front').attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
    assert.equal(up.status, 201, JSON.stringify(up.body));
    assert.deepEqual(up.body.missingDocuments, ['national_id_back']);
    assert.equal((await as(api, t.salma).post('/me/documents/driver_license').attach('file', PNG, { filename: 'x.png', contentType: 'image/png' })).body.error.code, 'INVALID_DOC_TYPE');
    assert.equal((await as(api, t.salma).post('/me/documents/national_id_back').attach('file', Buffer.from('hi'), { filename: 'x.txt', contentType: 'text/plain' })).body.error.code, 'INVALID_FILE');

    const salmaId = ids.user(PHONES.salma);
    const doc = await as(api, t.admin).get(`/admin/users/${salmaId}/documents/national_id_front`);
    assert.equal(doc.status, 200);
    assert.equal(doc.headers['content-type'], 'image/png');
    assert.equal((await as(api, t.admin).post(`/admin/users/${salmaId}/verification`).send({ status: 'rejected' })).body.error.code, 'NOTE_REQUIRED');
    await as(api, t.admin).post(`/admin/users/${salmaId}/verification`).send({ status: 'rejected', note: 'Photo is blurry' });
    const me = (await as(api, t.salma).get('/me')).body;
    assert.equal(me.verificationStatus, 'rejected');
    assert.equal(me.verificationNote, 'Photo is blurry');
    assert.equal(notes(PHONES.salma, 'verification_updated'), 1);
    await as(api, t.salma).post('/me/documents/national_id_front').attach('file', PNG, { filename: 'id.png', contentType: 'image/png' });
    assert.equal((await as(api, t.salma).get('/me')).body.verificationStatus, 'pending', 're-upload puts the account back in review');
    const list = (await as(api, t.admin).get('/admin/users').query({ status: 'pending', role: 'passenger' })).body;
    assert.ok(list.some((u) => u.id === salmaId));
  });
});

describe('notifications', () => {
  it('lists, marks one read, marks all read and stores push tokens', async () => {
    await pair();
    let n = (await as(api, t.ahmed).get('/notifications')).body;
    assert.ok(n.unread >= 2);
    await as(api, t.ahmed).post(`/notifications/${n.items[0].id}/read`);
    assert.equal((await as(api, t.ahmed).get('/notifications')).body.unread, n.unread - 1);
    await as(api, t.ahmed).post('/notifications/read-all');
    n = (await as(api, t.ahmed).get('/notifications').query({ unread: 'true' })).body;
    assert.equal(n.unread, 0);
    assert.equal(n.items.length, 0);
    assert.equal((await as(api, t.ahmed).post('/me/push-token').send({ token: 'ExponentPushToken[abc]' })).status, 200);
    assert.equal((await as(api, t.ahmed).post('/me/push-token').send({})).status, 400);
  });
});

describe('join request lifecycle', () => {
  it('preview, matches, duplicate, withdraw, re-send and reverse-request rules', async () => {
    const a = (await book(api, t.ahmed)).body.request;
    const preview = await as(api, t.mariam).get('/passenger/join-requests/preview').query({ targetRequestId: a.id });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.departureTime, '09:00');

    const j = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
    assert.equal((await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body.error.code, 'ALREADY_REQUESTED');
    const mine = (await as(api, t.mariam).get('/passenger/requests')).body[0];
    assert.equal((await as(api, t.mariam).get(`/passenger/requests/${mine.id}/matches`)).body.length, 1);

    // Ahmed cannot also ask Mariam (she already asked him).
    const rev = await as(api, t.ahmed).post('/passenger/join-requests').send({ targetRequestId: mine.id, myRequestId: a.id });
    assert.equal(rev.body.error.code, 'THEY_ALREADY_ASKED');

    // Mariam withdraws; Ahmed is told; she can ask again later.
    assert.equal((await as(api, t.mariam).post(`/passenger/join-requests/${j.id}/cancel`)).body.status, 'cancelled');
    assert.equal(notes(PHONES.ahmed, 'match_request_closed'), 1);
    assert.equal((await as(api, t.ahmed).post(`/passenger/join-requests/${j.id}/accept`)).body.error.code, 'NOT_PENDING');
    const again = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.equal(again.body.status, 'pending');
    assert.equal(again.body.id, j.id, 'same join request reused');
    const list = (await as(api, t.ahmed).get('/passenger/join-requests')).body;
    assert.equal(list[0].direction, 'incoming');
  });

  it('cancelling an open request closes pending join requests and tells the requester', async () => {
    const a = (await book(api, t.ahmed)).body.request;
    await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    await as(api, t.ahmed).post(`/passenger/requests/${a.id}/cancel`);
    assert.equal(notes(PHONES.mariam, 'match_request_closed'), 1);
    assert.equal((await as(api, t.ahmed).post(`/passenger/requests/${a.id}/cancel`)).body.error.code, 'CANNOT_CANCEL');
    assert.equal((await as(api, t.omar).get(`/passenger/requests/${a.id}`)).status, 403, 'cannot read another passenger request');
  });
});

describe('driver operations', () => {
  it('lists, guards visibility, validates actions and reports earnings', async () => {
    const { ride } = await pair();
    assert.equal((await as(api, t.hany).get(`/driver/rides/${ride.id}`)).status, 403, 'other area driver cannot open it');
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    assert.equal((await as(api, t.mahmoud).get('/driver/rides')).body.length, 1);
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/fly`)).body.error.code, 'INVALID_ACTION');
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/passengers/${ids.user(PHONES.ahmed)}/board`)).body.error.code, 'INVALID_STATE');
    assert.equal((await as(api, t.tarek).get('/driver/available')).body.error.code, 'NOT_VERIFIED');
    const e = (await as(api, t.mahmoud).get('/driver/earnings')).body;
    assert.equal(e.completedRides, 0);
    assert.equal(e.feePerRide, 5);
  });

  it('withdrawing after the acceptance deadline expires the ride immediately', async () => {
    const { ride } = await pair();
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    setNow(`${TOMORROW}T06:30:00Z`); // 08:30 Cairo, deadline was 08:00
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/withdraw`);
    assert.equal(sql.one('SELECT status FROM shared_rides WHERE id = ?', ride.id).status, 'expired');
  });

  it('a driver who never arrives: ride cancelled 60 min after departure, wallet refunded, reliability drops', async () => {
    await as(api, t.mariam).patch('/me').send({ paymentMethod: 'wallet' });
    await as(api, t.mariam).post('/wallet/topups').send({ amount: 100 });
    const { ride } = await pair();
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    setNow(`${TOMORROW}T08:05:00Z`); // 10:05 Cairo, departure 09:00
    await as(api, t.mahmoud).get('/driver/rides'); // any request; expiry runs on driver listing
    await as(api, t.hany).get('/driver/available');
    const r = sql.one('SELECT status, status_reason FROM shared_rides WHERE id = ?', ride.id);
    assert.deepEqual([r.status, r.status_reason], ['cancelled', 'driver_no_show']);
    assert.equal(sql.one('SELECT COALESCE(SUM(amount),0) AS b FROM wallet_transactions WHERE user_id = ?', ids.user(PHONES.mariam)).b, 10000);
    assert.equal(notes(PHONES.ahmed, 'driver_no_show'), 1);
    assert.equal((await as(api, t.mahmoud).get('/me')).body.reputation.reliability, 0);
  });
});

describe('admin operations', () => {
  it('validates areas, links, destinations and checkpoints and reflects them in /meta', async () => {
    assert.equal((await as(api, t.admin).post('/admin/areas').send({ name: 'Maadi', governorate: 'Cairo', centerLat: 29.9, centerLng: 31.2 })).body.error.code, 'DUPLICATE');
    assert.equal((await as(api, t.admin).post('/admin/area-links').send({ areaId: ids.area('Maadi'), linkedAreaId: ids.area('Maadi') })).body.error.code, 'SAME_AREA');
    const un = await as(api, t.admin).post('/admin/area-links/remove').send({ areaId: ids.area('Al Hosary'), linkedAreaId: ids.area('Sheikh Zayed') });
    assert.ok(!un.body.find((a) => a.name === 'Al Hosary').linkedAreaIds.includes(ids.area('Sheikh Zayed')));

    const d = await as(api, t.admin).post('/admin/destinations').send({ name: 'Nile University', address: 'Sheikh Zayed', lat: 30.07, lng: 30.97 });
    assert.equal(d.status, 201);
    assert.ok((await api.get('/meta')).body.destinations.some((x) => x.name === 'Nile University'));
    await as(api, t.admin).patch(`/admin/destinations/${d.body.id}`).send({ isActive: false });
    assert.ok(!(await api.get('/meta')).body.destinations.some((x) => x.name === 'Nile University'));

    const cp = (await as(api, t.admin).get('/admin/checkpoints')).body[0];
    await as(api, t.admin).patch(`/admin/checkpoints/${cp.id}`).send({ isActive: false });
    assert.ok(!(await api.get('/meta')).body.checkpoints.some((x) => x.id === cp.id));
    assert.equal((await as(api, t.admin).post('/admin/checkpoints').send({ areaId: 999, name: 'Nowhere', lat: 30, lng: 31 })).status, 404);
  });

  it('lists rides and fees, settles fees, refuses empty payouts', async () => {
    const { ride } = await pair();
    assert.equal((await as(api, t.admin).get('/admin/rides').query({ status: 'awaiting_driver' })).body[0].id, ride.id);
    assert.equal((await as(api, t.admin).get('/admin/rides').query({ status: 'completed' })).body.length, 0);
    assert.deepEqual((await as(api, t.admin).get('/admin/fees')).body, []);
    assert.equal((await as(api, t.admin).post(`/admin/drivers/${ids.user(PHONES.mahmoud)}/settle-fees`)).body.settled, 0);
    assert.equal((await as(api, t.admin).post(`/admin/drivers/${ids.user(PHONES.mahmoud)}/payout`)).body.error.code, 'NOTHING_TO_PAY');
    const s = (await as(api, t.admin).get('/admin/stats')).body;
    assert.equal(s.ridesByStatus.awaiting_driver, 1);
    assert.equal(s.revenue.platformRevenue, 0);
  });
});

describe('wallet and repeating-booking limits', () => {
  it('validates top-ups and lists wallet activity', async () => {
    assert.equal((await as(api, t.ahmed).post('/wallet/topups').send({ amount: 0 })).status, 400);
    assert.equal((await as(api, t.ahmed).post('/wallet/topups').send({ amount: 999999 })).status, 400);
    assert.equal((await as(api, t.mahmoud).post('/wallet/topups').send({ amount: 50 })).status, 403);
    await as(api, t.ahmed).post('/wallet/topups').send({ amount: 75.5 });
    const w = (await as(api, t.ahmed).get('/wallet')).body;
    assert.equal(w.balance, 75.5);
    assert.equal(w.transactions[0].label, 'Top-up');
    assert.equal(notes(PHONES.ahmed, 'wallet_topup'), 1);
  });

  it('validates repeating bookings, resumes and deletes them safely', async () => {
    assert.equal((await as(api, t.ahmed).post('/passenger/recurring').send({ destinationId: MSA(), areaId: ids.area('Al Hosary'), departureTime: '08:00', weekdays: [] })).status, 400);
    assert.equal((await as(api, t.ahmed).post('/passenger/recurring').send({ destinationId: MSA(), areaId: ids.area('Al Hosary'), departureTime: '08:10', weekdays: [1] })).status, 400);
    const wd = new Date(`${TOMORROW}T12:00:00Z`).getUTCDay();
    const r = (await as(api, t.ahmed).post('/passenger/recurring').send({ destinationId: MSA(), areaId: ids.area('Al Hosary'), departureTime: '08:00', weekdays: [wd] })).body;
    await as(api, t.ahmed).post(`/passenger/recurring/${r.id}/pause`);
    assert.equal((await as(api, t.ahmed).post(`/passenger/recurring/${r.id}/resume`)).body.isActive, true);
    assert.equal((await as(api, t.omar).post(`/passenger/recurring/${r.id}/pause`)).status, 403);
    await as(api, t.ahmed).post(`/passenger/recurring/${r.id}/delete`);
    assert.deepEqual((await as(api, t.ahmed).get('/passenger/recurring')).body, []);
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM ride_requests WHERE passenger_id = ?', ids.user(PHONES.ahmed)).n, 1, 'posted ride kept');
  });
});

describe('legal gate does not block safety or account features', () => {
  it('notifications, wallet and SOS stay available while new terms are pending', async () => {
    const { ride } = await pair();
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    const { LEGAL_DOCS } = await import('../src/legal/index.js');
    const old = LEGAL_DOCS.terms.version;
    LEGAL_DOCS.terms.version = '2099-01-v9';
    try {
      assert.equal((await as(api, t.ahmed).get('/notifications')).status, 200);
      assert.equal((await as(api, t.ahmed).get('/wallet')).status, 200);
      assert.equal((await as(api, t.ahmed).post(`/rides/${ride.id}/sos`).send({})).status, 201);
      assert.equal((await as(api, t.mahmoud).get('/driver/rides')).body.error.code, 'LEGAL_ACCEPTANCE_REQUIRED');
    } finally {
      LEGAL_DOCS.terms.version = old;
    }
  });
});
