import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { as, freshApp, giveDocs, ids, PHONES, setNow, sql, TODAY, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

const MSA = () => ids.dest('MSA University');
const AUC = () => ids.dest('American University in Cairo (AUC)');

function notificationsOf(phone) {
  return sql.one('SELECT json_group_array(type) AS t FROM notifications WHERE user_id = ?', ids.user(phone)).t;
}

async function book(api, tok, body) {
  const res = await as(api, tok).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA(), ...body });
  return res;
}

describe('registration', () => {
  let api;
  beforeEach(() => { api = freshApp(); });

  const valid = () => ({
    role: 'passenger', fullName: 'Laila Mohamed Hassan', phone: '01234567890', password: 'secret123', gender: 'female',
    dateOfBirth: '2004-02-20', nationalId: '30402202134541', acceptTerms: true, homeAreaId: ids.area('Al Hosary'),
  });

  it('registers a passenger who starts as pending verification', async () => {
    const res = await api.post('/auth/register').send(valid());
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.user.verificationStatus, 'pending');
    assert.deepEqual(res.body.user.missingDocuments, ['national_id_front', 'national_id_back']);
    const blocked = await book(api, res.body.token, {});
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'NOT_VERIFIED');
  });

  it('requires accepting the terms', async () => {
    const res = await api.post('/auth/register').send({ ...valid(), acceptTerms: false });
    assert.equal(res.status, 400);
  });

  it('cross-checks gender and birth date against the national ID', async () => {
    let res = await api.post('/auth/register').send({ ...valid(), gender: 'male' });
    assert.equal(res.body.error.code, 'NATIONAL_ID_MISMATCH');
    res = await api.post('/auth/register').send({ ...valid(), dateOfBirth: '2004-02-21' });
    assert.equal(res.body.error.code, 'NATIONAL_ID_MISMATCH');
  });

  it('rejects duplicate national IDs and phones', async () => {
    let res = await api.post('/auth/register').send({ ...valid(), nationalId: '30305140123456', gender: 'male', dateOfBirth: '2003-05-14' });
    assert.equal(res.body.error.code, 'NATIONAL_ID_TAKEN');
    res = await api.post('/auth/register').send({ ...valid(), phone: PHONES.ahmed });
    assert.equal(res.body.error.code, 'PHONE_TAKEN');
  });

  it('registers a driver with vehicle and service areas; admin approval unlocks rides', async () => {
    const res = await api.post('/auth/register').send({
      role: 'driver', fullName: 'Sherif Amin Kamal', phone: '01277777777', password: 'secret123', gender: 'male',
      dateOfBirth: '1990-08-22', nationalId: '29008220122158', acceptTerms: true, acceptDriverAgreement: true, licenseNumber: 'DL-9999999',
      licenseExpiry: '2030-01-01', vehicleMake: 'Nissan', vehicleModel: 'Sunny', vehicleYear: 2022, vehicleColor: 'Blue',
      plateNumber: 'ب ق د 1111', serviceAreaIds: [ids.area('Al Hosary')],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal((await as(api, res.body.token).get('/driver/available')).status, 403);
    const t = await tokens(api);
    const early = await as(api, t.admin).post(`/admin/users/${res.body.user.id}/verification`).send({ status: 'approved' });
    assert.equal(early.body.error.code, 'DOCUMENTS_MISSING', 'cannot approve before documents are uploaded');
    assert.deepEqual(early.body.error.details.missing, ['national_id_front', 'national_id_back', 'driver_license', 'vehicle_license']);
    giveDocs(res.body.user.id);
    assert.equal((await as(api, t.admin).post(`/admin/users/${res.body.user.id}/verification`).send({ status: 'approved' })).status, 200);
    assert.equal((await as(api, res.body.token).get('/driver/available')).status, 200);
  });
});

