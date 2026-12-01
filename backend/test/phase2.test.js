import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { generateDue } from '../src/services/recurringService.js';
import { as, freshApp, giveDocs, ids, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

const MSA = () => ids.dest('MSA University');
const book = (api, tok, body = {}) =>
  as(api, tok).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA(), ...body });
const notes = (phone, type) => sql.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = ?', ids.user(phone), type).n;
const balance = (phone) => sql.one('SELECT COALESCE(SUM(amount),0) AS b FROM wallet_transactions WHERE user_id = ?', ids.user(phone)).b;

let api, t;
beforeEach(async () => { api = freshApp(); t = await tokens(api); });

/** Ahmed posts, Mariam joins, Ahmed accepts → ride id. */
async function pair(body = {}) {
  const a = (await book(api, t.ahmed, body)).body.request;
  const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
  assert.equal(j.status, 201, JSON.stringify(j.body));
  const r = await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

/** Accepts the ride and marks arrival 15 minutes before the planned pickup. */
async function runToArrived(rideId) {
  assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${rideId}/accept`)).status, 200);
  const pickup = new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', rideId).departure_at);
  setNow(new Date(pickup.getTime() - 15 * 60_000).toISOString());
  assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${rideId}/arrive`)).status, 200);
}

describe('flexible arrival time', () => {
  it('lets a passenger with ±30 min flexibility join the next slot; the ride keeps the posted arrival time', async () => {
    const a = (await book(api, t.ahmed)).body.request; // arrive 09:00
    const strict = (await book(api, t.omar, { arrivalTime: '09:30' })).body.request;
    const no = await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: a.id, myRequestId: strict.id });
    assert.equal(no.body.error.code, 'TIME_MISMATCH');
    await as(api, t.omar).post(`/passenger/requests/${strict.id}/cancel`);

    const flex = await book(api, t.omar, { arrivalTime: '09:30', flexMinutes: 30 });
    assert.equal(flex.body.suggestedMatches.length, 1, 'flexible request sees the 09:00 ride');
    assert.equal(flex.body.suggestedMatches[0].pairPreview.minutesFromMyTime, 30);
    assert.match(flex.body.suggestedMatches[0].pairPreview.pickupTime, /^0[78]:\d\d$/, 'shows the pickup time before asking');
    const j = await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: a.id, myRequestId: flex.body.request.id });
    assert.equal(j.status, 201, JSON.stringify(j.body));
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    assert.equal(ride.arrivalTime, '09:00');
    assert.ok(new Date(ride.departureAt) < new Date(ride.arrivalAt), 'pickup is before the arrival time');
  });

  it('flexibility never exceeds the chosen window', async () => {
    const a = (await book(api, t.ahmed)).body.request;
    const f = (await book(api, t.omar, { arrivalTime: '10:00', flexMinutes: 30 })).body;
    assert.equal(f.suggestedMatches.length, 0);
    const j = await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: a.id, myRequestId: f.request.id });
    assert.equal(j.body.error.code, 'TIME_MISMATCH');
    assert.equal((await book(api, t.youssef, { flexMinutes: 15 })).status, 400, 'only exact or ±30 allowed');
  });
});

