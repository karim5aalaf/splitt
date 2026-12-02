// Changing password and phone number, admin search, app crash reports, the driver's live
// position on the way to the pickup, and trip receipts.
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

const MSA = () => ids.dest('MSA University');
const notes = (phone, type) => sql.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = ?', ids.user(phone), type).n;

let api, t;
beforeEach(async () => { api = freshApp(); t = await tokens(api); });

/** Ahmed posts, Mariam joins, Mahmoud accepts; the clock is moved to 10 minutes before pickup. */
async function acceptedRide() {
  const a = (await as(api, t.ahmed).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA() })).body.request;
  const j = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
  const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.id}/accept`)).body;
  assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).status, 200);
  const first = new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', ride.id).departure_at);
  setNow(new Date(first.getTime() - 10 * 60_000).toISOString());
  return ride;
}
const drv = (rideId, path, body) => as(api, t.mahmoud).post(`/driver/rides/${rideId}/${path}`).send(body ?? {});

describe('password and phone number', () => {
  it('a new password needs the current one and signs out the other phones', async () => {
    const wrong = await as(api, t.ahmed).post('/me/password').send({ currentPassword: 'nope', newPassword: 'NewPassw0rd!' });
    assert.equal(wrong.status, 403, 'a wrong password does not sign the app out');
    assert.equal(wrong.body.error.code, 'WRONG_PASSWORD');
    assert.equal((await as(api, t.ahmed).post('/me/password').send({ currentPassword: 'Passw0rd!', newPassword: 'Passw0rd!' })).body.error.code, 'SAME_PASSWORD');

    const ok = await as(api, t.ahmed).post('/me/password').send({ currentPassword: 'Passw0rd!', newPassword: 'NewPassw0rd!' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await as(api, t.ahmed).get('/me')).status, 401, 'the old sign-in no longer works');
    assert.equal((await as(api, ok.body.token).get('/me')).status, 200, 'this phone stays signed in');
    assert.equal((await api.post('/auth/login').send({ phone: PHONES.ahmed, password: 'NewPassw0rd!' })).status, 200);
    assert.equal(notes(PHONES.ahmed, 'password_changed'), 1);
  });

  it('a new phone number is confirmed with a code sent to it', async () => {
    const newPhone = '01099998888';
    assert.equal((await as(api, t.ahmed).post('/me/phone/code').send({ phone: newPhone, password: 'bad' })).body.error.code, 'WRONG_PASSWORD');
    assert.equal((await as(api, t.ahmed).post('/me/phone/code').send({ phone: PHONES.mariam, password: 'Passw0rd!' })).body.error.code, 'PHONE_TAKEN');
    assert.equal((await as(api, t.ahmed).post('/me/phone/code').send({ phone: PHONES.ahmed, password: 'Passw0rd!' })).body.error.code, 'SAME_PHONE');

    const sent = await as(api, t.ahmed).post('/me/phone/code').send({ phone: newPhone, password: 'Passw0rd!' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.ok(sent.body.devCode, 'test server shows the code');
    assert.equal((await as(api, t.ahmed).post('/me/phone').send({ phone: newPhone, password: 'Passw0rd!', code: sent.body.devCode === '000000' ? '111111' : '000000' })).body.error.code, 'CODE_INVALID');
    const done = await as(api, t.ahmed).post('/me/phone').send({ phone: newPhone, password: 'Passw0rd!', code: sent.body.devCode });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.phone, newPhone);
    assert.equal((await api.post('/auth/login').send({ phone: newPhone, password: 'Passw0rd!' })).status, 200, 'signs in with the new number');
    assert.equal((await api.post('/auth/login').send({ phone: PHONES.ahmed, password: 'Passw0rd!' })).status, 401, 'not with the old one');
    assert.equal(notes(newPhone, 'phone_changed'), 1);
  });
});

describe('admin search', () => {
  it('finds people of any status by name, phone, national ID or account number', async () => {
    const find = async (q) => (await as(api, t.admin).get('/admin/users').query({ q })).body.map((u) => u.fullName);
    assert.deepEqual(await find('mariam'), ['Mariam Adel']);
    assert.deepEqual(await find('0102222'), ['Mariam Adel'], 'part of the phone');
    assert.ok((await find('Salma')).length === 1, 'pending accounts too');
    const mahmoud = sql.one('SELECT id, full_name FROM users WHERE phone = ?', PHONES.mahmoud);
    assert.deepEqual(await find(String(mahmoud.id)), [mahmoud.full_name], 'account number');
    assert.equal((await find('%')).length, 0, 'wildcards are taken literally');
    assert.equal((await as(api, t.ahmed).get('/admin/users').query({ q: 'a' })).status, 403);
  });
});

describe('app crash reports', () => {
  it('stores reports from the app and shows them to the admin', async () => {
    const r = await as(api, t.ahmed).post('/app-errors').send({ message: 'Cannot read properties of undefined', platform: 'android', screen: '/passenger/book', fatal: true, appVersion: '1.0.0' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await api.post('/app-errors').send({ message: 'Cannot read properties of undefined', platform: 'android' });
    assert.equal((await api.post('/app-errors').send({ message: 'x', platform: 'windows' })).status, 400);
    assert.equal(sql.one('SELECT user_id FROM app_errors ORDER BY id LIMIT 1').user_id, ids.user(PHONES.ahmed));

    const seen = (await as(api, t.admin).get('/admin/app-errors')).body;
    assert.equal(seen.lastWeek, 2);
    assert.equal(seen.latest[0].count, 2);
    assert.equal(seen.latest[0].crashed, true);
    assert.equal((await as(api, t.ahmed).get('/admin/app-errors')).status, 403);
  });
});

describe("the driver's live position", () => {
  it('is shown to waiting passengers only, and stops once they are in the car', async () => {
    const ride = await acceptedRide();
    const where = { lat: 29.98, lng: 30.94 };
    assert.equal((await drv(ride.id, 'location', where)).body.shared, true);
    const seen = (await as(api, t.ahmed).get(`/passenger/rides/${ride.id}`)).body.driverLocation;
    assert.equal(seen.lat, where.lat);
    assert.ok(seen.distanceKm > 0, 'distance to the pickup');
    assert.equal((await as(api, t.omar).post(`/driver/rides/${ride.id}/location`).send(where)).status, 403, 'only drivers');
    assert.equal((await as(api, t.hany).post(`/driver/rides/${ride.id}/location`).send(where)).body.error.code, 'NOT_YOUR_RIDE');

    // An old position is not shown (the driver closed the app).
    const first = new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', ride.id).departure_at);
    setNow(new Date(first.getTime() - 4 * 60_000).toISOString());
    assert.equal((await as(api, t.ahmed).get(`/passenger/rides/${ride.id}`)).body.driverLocation, null, 'older than 5 minutes');

    await drv(ride.id, 'location', where);
    await drv(ride.id, 'stops/1/arrive');
    for (const p of [PHONES.ahmed, PHONES.mariam]) await drv(ride.id, `passengers/${ids.user(p)}/board`);
    assert.equal((await as(api, t.ahmed).get(`/passenger/rides/${ride.id}`)).body.driverLocation, null, 'in the car: no longer shown');
    assert.equal((await drv(ride.id, 'location', where)).body.shared, false);
  });

  it('is not stored more than an hour before pickup', async () => {
    const ride = await acceptedRide();
    const first = new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', ride.id).departure_at);
    setNow(new Date(first.getTime() - 90 * 60_000).toISOString());
    assert.equal((await drv(ride.id, 'location', { lat: 29.98, lng: 30.94 })).body.shared, false);
    assert.equal(sql.one('SELECT driver_lat FROM shared_rides WHERE id = ?', ride.id).driver_lat, null);
  });
});

describe('receipts', () => {
  it('passengers get a receipt and the driver a trip statement once the trip is completed', async () => {
    const ride = await acceptedRide();
    assert.equal((await as(api, t.ahmed).get(`/rides/${ride.id}/receipt`)).body.error.code, 'NO_RECEIPT', 'not before the trip');
    await drv(ride.id, 'stops/1/arrive');
    for (const p of [PHONES.ahmed, PHONES.mariam]) await drv(ride.id, `passengers/${ids.user(p)}/board`);
    await drv(ride.id, 'start');
    assert.equal((await drv(ride.id, 'complete')).body.status, 'completed');

    const r = (await as(api, t.ahmed).get(`/rides/${ride.id}/receipt`)).body;
    const seat = sql.one('SELECT fare_share FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, ids.user(PHONES.ahmed));
    assert.equal(r.kind, 'passenger');
    assert.equal(r.total, seat.fare_share / 100);
    assert.equal(r.lines[0].key, 'half_fare');
    assert.equal(r.lines.at(-1).key, 'service_fee');
    assert.equal(r.lines.reduce((s, l) => s + l.amount, 0), r.total, 'lines add up to the total');
    assert.equal(r.driver.name, sql.one('SELECT full_name FROM users WHERE phone = ?', PHONES.mahmoud).full_name);

    const d = (await as(api, t.mahmoud).get(`/rides/${ride.id}/receipt`)).body;
    assert.equal(d.kind, 'driver');
    assert.equal(d.lines.filter((l) => l.key === 'passenger_paid').length, 2);
    assert.equal(d.lines.find((l) => l.key === 'splitt_fee').amount, -5);
    const fare = sql.one('SELECT total_fare FROM shared_rides WHERE id = ?', ride.id).total_fare / 100;
    assert.equal(d.total, fare - 5, 'the driver keeps the fare minus the EGP 5 fee');
    assert.equal((await as(api, t.nour).get(`/rides/${ride.id}/receipt`)).body.error.code, 'NOT_YOUR_RIDE');
  });
});