describe('complete shared-ride workflow (stages 2–11)', () => {
  it('books, matches, assigns checkpoint/seats, gets a driver, runs and settles the ride', async () => {
    const api = freshApp();
    const t = await tokens(api);

    // Stage 2: Ahmed (male, Al Hosary) books MSA tomorrow 09:00.
    const a = await book(api, t.ahmed, {});
    assert.equal(a.status, 201, JSON.stringify(a.body));
    const reqA = a.body.request;
    assert.equal(reqA.status, 'open');
    assert.ok(reqA.proposedCheckpoint, 'request shows a proposed checkpoint');

    // Stage 3: Mariam (female, Al Hosary) sees it; Nour (New Cairo) does not.
    const feed = await as(api, t.mariam).get('/passenger/available').query({ destinationId: MSA() });
    assert.equal(feed.status, 200);
    assert.equal(feed.body.length, 1);
    assert.equal(feed.body[0].id, reqA.id);
    assert.equal(feed.body[0].passenger.displayName, 'Ahmed H.');
    const nourFeed = await as(api, t.nour).get('/passenger/available').query({ destinationId: MSA() });
    assert.equal(nourFeed.body.length, 0, 'distant area must not see the request');

    // Mariam previews before joining: checkpoint + 50% share.
    const preview = await as(api, t.mariam).get('/passenger/join-requests/preview').query({ targetRequestId: reqA.id });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.fare.perPassenger * 2, preview.body.fare.total);

    // Stage 4: Mariam asks to join (her own request is created automatically).
    const join = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: reqA.id });
    assert.equal(join.status, 201, JSON.stringify(join.body));
    assert.equal(join.body.status, 'pending');
    assert.ok(notificationsOf(PHONES.ahmed).includes('match_request_received'));

    // Nothing is confirmed yet — no shared ride exists before Ahmed accepts.
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM shared_rides').n, 0);
    assert.equal((await as(api, t.mahmoud).get('/driver/available')).body.length, 0);

    // Omar (linked area) also asks to join the same ride.
    const omarJoin = await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: reqA.id });
    assert.equal(omarJoin.status, 201, JSON.stringify(omarJoin.body));

    // Only Ahmed can accept.
    assert.equal((await as(api, t.mariam).post(`/passenger/join-requests/${join.body.id}/accept`)).status, 403);

    // Stage 5–6: Ahmed accepts Mariam → pair confirmed, checkpoint assigned, seats + fare locked.
    const acc = await as(api, t.ahmed).post(`/passenger/join-requests/${join.body.id}/accept`);
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    const ride = acc.body;
    assert.equal(ride.status, 'awaiting_driver');
    assert.equal(ride.passengerCount, 2);
    assert.equal(ride.checkpoint.id, preview.body.checkpoint.id, 'checkpoint matches what both passengers saw');
    assert.equal(ride.fare.total, preview.body.fare.total);
    const seat = (name) => ride.seating.find((s) => s.name.startsWith(name)).seat;
    assert.equal(seat('Ahmed'), 'front');
    assert.equal(seat('Mariam'), 'rear');
    assert.equal(ride.seating[0].phone, undefined, 'no phone numbers before a driver confirms');

    // Omar's competing request was closed automatically and he was told.
    assert.equal(sql.one('SELECT status FROM match_requests WHERE id = ?', omarJoin.body.id).status, 'superseded');
    assert.ok(notificationsOf(PHONES.omar).includes('match_request_closed'));
    for (const p of [PHONES.ahmed, PHONES.mariam]) assert.ok(notificationsOf(p).includes('passengers_matched'));

    // A third passenger can no longer join (max two passengers).
    const third = await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: reqA.id });
    assert.equal(third.status, 409);

    // Stage 7: Mahmoud (serves Al Hosary) sees it; Hany (New Cairo) does not.
    const avail = await as(api, t.mahmoud).get('/driver/available');
    assert.equal(avail.body.length, 1);
    const card = avail.body[0];
    assert.equal(card.passengerCount, 2);
    assert.equal(card.fare.platformFee, 5);
    assert.equal(card.fare.driverNet, card.fare.total - 5);
    assert.ok(card.checkpointArrivalAt < card.departureAt);
    assert.equal((await as(api, t.hany).get('/driver/available')).body.length, 0);
    assert.equal((await as(api, t.hany).post(`/driver/rides/${ride.id}/accept`)).status, 403);
    assert.ok(notificationsOf(PHONES.mahmoud).includes('ride_available'));

    // Stage 8–9: Mahmoud accepts; passengers get confirmation incl. driver + contacts.
    const accept = await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    assert.equal(accept.status, 200, JSON.stringify(accept.body));
    assert.equal(accept.body.status, 'driver_assigned');
    for (const p of [PHONES.ahmed, PHONES.mariam]) assert.ok(notificationsOf(p).includes('ride_confirmed'));
    const pView = (await as(api, t.mariam).get(`/passenger/rides/${ride.id}`)).body;
    assert.equal(pView.driver.name, 'Mahmoud Ibrahim');
    assert.equal(pView.driver.vehicle.make, 'Toyota');
    assert.ok(pView.driver.phone);
    assert.equal(pView.mySeat.seat, 'rear');
    assert.equal(pView.mySeat.fareShare, ride.fare.perPassenger);

    // Stage 10: trip actions are time-gated (not the day before).
    const early = await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/arrive`);
    assert.equal(early.body.error.code, 'TOO_EARLY');
    setNow(`${TOMORROW}T06:45:00Z`); // 08:45 Cairo
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/complete`)).status, 409, 'cannot skip states');
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/arrive`)).status, 200);
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/start`)).body.error.code, 'PASSENGERS_UNCONFIRMED');
    for (const phone of [PHONES.ahmed, PHONES.mariam]) {
      const b = await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/passengers/${ids.user(phone)}/board`);
      assert.equal(b.status, 200, JSON.stringify(b.body));
    }
    for (const step of ['start', 'complete']) {
      const r = await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/${step}`);
      assert.equal(r.status, 200, `${step}: ${JSON.stringify(r.body)}`);
    }

    // Stage 11: settlement — 50/50, fixed EGP 5 fee, driver net.
    const fee = sql.one('SELECT * FROM platform_fees WHERE ride_id = ?', ride.id);
    assert.equal(fee.amount, 500);
    const seats = sql.one("SELECT COUNT(*) AS n, SUM(fare_share) AS s FROM ride_seats WHERE ride_id = ? AND payment_status = 'paid'", ride.id);
    assert.equal(seats.n, 2);
    assert.equal(seats.s / 100, ride.fare.total);
    const earn = (await as(api, t.mahmoud).get('/driver/earnings')).body;
    assert.equal(earn.completedRides, 1);
    assert.equal(earn.platformFees, 5);
    assert.equal(earn.netEarnings, ride.fare.total - 5);
    const stats = (await as(api, t.admin).get('/admin/stats')).body;
    assert.equal(stats.revenue.platformRevenue, 5);
    assert.equal(stats.revenue.completedRides, 1);
    assert.equal(sql.one('SELECT status FROM ride_requests WHERE id = ?', reqA.id).status, 'completed');

    // Admin settles the driver's fee.
    await as(api, t.admin).post(`/admin/drivers/${ids.user(PHONES.mahmoud)}/settle-fees`);
    assert.equal((await as(api, t.mahmoud).get('/driver/earnings')).body.feesDue, 0);
  });
});