describe('women-only rides', () => {
  beforeEach(async () => {
    giveDocs(ids.user(PHONES.salma));
    await as(api, t.admin).post(`/admin/users/${ids.user(PHONES.salma)}/verification`).send({ status: 'approved' });
    t.salma = (await api.post('/auth/login').send({ phone: PHONES.salma, password: 'Passw0rd!' })).body.token;
  });

  it('only female passengers can post them and only female passengers can see/join them', async () => {
    assert.equal((await book(api, t.ahmed, { womenOnly: true })).body.error.code, 'WOMEN_ONLY_FEMALE');
    const m = (await book(api, t.mariam, { womenOnly: true })).body.request;
    assert.equal(m.womenOnly, true);
    assert.equal((await as(api, t.omar).get('/passenger/available').query({ destinationId: MSA() })).body.length, 0);
    assert.equal((await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: m.id })).body.error.code, 'WOMEN_ONLY');
    assert.equal((await as(api, t.salma).get('/passenger/available').query({ destinationId: MSA() })).body.length, 1);
    const j = await as(api, t.salma).post('/passenger/join-requests').send({ targetRequestId: m.id });
    assert.equal(j.status, 201);
    const ride = (await as(api, t.mariam).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    assert.equal(ride.womenOnly, true);
    assert.deepEqual(ride.seating.map((s) => s.seat), ['rear', 'rear']);
  });

  it('a woman asking for women-only does not see male passengers', async () => {
    await book(api, t.ahmed);
    const feed = await as(api, t.salma).get('/passenger/available').query({ destinationId: MSA(), womenOnly: 'true' });
    assert.equal(feed.body.length, 0);
    assert.equal((await as(api, t.salma).get('/passenger/available').query({ destinationId: MSA() })).body.length, 1);
  });
});

describe('automatic match suggestions', () => {
  it('notifies the owner of a compatible open request once', async () => {
    await book(api, t.ahmed);
    await book(api, t.omar);
    assert.equal(notes(PHONES.ahmed, 'match_suggestion'), 1);
    await book(api, t.nour, { destinationId: MSA() }).catch(() => {}); // New Cairo: incompatible area
    assert.equal(notes(PHONES.ahmed, 'match_suggestion'), 1);
  });
});

