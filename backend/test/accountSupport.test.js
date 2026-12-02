// Delete my account, Help & support, and drivers renewing their licence or changing car.
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { samplePdf } from '../src/lib/sampleDocument.js';
import { remindExpiringLicenses } from '../src/services/driverChangeService.js';
import { as, freshApp, ids, login, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

const MSA = () => ids.dest('MSA University');
const notes = (phone, type) => sql.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = ?', ids.user(phone), type).n;
const PDF = () => samplePdf('Test');

let api, t;
beforeEach(async () => { api = freshApp(); t = await tokens(api); });

async function matchedRide() {
  const a = (await as(api, t.ahmed).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA() })).body.request;
  const j = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
  return (await as(api, t.ahmed).post(`/passenger/join-requests/${j.id}/accept`)).body;
}

describe('delete my account', () => {
  it('removes personal details and ID photos, keeps ride records, and frees the phone number', async () => {
    const omarId = ids.user(PHONES.omar);
    await as(api, t.omar).post('/me/documents/national_id_front').attach('file', PDF(), 'id.pdf');
    const open = (await as(api, t.omar).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA() })).body.request;
    assert.ok(open.id);

    assert.equal((await as(api, t.omar).post('/me/delete').send({ password: 'wrong' })).body.error.code, 'WRONG_PASSWORD', 'password required');
    const del = await as(api, t.omar).post('/me/delete').send({ password: 'Passw0rd!' });
    assert.equal(del.status, 200, JSON.stringify(del.body));

    const u = sql.one('SELECT * FROM users WHERE id = ?', omarId);
    assert.equal(u.full_name, 'Deleted user');
    assert.notEqual(u.phone, PHONES.omar);
    assert.ok(u.deleted_at);
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM user_documents WHERE user_id = ?', omarId).n, 0, 'ID photos deleted');
    assert.equal(sql.one('SELECT status FROM ride_requests WHERE id = ?', open.id).status, 'cancelled', 'open booking cancelled, record kept');

    assert.equal((await as(api, t.omar).get('/me')).status, 401, 'signed out everywhere');
    assert.equal((await api.post('/auth/login').send({ phone: PHONES.omar, password: 'Passw0rd!' })).status, 401);
    assert.ok(!(await as(api, t.admin).get('/admin/users')).body.some((x) => x.id === omarId), 'gone from admin lists');
  });

  it('refuses while a ride is coming up or money is left in the wallet', async () => {
    const ride = await matchedRide();
    const check = (await as(api, t.mariam).get('/me/deletion')).body;
    assert.equal(check.blockers[0].code, 'HAS_UPCOMING_RIDE');
    const r = await as(api, t.mariam).post('/me/delete').send({ password: 'Passw0rd!' });
    assert.equal(r.body.error.code, 'HAS_UPCOMING_RIDE');
    assert.match(r.body.error.message, new RegExp(`#${ride.id}`));

    await as(api, t.nour).post('/wallet/topups').send({ amount: 50 });
    assert.equal((await as(api, t.nour).post('/me/delete').send({ password: 'Passw0rd!' })).body.error.code, 'WALLET_NOT_EMPTY');
    assert.equal((await as(api, t.admin).post('/me/delete').send({ password: 'Passw0rd!' })).body.error.code, 'ADMIN_ACCOUNT');
  });
});

describe('help and support', () => {
  it('a passenger reports a lost item on their ride and the team answers', async () => {
    const ride = await matchedRide();
    const other = await as(api, t.nour).post('/support').send({ category: 'lost_item', rideId: ride.id, message: 'I left my bag' });
    assert.equal(other.body.error.code, 'NOT_YOUR_RIDE', "only about one's own rides");

    const tk = await as(api, t.mariam).post('/support').send({ category: 'lost_item', rideId: ride.id, message: 'I left my blue umbrella in the car.' });
    assert.equal(tk.status, 201, JSON.stringify(tk.body));
    assert.equal(notes(PHONES.admin, 'support_new'), 1);

    const inbox = (await as(api, t.admin).get('/admin/support')).body;
    assert.equal(inbox[0].user.name, 'Mariam Adel');
    assert.equal(inbox[0].rideId, ride.id);
    const reply = await as(api, t.admin).post(`/admin/support/${tk.body.id}/reply`).send({ message: 'The driver has it and will call you.' });
    assert.equal(reply.body.status, 'answered');
    assert.equal(notes(PHONES.mariam, 'support_reply'), 1);

    const mine = (await as(api, t.mariam).get('/support')).body;
    assert.deepEqual(mine.tickets[0].messages.map((m) => m.fromTeam), [false, true]);
    assert.equal(mine.contacts.phone, null, 'no contacts until the company sets them');
    const more = await as(api, t.mariam).post(`/support/${tk.body.id}/messages`).send({ message: 'Thank you, got it back.' });
    assert.equal(more.body.status, 'open');
    assert.equal((await as(api, t.mariam).post(`/support/${tk.body.id}/close`)).body.status, 'closed');
    assert.equal((await as(api, t.nour).post(`/support/${tk.body.id}/messages`).send({ message: 'Hello there' })).status, 404, "nobody else's");
  });
});