describe('matching rules and edge cases', () => {
  let api, t;
  beforeEach(async () => { api = freshApp(); t = await tokens(api); });

  it('rejects bookings less than 12 hours ahead or more than 7 days ahead, and off-slot times', async () => {
    // It is Wednesday 12:00 in Cairo.
    assert.equal((await book(api, t.ahmed, { travelDate: '2026-03-11', arrivalTime: '20:00' })).body.error.code, 'TOO_SOON');
    assert.equal((await book(api, t.ahmed, { travelDate: '2026-03-12', arrivalTime: '00:30' })).status, 201, '12.5 h ahead is fine');
    assert.equal((await book(api, t.ahmed, { travelDate: '2026-03-18', arrivalTime: '17:00' })).status, 201, '7 days ahead is fine');
    assert.equal((await book(api, t.ahmed, { travelDate: '2026-03-19' })).body.error.code, 'OUTSIDE_BOOKING_WINDOW');
    assert.equal((await book(api, t.ahmed, { arrivalTime: '09:10' })).body.error.code, 'INVALID_TIME');
    assert.equal((await book(api, t.ahmed, { arrivalTime: '09:15' })).body.error.code, 'INVALID_TIME', '30-minute slots');
  });

  it('prevents overlapping requests for the same passenger', async () => {
    assert.equal((await book(api, t.ahmed, {})).status, 201);
    const r = await book(api, t.ahmed, { arrivalTime: '09:30', destinationId: ids.dest('Smart Village') });
    assert.equal(r.body.error.code, 'OVERLAPPING_REQUEST');
    assert.equal((await book(api, t.ahmed, { arrivalTime: '17:00' })).status, 201);
  });

  it('suggests exact matches automatically when a compatible request exists', async () => {
    await book(api, t.ahmed, {});
    const r = await book(api, t.omar, {});
    assert.equal(r.body.suggestedMatches.length, 1);
    const none = await book(api, t.mariam, { arrivalTime: '10:00' });
    assert.equal(none.body.suggestedMatches.length, 0, 'different time is not a match');
  });

  it('cannot join across different destination, time or incompatible area', async () => {
    const a = (await book(api, t.ahmed, {})).body.request;
    const nourJoin = await as(api, t.nour).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.equal(nourJoin.body.error.code, 'AREAS_NOT_COMPATIBLE');
    const m = (await book(api, t.mariam, { arrivalTime: '10:00' })).body.request;
    const wrongTime = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id, myRequestId: m.id });
    assert.equal(wrongTime.body.error.code, 'TIME_MISMATCH');
    const self = await as(api, t.ahmed).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.equal(self.body.error.code, 'SELF_MATCH');
  });

  it('unverified passengers cannot book or join', async () => {
    const a = (await book(api, t.ahmed, {})).body.request;
    const r = await as(api, t.salma).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.equal(r.body.error.code, 'NOT_VERIFIED');
  });

  it('rejection is final for that pair and notifies the requester', async () => {
    const a = (await book(api, t.ahmed, {})).body.request;
    const j = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
    const rej = await as(api, t.ahmed).post(`/passenger/join-requests/${j.id}/reject`);
    assert.equal(rej.body.status, 'rejected');
    assert.ok(notificationsOf(PHONES.mariam).includes('match_request_rejected'));
    const again = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.equal(again.body.error.code, 'PREVIOUSLY_REJECTED');
    assert.equal(sql.one('SELECT status FROM ride_requests WHERE id = ?', a.id).status, 'open');
  });

  it('a passenger whose join was accepted elsewhere cannot be matched twice', async () => {
    const a = (await book(api, t.ahmed, {})).body.request;
    const o = (await book(api, t.omar, { arrivalTime: '09:00' })).body.request;
    // Mariam asks both Ahmed and Omar.
    const j1 = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
    const j2 = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: o.id })).body;
    assert.equal(j1.myRequestId, j2.myRequestId, 'same own request reused');
    assert.equal((await as(api, t.ahmed).post(`/passenger/join-requests/${j1.id}/accept`)).status, 200);
    const late = await as(api, t.omar).post(`/passenger/join-requests/${j2.id}/accept`);
    assert.equal(late.status, 409);
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM shared_rides').n, 1);
  });

  it('joining closes 12 hours before arrival, when unmatched requests expire', async () => {
    const a = (await book(api, t.ahmed, {})).body.request; // arrive 09:00 tomorrow
    assert.equal(a.bookableUntil, `${TODAY}T19:00:00.000Z`); // 21:00 Cairo this evening
    await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    setNow(`${TODAY}T18:59:00Z`); // 20:59 Cairo: still open
    await as(api, t.mahmoud).get('/driver/available'); // runs the expiry sweep
    assert.equal(sql.one('SELECT status FROM ride_requests WHERE id = ?', a.id).status, 'open');
    setNow(`${TODAY}T19:01:00Z`); // 21:01 Cairo: less than 12 h before arrival
    const late = await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.equal(late.body.error.code, 'TOO_SOON');
    await as(api, t.mahmoud).get('/driver/available'); // triggers the expiry sweep
    assert.equal(sql.one('SELECT status FROM ride_requests WHERE id = ?', a.id).status, 'expired');
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM match_requests WHERE status = ?', 'expired').n, 1);
    assert.ok(notificationsOf(PHONES.ahmed).includes('request_expired'));
  });

  async function pair() {
    const a = (await book(api, t.ahmed, {})).body.request;
    const j = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.id}/accept`)).body;
    return { a, j, ride };
  }

  it('driver rejection keeps the ride open for others and notifies passengers', async () => {
    const { ride } = await pair();
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/reject`).send({ reason: 'busy' })).status, 200);
    assert.ok(notificationsOf(PHONES.ahmed).includes('driver_rejected'));
    assert.equal((await as(api, t.mahmoud).get('/driver/available')).body.length, 0);
    assert.equal(sql.one('SELECT status FROM shared_rides WHERE id = ?', ride.id).status, 'awaiting_driver');
  });

  it('only one driver can accept a ride', async () => {
    const { ride } = await pair();
    // Give Hany Al Hosary as a service area too.
    await as(api, t.hany).patch('/me').send({ serviceAreaIds: [ids.area('Al Hosary')] });
    const [r1, r2] = await Promise.all([
      as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`),
      as(api, t.hany).post(`/driver/rides/${ride.id}/accept`),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  });

  it('two female passengers need two rear seats', async () => {
    sql.run('UPDATE driver_profiles SET rear_seats = 1 WHERE user_id = ?', ids.user(PHONES.mahmoud));
    const m = (await book(api, t.mariam, {})).body.request;
    // Register + approve a second female passenger in Al Hosary.
    const reg = await api.post('/auth/register').send({
      role: 'passenger', fullName: 'Hana Tarek Saleh', phone: '01288888888', password: 'secret123', gender: 'female',
      dateOfBirth: '2004-02-20', nationalId: '30402202134561', acceptTerms: true, homeAreaId: ids.area('Al Hosary'),
    });
    giveDocs(reg.body.user.id);
    await as(api, t.admin).post(`/admin/users/${reg.body.user.id}/verification`).send({ status: 'approved' });
    const j = (await as(api, reg.body.token).post('/passenger/join-requests').send({ targetRequestId: m.id })).body;
    const ride = (await as(api, t.mariam).post(`/passenger/join-requests/${j.id}/accept`)).body;
    assert.deepEqual(ride.seating.map((s) => s.seat), ['rear', 'rear']);
    assert.equal((await as(api, t.mahmoud).get('/driver/available')).body.length, 0);
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).status, 403);
  });

  it('passenger cancellation re-opens the partner request while booking is still possible', async () => {
    const { a, ride } = await pair();
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    const c = await as(api, t.mariam).post(`/passenger/rides/${ride.id}/cancel`);
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(c.body.status, 'cancelled');
    assert.equal(sql.one('SELECT status FROM ride_requests WHERE id = ?', a.id).status, 'open');
    assert.ok(notificationsOf(PHONES.ahmed).includes('request_reopened'));
    assert.ok(notificationsOf(PHONES.mahmoud).includes('ride_cancelled'));
    // Ahmed can be matched again (Omar joins).
    const j = (await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
    assert.equal((await as(api, t.ahmed).post(`/passenger/join-requests/${j.id}/accept`)).status, 200);
  });

  it('an early cancellation does not lower reliability; one after a driver accepted does', async () => {
    const first = await pair();
    await as(api, t.mariam).post(`/passenger/rides/${first.ride.id}/cancel`);
    const early = await as(api, t.ahmed).get(`/passenger/rides/${first.ride.id}`);
    assert.equal(early.body.statusReason, 'passenger_cancelled');
    assert.equal(early.body.cancelledBy, 'passenger');
    assert.equal((await as(api, t.mariam).get('/me')).body.reputation.reliability, null, 'early cancel does not count');
    const second = (await as(api, t.omar).post('/passenger/join-requests').send({ targetRequestId: first.a.id })).body;
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${second.id}/accept`)).body;
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    await as(api, t.omar).post(`/passenger/rides/${ride.id}/cancel`);
    assert.equal((await as(api, t.omar).get('/me')).body.reputation.reliability, 0, 'cancelling after a driver accepted counts');
  });

  it('driver withdrawal returns the ride to other drivers', async () => {
    const { ride } = await pair();
    await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`);
    const w = await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/withdraw`);
    assert.equal(w.status, 200, JSON.stringify(w.body));
    assert.equal(sql.one('SELECT status FROM shared_rides WHERE id = ?', ride.id).status, 'awaiting_driver');
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).body.error.code, 'ALREADY_DECLINED');
  });

  it('rides without a driver expire 30 minutes before pickup; no fee is recorded', async () => {
    const { ride } = await pair();
    const pickup = new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', ride.id).departure_at);
    setNow(new Date(pickup.getTime() - 31 * 60_000).toISOString());
    await as(api, t.mahmoud).get('/driver/available');
    assert.equal(sql.one('SELECT status FROM shared_rides WHERE id = ?', ride.id).status, 'awaiting_driver', 'still open 31 min before pickup');
    setNow(new Date(pickup.getTime() - 29 * 60_000).toISOString());
    await as(api, t.mahmoud).get('/driver/available');
    assert.equal(sql.one('SELECT status FROM shared_rides WHERE id = ?', ride.id).status, 'expired');
    assert.ok(notificationsOf(PHONES.mariam).includes('ride_expired'));
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM platform_fees').n, 0);
  });

  it('a driver cannot take two overlapping rides', async () => {
    await pair();
    // Second pair in October districts arriving 09:30, same driver area — its pickup overlaps the first trip.
    const o = (await book(api, t.omar, { arrivalTime: '09:30' })).body.request;
    const reg = await api.post('/auth/register').send({
      role: 'passenger', fullName: 'Karim Adel Youssef', phone: '01299999999', password: 'secret123', gender: 'male',
      dateOfBirth: '2003-05-14', nationalId: '30305140123476', acceptTerms: true, homeAreaId: ids.area('6th of October – Districts'),
    });
    giveDocs(reg.body.user.id);
    await as(api, t.admin).post(`/admin/users/${reg.body.user.id}/verification`).send({ status: 'approved' });
    const j = (await as(api, reg.body.token).post('/passenger/join-requests').send({ targetRequestId: o.id })).body;
    const ride2 = (await as(api, t.omar).post(`/passenger/join-requests/${j.id}/accept`)).body;
    const ride1 = sql.one('SELECT id FROM shared_rides WHERE id <> ?', ride2.id);
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride1.id}/accept`)).status, 200);
    const clash = await as(api, t.mahmoud).post(`/driver/rides/${ride2.id}/accept`);
    assert.equal(clash.body.error.code, 'DRIVER_BUSY');
  });

  it('a deactivated checkpoint is never assigned', async () => {
    const a = (await book(api, t.ahmed, {})).body.request;
    const j = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
    await as(api, t.admin).patch(`/admin/checkpoints/${j.proposedCheckpoint.id}`).send({ isActive: false });
    const r = await as(api, t.ahmed).post(`/passenger/join-requests/${j.id}/accept`);
    assert.equal(r.body.error.code, 'CHECKPOINT_UNAVAILABLE');
    // A fresh request now uses the other Al Hosary checkpoint.
    const j2 = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    assert.notEqual(j2.body.proposedCheckpoint.id, j.proposedCheckpoint.id);
  });

  it('admin can manage areas, checkpoints, destinations and tariff', async () => {
    const area = await as(api, t.admin).post('/admin/areas').send({ name: 'Shorouk', governorate: 'Cairo', centerLat: 30.12, centerLng: 31.6 });
    assert.equal(area.status, 201);
    const cp = await as(api, t.admin).post('/admin/checkpoints').send({ areaId: area.body.id, name: 'Shorouk Mall', lat: 30.121, lng: 31.605 });
    assert.equal(cp.status, 201);
    const links = await as(api, t.admin).post('/admin/area-links').send({ areaId: area.body.id, linkedAreaId: ids.area('New Cairo') });
    assert.ok(links.body.find((x) => x.id === area.body.id).linkedAreaIds.includes(ids.area('New Cairo')));
    const tariff = await as(api, t.admin).put('/admin/tariff').send({ perKm: 10 });
    assert.equal(tariff.body.perKm, 10);
    assert.equal(tariff.body.platformFeePerRide, 5);
    assert.equal((await as(api, t.admin).put('/admin/tariff').send({ minFare: 3 })).status, 400);
    assert.equal((await as(api, t.ahmed).get('/admin/stats')).status, 403);
  });
});