describe('repeating bookings', () => {
  it('posts each chosen weekday up to 2 days ahead, once, never within 12 hours', async () => {
    // Today is Wednesday. Chosen days: Thursday (tomorrow) and Saturday (3 days away).
    const wd = new Date(`${TOMORROW}T12:00:00Z`).getUTCDay();
    const r = await as(api, t.ahmed).post('/passenger/recurring').send({
      destinationId: MSA(), areaId: ids.area('Al Hosary'), arrivalTime: '08:00', weekdays: [wd, (wd + 2) % 7],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const posted = sql.one('SELECT * FROM ride_requests WHERE recurring_id = ?', r.body.id);
    assert.equal(posted.travel_date, TOMORROW);
    assert.equal(notes(PHONES.ahmed, 'recurring_posted'), 1, 'Saturday is still more than 2 days away');
    assert.equal(generateDue(), 0, 'not posted twice');

    setNow(`${TOMORROW}T10:00:00Z`); // Thursday noon → Saturday is now 2 days away
    assert.equal(generateDue(), 1);
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM ride_requests WHERE recurring_id = ?', r.body.id).n, 2);
  });

  it('skips (and explains) when it would clash with an existing request; can pause', async () => {
    await book(api, t.ahmed, { arrivalTime: '08:30' });
    const wd = new Date(`${TOMORROW}T12:00:00Z`).getUTCDay();
    const r = (await as(api, t.ahmed).post('/passenger/recurring').send({
      destinationId: MSA(), areaId: ids.area('Al Hosary'), arrivalTime: '08:00', weekdays: [wd],
    })).body;
    assert.equal(notes(PHONES.ahmed, 'recurring_skipped'), 1);
    const paused = await as(api, t.ahmed).post(`/passenger/recurring/${r.id}/pause`);
    assert.equal(paused.body.isActive, false);
  });
});

describe('wallet payments', () => {
  it('holds the share when matched, refunds on cancel, and pays the driver minus EGP 5 on completion', async () => {
    await as(api, t.mariam).patch('/me').send({ paymentMethod: 'wallet' });
    const a = (await book(api, t.ahmed)).body.request;
    const fail = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.equal(fail.body.error.code, 'INSUFFICIENT_BALANCE');

    const top = await as(api, t.mariam).post('/wallet/topups').send({ amount: 200 });
    assert.equal(top.status, 201, JSON.stringify(top.body));
    assert.equal(top.body.wallet.balance, 200);

    const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    const share = ride.fare.perPassenger * 100;
    assert.equal(balance(PHONES.mariam), 20000 - share, 'share held');

    // Cancel → refund.
    await as(api, t.mariam).post(`/passenger/rides/${ride.id}/cancel`);
    assert.equal(balance(PHONES.mariam), 20000);
  });

  it('settles wallet + cash shares and auto-collects the fee from the driver wallet', async () => {
    await as(api, t.mariam).patch('/me').send({ paymentMethod: 'wallet' });
    await as(api, t.mariam).post('/wallet/topups').send({ amount: 200 });
    const ride = await pair();
    await runToArrived(ride.id);
    for (const p of [PHONES.ahmed, PHONES.mariam]) await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/passengers/${ids.user(p)}/board`);
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/start`);
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/complete`)).status, 200);

    const share = ride.fare.perPassenger * 100;
    assert.equal(balance(PHONES.mariam), 20000 - share);
    assert.equal(balance(PHONES.mahmoud), share - 500, 'wallet share minus fixed fee');
    assert.equal(sql.one('SELECT status FROM platform_fees WHERE ride_id = ?', ride.id).status, 'settled');
    const earn = (await as(api, t.mahmoud).get('/driver/earnings')).body;
    assert.equal(earn.netEarnings, ride.fare.total - 5, 'net is still total − EGP 5');

    const payout = await as(api, t.admin).post(`/admin/drivers/${ids.user(PHONES.mahmoud)}/payout`);
    assert.equal(payout.body.paid, (share - 500) / 100);
    assert.equal(balance(PHONES.mahmoud), 0);
  });

  it('expired rides release holds', async () => {
    await as(api, t.mariam).patch('/me').send({ paymentMethod: 'wallet' });
    await as(api, t.mariam).post('/wallet/topups').send({ amount: 100 });
    await pair();
    setNow(`${TOMORROW}T06:30:00Z`);
    await as(api, t.mahmoud).get('/driver/available');
    assert.equal(balance(PHONES.mariam), 10000);
  });
});

describe('no-shows (owner rule: present passenger pays full fare or trip is cancelled; 1st no-show warning, 2nd+ charged half)', () => {
  const drv = (path) => as(api, t.mahmoud).post(`/driver/rides/${path}`);
  const markNoShow = (rideId, phone) => drv(`${rideId}/passengers/${ids.user(phone)}/no-show`);

  it('first no-show: warning only; the present passenger can decline and nobody is charged', async () => {
    const ride = await pair();
    await runToArrived(ride.id);
    assert.equal((await markNoShow(ride.id, PHONES.mariam)).body.error.code, 'TOO_EARLY');
    setNow(`${TOMORROW}T07:05:00Z`); // after 09:00 Cairo
    assert.equal((await markNoShow(ride.id, PHONES.mariam)).status, 200);
    assert.equal(sql.one("SELECT body FROM notifications WHERE user_id = ? AND type = 'passenger_no_show'", ids.user(PHONES.mariam)).body.includes('warning'), true);
    assert.equal(notes(PHONES.ahmed, 'partner_no_show_choice'), 1);

    await drv(`${ride.id}/passengers/${ids.user(PHONES.ahmed)}/board`);
    assert.equal((await drv(`${ride.id}/start`)).body.error.code, 'SOLO_DECISION_PENDING', 'cannot start without consent to pay full fare');
    assert.equal((await drv(`${ride.id}/cancel-no-show`)).body.error.code, 'SOLO_DECISION_PENDING', 'driver must wait 10 minutes');

    const decline = await as(api, t.ahmed).post(`/passenger/rides/${ride.id}/solo`).send({ accept: false });
    assert.equal(decline.body.status, 'cancelled');
    assert.equal(balance(PHONES.mariam), 0, 'first no-show is not charged');
    assert.equal(balance(PHONES.ahmed), 0);
    assert.equal(notes(PHONES.mahmoud, 'ride_cancelled_no_show'), 1);
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM platform_fees').n, 0);
    assert.equal((await as(api, t.mariam).get('/me')).body.reputation.reliability, 0, 'no-show recorded');
  });

  it('present passenger accepts the full fare: travels alone and pays 100% (wallet)', async () => {
    await as(api, t.ahmed).patch('/me').send({ paymentMethod: 'wallet' });
    await as(api, t.ahmed).post('/wallet/topups').send({ amount: 200 });
    const ride = await pair();
    await runToArrived(ride.id);
    setNow(`${TOMORROW}T07:05:00Z`);
    await markNoShow(ride.id, PHONES.mariam);
    await drv(`${ride.id}/passengers/${ids.user(PHONES.ahmed)}/board`);
    const acc = await as(api, t.ahmed).post(`/passenger/rides/${ride.id}/solo`).send({ accept: true });
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    assert.equal(acc.body.mySeat.fareShare, ride.fare.total, 'pays the full fare');
    assert.equal(notes(PHONES.mahmoud, 'solo_accepted'), 1);
    assert.equal((await drv(`${ride.id}/start`)).status, 200);
    assert.equal((await drv(`${ride.id}/complete`)).status, 200);
    const total = ride.fare.total * 100;
    assert.equal(balance(PHONES.ahmed), 20000 - total);
    assert.equal(balance(PHONES.mahmoud), total - 500, 'driver gets total − EGP 5');
    assert.equal(balance(PHONES.mariam), 0, 'first no-show not charged');
  });

  it('second no-show: the absent passenger is charged half; cash debt blocks new bookings', async () => {
    // First no-show (warning).
    const r1 = await pair();
    await runToArrived(r1.id);
    setNow(`${TOMORROW}T07:05:00Z`);
    await markNoShow(r1.id, PHONES.mariam);
    await as(api, t.ahmed).post(`/passenger/rides/${r1.id}/solo`).send({ accept: false });

    // Second ride the next day.
    const DAY2 = '2026-03-13';
    setNow(`${TOMORROW}T10:00:00Z`);
    const r2 = await pair({ travelDate: DAY2 });
    assert.equal((await drv(`${r2.id}/accept`)).status, 200);
    // Arrive on time; a no-show can be marked after 10 minutes of waiting from the pickup time.
    const pick2 = new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', r2.id).departure_at);
    setNow(new Date(pick2.getTime() - 5 * 60_000).toISOString());
    await drv(`${r2.id}/arrive`);
    setNow(new Date(pick2.getTime() + 10 * 60_000).toISOString());
    await markNoShow(r2.id, PHONES.mariam);
    const share = r2.fare.perPassenger * 100;
    assert.equal(balance(PHONES.mariam), -share, 'charged half the fare');
    assert.equal(balance(PHONES.mahmoud), share, 'driver compensated');
    assert.equal(sql.one("SELECT body FROM notifications WHERE user_id = ? AND type = 'passenger_no_show' ORDER BY id DESC", ids.user(PHONES.mariam)).body.includes('fee'), true);

    // Ahmed declines; trip cancelled; the no-show fee stays.
    await as(api, t.ahmed).post(`/passenger/rides/${r2.id}/solo`).send({ accept: false });
    assert.equal(balance(PHONES.mariam), -share);
    const blocked = await as(api, t.mariam).post('/passenger/requests').send({ travelDate: '2026-03-14', arrivalTime: '09:00', destinationId: MSA() });
    assert.equal(blocked.body.error.code, 'OUTSTANDING_BALANCE');
  });

  it('both absent: the driver cancels straight away and nobody is charged on a first offence', async () => {
    const ride = await pair();
    await runToArrived(ride.id);
    setNow(`${TOMORROW}T07:05:00Z`);
    for (const p of [PHONES.ahmed, PHONES.mariam]) await markNoShow(ride.id, p);
    assert.equal((await drv(`${ride.id}/start`)).body.error.code, 'NO_PASSENGERS');
    const c = await drv(`${ride.id}/cancel-no-show`);
    assert.equal(c.body.status, 'cancelled');
    assert.equal(balance(PHONES.mahmoud), 0);
  });

  it('no answer within 10 minutes: the driver may cancel', async () => {
    const ride = await pair();
    await runToArrived(ride.id);
    setNow(`${TOMORROW}T07:05:00Z`);
    await markNoShow(ride.id, PHONES.mariam);
    setNow(`${TOMORROW}T07:16:00Z`);
    assert.equal((await drv(`${ride.id}/cancel-no-show`)).body.status, 'cancelled');
    assert.equal((await as(api, t.ahmed).post(`/passenger/rides/${ride.id}/solo`).send({ accept: true })).body.error.code, 'NO_DECISION_NEEDED');
  });
});

describe('legal documents and consent', () => {
  it('serves all three documents in both languages', async () => {
    const list = (await api.get('/legal')).body;
    assert.deepEqual(list.map((d) => d.doc), ['terms', 'privacy', 'driver']);
    assert.equal((await api.get('/legal/privacy').query({ lang: 'ar' })).body.title, 'سياسة الخصوصية');
    assert.equal((await api.get('/legal/nope')).status, 404);
  });

  it('drivers must accept the Driver Agreement; acceptances are recorded as evidence', async () => {
    const body = {
      role: 'driver', fullName: 'Sherif Amin Kamal', phone: '01277777777', password: 'secret123', gender: 'male',
      dateOfBirth: '1990-08-22', nationalId: '29008220122158', acceptTerms: true, licenseNumber: 'DL-9999999',
      licenseExpiry: '2030-01-01', vehicleMake: 'Nissan', vehicleModel: 'Sunny', vehicleYear: 2022, vehicleColor: 'Blue',
      plateNumber: 'ب ق د 1111', serviceAreaIds: [ids.area('Al Hosary')],
    };
    assert.equal((await api.post('/auth/register').send(body)).status, 400);
    const ok = await api.post('/auth/register').set('User-Agent', 'test-agent').send({ ...body, acceptDriverAgreement: true });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.user.pendingLegal, []);
    const rows = sql.one("SELECT COUNT(*) AS n, MAX(user_agent) AS ua FROM legal_acceptances WHERE user_id = ?", ok.body.user.id);
    assert.equal(rows.n, 3);
    assert.equal(rows.ua, 'test-agent');
  });

  it('a new Terms version blocks booking until the user accepts it', async () => {
    const { LEGAL_DOCS } = await import('../src/legal/index.js');
    const old = LEGAL_DOCS.terms.version;
    LEGAL_DOCS.terms.version = '2099-01-v9';
    try {
      const blocked = await book(api, t.ahmed);
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.error.code, 'LEGAL_ACCEPTANCE_REQUIRED');
      const me = (await as(api, t.ahmed).get('/me')).body;
      assert.deepEqual(me.pendingLegal.map((p) => p.doc), ['terms']);
      assert.equal((await as(api, t.ahmed).post('/me/legal/accept').send({ documents: ['privacy'] })).body.error.code, 'ACCEPT_ALL_REQUIRED');
      const acc = await as(api, t.ahmed).post('/me/legal/accept').send({ documents: ['terms'] });
      assert.deepEqual(acc.body.pendingLegal, []);
      assert.equal((await book(api, t.ahmed)).status, 201);
    } finally {
      LEGAL_DOCS.terms.version = old;
    }
  });
});

describe('ratings, reliability, trip sharing, SOS', () => {
  it('rates after completion only, once per person', async () => {
    const ride = await pair();
    const driverId = ids.user(PHONES.mahmoud);
    assert.equal((await as(api, t.ahmed).post(`/rides/${ride.id}/ratings`).send({ rateeId: ids.user(PHONES.mariam), stars: 5 })).body.error.code, 'NOT_COMPLETED');
    await runToArrived(ride.id);
    for (const p of [PHONES.ahmed, PHONES.mariam]) await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/passengers/${ids.user(p)}/board`);
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/start`);
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/complete`);

    assert.equal((await as(api, t.ahmed).post(`/rides/${ride.id}/ratings`).send({ rateeId: driverId, stars: 5 })).status, 201);
    assert.equal((await as(api, t.mariam).post(`/rides/${ride.id}/ratings`).send({ rateeId: driverId, stars: 4 })).status, 201);
    assert.equal((await as(api, t.ahmed).post(`/rides/${ride.id}/ratings`).send({ rateeId: driverId, stars: 1 })).body.error.code, 'ALREADY_RATED');
    assert.equal((await as(api, t.omar).post(`/rides/${ride.id}/ratings`).send({ rateeId: driverId, stars: 1 })).status, 403);
    const view = (await as(api, t.ahmed).get(`/passenger/rides/${ride.id}`)).body;
    assert.equal(view.driver.reputation.rating, 4.5);
    assert.equal(view.driver.reputation.reliability, 100);
    assert.deepEqual(view.myRatings, [{ rateeId: driverId, stars: 5 }]);
  });

  it('share links show trip status without phone numbers and can be revoked', async () => {
    const ride = await pair();
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    const s = await as(api, t.mariam).post(`/passenger/rides/${ride.id}/share`);
    assert.ok(s.body.url.endsWith(s.body.token));
    const pub = await api.get(`/share/${s.body.token}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.body.driver.plateNumber, 'س م ر 4821');
    assert.ok(!JSON.stringify(pub.body).includes('0111'), 'no phone numbers');
    await as(api, t.mariam).post(`/passenger/rides/${ride.id}/share/revoke`);
    assert.equal((await api.get(`/share/${s.body.token}`)).status, 404);
  });

  it('SOS alerts admins during an active ride and returns emergency numbers', async () => {
    const ride = await pair();
    assert.equal((await as(api, t.ahmed).post(`/rides/${ride.id}/sos`).send({})).body.error.code, 'NOT_ACTIVE');
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    const sos = await as(api, t.ahmed).post(`/rides/${ride.id}/sos`).send({ note: 'Car stopped', lat: 29.97, lng: 30.94 });
    assert.equal(sos.status, 201);
    assert.equal(sos.body.emergencyNumbers.police, '122');
    assert.equal(notes(PHONES.admin, 'sos_alert'), 1);
    const list = (await as(api, t.admin).get('/admin/sos').query({ status: 'open' })).body;
    assert.equal(list.length, 1);
    await as(api, t.admin).post(`/admin/sos/${list[0].id}/resolve`);
    assert.equal((await as(api, t.admin).get('/admin/stats')).body.openSos, 0);
  });
});

describe('checkpoint photos, GPS area detection, Arabic', () => {
  it('admin uploads a checkpoint photo that passengers can load', async () => {
    const cp = sql.one('SELECT id FROM checkpoints LIMIT 1').id;
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
    const up = await as(api, t.admin).post(`/admin/checkpoints/${cp}/photo`).attach('file', png, { filename: 'cp.png', contentType: 'image/png' });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal(up.body.photoUrl, `/checkpoints/${cp}/photo`);
    const img = await api.get(`/checkpoints/${cp}/photo`);
    assert.equal(img.status, 200);
    assert.equal(img.headers['content-type'], 'image/png');
  });

  it('finds the nearest area from GPS and refuses far-away locations', async () => {
    const near = await api.get('/areas/nearest').query({ lat: 29.976, lng: 30.945 });
    assert.equal(near.body.area.name, 'Al Hosary');
    assert.equal((await api.get('/areas/nearest').query({ lat: 31.2, lng: 29.9 })).status, 404); // Alexandria
  });

  it('sends notifications and terms in Arabic for Arabic-speaking users', async () => {
    await as(api, t.ahmed).patch('/me').send({ language: 'ar' });
    const a = (await book(api, t.ahmed)).body.request;
    await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    const n = sql.one("SELECT title, body FROM notifications WHERE user_id = ? AND type = 'match_request_received'", ids.user(PHONES.ahmed));
    assert.equal(n.title, 'راكب يريد مشاركة رحلتك');
    assert.match(n.body, /ج\.م/);
    const terms = await api.get('/terms').query({ lang: 'ar' });
    assert.equal(terms.body.sections[0].title, '١. عن هذه الشروط');
  });
});