describe('driver licence and car', () => {
  it('an expired licence stops new rides until the renewed one is approved', async () => {
    const mahmoud = ids.user(PHONES.mahmoud);
    sql.run("UPDATE driver_profiles SET license_expiry = '2026-03-11' WHERE user_id = ?", mahmoud); // ends today
    const ride = await matchedRide(); // tomorrow
    assert.equal((await as(api, t.mahmoud).get('/driver/available')).body.length, 0, 'not offered after the licence ends');
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).body.error.code, 'LICENSE_EXPIRED');

    remindExpiringLicenses();
    remindExpiringLicenses();
    assert.equal(notes(PHONES.mahmoud, 'license_expiring'), 1, 'reminded once');

    const noPhoto = await as(api, t.mahmoud).post('/driver/changes/license').field('licenseNumber', 'DL-998877').field('licenseExpiry', '2030-01-31');
    assert.equal(noPhoto.body.error.code, 'FILE_REQUIRED');
    const sent = await as(api, t.mahmoud).post('/driver/changes/license')
      .field('licenseNumber', 'DL-998877').field('licenseExpiry', '2030-01-31').attach('file', PDF(), 'licence.pdf');
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.equal(sent.body.license.status, 'pending');
    assert.deepEqual((await as(api, t.mahmoud).get('/me')).body.driver.pendingChanges, ['license']);
    assert.equal(notes(PHONES.admin, 'driver_change_new'), 1);

    const pending = (await as(api, t.admin).get('/admin/driver-changes')).body;
    assert.equal(pending[0].current.licenseExpiry, '2026-03-11');
    assert.equal(pending[0].details.licenseExpiry, '2030-01-31');
    const doc = await as(api, t.admin).get(`/admin/driver-changes/${pending[0].id}/document`);
    assert.equal(doc.status, 200);
    assert.equal((await as(api, t.admin).post(`/admin/driver-changes/${pending[0].id}/decide`).send({ approve: true })).status, 200);
    assert.equal(notes(PHONES.mahmoud, 'driver_change_approved'), 1);

    assert.equal(sql.one('SELECT license_expiry FROM driver_profiles WHERE user_id = ?', mahmoud).license_expiry, '2030-01-31');
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).status, 200, 'accepts again');
  });

  it('a new car is checked first; a rejection needs a note and the old car stays', async () => {
    const mahmoud = ids.user(PHONES.mahmoud);
    const taken = sql.one('SELECT plate_number FROM driver_profiles WHERE user_id = ?', ids.user(PHONES.hany)).plate_number;
    const dup = await as(api, t.mahmoud).post('/driver/changes/vehicle').field('vehicleMake', 'Kia').field('vehicleModel', 'Cerato')
      .field('vehicleYear', '2022').field('vehicleColor', 'Grey').field('plateNumber', taken).attach('file', PDF(), 'v.pdf');
    assert.equal(dup.body.error.code, 'PLATE_TAKEN');

    const sent = await as(api, t.mahmoud).post('/driver/changes/vehicle').field('vehicleMake', 'Kia').field('vehicleModel', 'Cerato')
      .field('vehicleYear', '2022').field('vehicleColor', 'Grey').field('plateNumber', 'abc 123').attach('file', PDF(), 'v.pdf');
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.equal(sent.body.vehicle.details.plateNumber, 'ABC 123');
    assert.equal((await as(api, t.mahmoud).get('/me')).body.driver.vehicle.make, 'Toyota', 'old car until approved');

    const id = (await as(api, t.admin).get('/admin/driver-changes')).body[0].id;
    assert.equal((await as(api, t.admin).post(`/admin/driver-changes/${id}/decide`).send({ approve: false })).body.error.code, 'NOTE_REQUIRED');
    await as(api, t.admin).post(`/admin/driver-changes/${id}/decide`).send({ approve: false, note: 'The photo is blurry.' });
    const mine = (await as(api, t.mahmoud).get('/driver/changes')).body;
    assert.equal(mine.vehicle.status, 'rejected');
    assert.equal(mine.vehicle.note, 'The photo is blurry.');
    assert.equal(sql.one('SELECT vehicle_make FROM driver_profiles WHERE user_id = ?', mahmoud).vehicle_make, 'Toyota');
    assert.equal(notes(PHONES.mahmoud, 'driver_change_rejected'), 1);

    // Sent again and approved: passengers see the new car.
    await as(api, t.mahmoud).post('/driver/changes/vehicle').field('vehicleMake', 'Kia').field('vehicleModel', 'Cerato')
      .field('vehicleYear', '2022').field('vehicleColor', 'Grey').field('plateNumber', 'ABC 123').attach('file', PDF(), 'v.pdf');
    const again = (await as(api, t.admin).get('/admin/driver-changes')).body[0].id;
    await as(api, t.admin).post(`/admin/driver-changes/${again}/decide`).send({ approve: true });
    const me = (await as(api, await login(api, PHONES.mahmoud)).get('/me')).body;
    assert.equal(me.driver.vehicle.make, 'Kia');
    assert.equal(me.driver.vehicle.plateNumber, 'ABC 123');
    assert.ok(me.documents.some((d) => d.type === 'vehicle_license'));
  });
});
