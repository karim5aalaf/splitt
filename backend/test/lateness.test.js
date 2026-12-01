import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TODAY_NOON, TOMORROW } from './helpers.js';

after(() => setNow(null));

let api, t;
const MSA = () => ids.dest('MSA University');
const drv = (rideId, path) => as(api, t.mahmoud).post(`/driver/rides/${rideId}/${path}`);
const balance = (phone) => sql.one('SELECT COALESCE(SUM(amount),0) AS b FROM wallet_transactions WHERE user_id = ?', ids.user(phone)).b;
const pickupOf = (rideId) => new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', rideId).departure_at);
const at = (d, min) => setNow(new Date(d.getTime() + min * 60_000).toISOString());

beforeEach(async () => { api = freshApp(); t = await tokens(api); });

/** Ahmed posts, Mariam joins, Ahmed accepts, Mahmoud takes it (both at the meeting point). */
async function ride(day = TOMORROW) {
  setNow(new Date(Date.parse(`${day}T10:00:00Z`) - 86_400_000).toISOString()); // the day before, noon
  const a = (await as(api, t.ahmed).post('/passenger/requests').send({ travelDate: day, arrivalTime: '09:00', destinationId: MSA() })).body.request;
  const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
  assert.equal(j.status, 201, JSON.stringify(j.body));
  const r = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
  assert.equal((await drv(r.id, 'accept')).status, 200);
  return r.id;
}

describe('passenger lateness', () => {
  it('5 free minutes, then EGP 2.50 per minute to the driver (at most 5 minutes)', async () => {
    const id = await ride();
    const p = pickupOf(id);
    at(p, -5);
    await drv(id, 'arrive');
    at(p, 3);
    assert.equal((await drv(id, `passengers/${ids.user(PHONES.ahmed)}/board`)).status, 200);
    at(p, 8);
    assert.equal((await drv(id, `passengers/${ids.user(PHONES.mariam)}/board`)).status, 200);
    const fee = (pid) => sql.one('SELECT late_fee, fare_share FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', id, pid);
    assert.equal(fee(ids.user(PHONES.ahmed)).late_fee, 0, 'within the free minutes');
    assert.equal(fee(ids.user(PHONES.mariam)).late_fee, 750, '3 minutes × EGP 2.50');
    const share = sql.one('SELECT passenger_share FROM shared_rides WHERE id = ?', id).passenger_share;
    assert.equal(fee(ids.user(PHONES.mariam)).fare_share, share + 750, 'paid to the driver with the fare');
  });

  it('waiting counts from the driver\'s arrival when the driver is late; capped at EGP 12.50', async () => {
    const id = await ride();
    const p = pickupOf(id);
    at(p, 4); // driver 4 minutes late: still inside the driver's free 10
    await drv(id, 'arrive');
    at(p, 4 + 20);
    await drv(id, `passengers/${ids.user(PHONES.mariam)}/board`);
    assert.equal(sql.one('SELECT late_fee FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', id, ids.user(PHONES.mariam)).late_fee, 1250);
  });

  it('a no-show only from 10 minutes of waiting', async () => {
    const id = await ride();
    const p = pickupOf(id);
    at(p, -5);
    await drv(id, 'arrive');
    at(p, 9);
    assert.equal((await drv(id, `passengers/${ids.user(PHONES.mariam)}/no-show`)).body.error.code, 'TOO_EARLY');
    at(p, 10);
    assert.equal((await drv(id, `passengers/${ids.user(PHONES.mariam)}/no-show`)).status, 200);
  });
});

describe('driver lateness', () => {
  it('after 10 free minutes the driver pays each waiting passenger EGP 2.50 per minute', async () => {
    const id = await ride();
    at(pickupOf(id), 14);
    assert.equal((await drv(id, 'arrive')).status, 200);
    assert.equal(balance(PHONES.ahmed), 1000, '4 minutes × EGP 2.50');
    assert.equal(balance(PHONES.mariam), 1000);
    assert.equal(balance(PHONES.mahmoud), -2000);
  });

  it('15+ minutes late: passengers cancel free; the driver gets a strike (warning first)', async () => {
    const id = await ride();
    at(pickupOf(id), 14);
    const early = (await as(api, t.ahmed).get(`/passenger/rides/${id}`)).body;
    assert.equal(early.driverLateCancel, false);
    at(pickupOf(id), 15);
    assert.equal((await as(api, t.ahmed).get(`/passenger/rides/${id}`)).body.driverLateCancel, true);
    const c = await as(api, t.ahmed).post(`/passenger/rides/${id}/cancel`);
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(c.body.status, 'cancelled');
    assert.equal(c.body.statusReason, 'driver_no_show');
    const s = sql.one('SELECT * FROM strikes WHERE user_id = ?', ids.user(PHONES.mahmoud));
    assert.equal(s.consequence, 'warning');
    assert.equal(balance(PHONES.mahmoud), 0, 'no fine on a first strike');
  });

  it('strikes over 90 days: 2nd = EGP 50 fine to the passengers, 3rd = suspended; an admin can waive one', async () => {
    const days = ['2026-03-12', '2026-03-13', '2026-03-14'];
    for (const day of days) {
      const id = await ride(day);
      at(pickupOf(id), 61);
      // The minute job: a driver who never arrived 60 minutes after pickup is a no-show.
      await as(api, t.admin).get('/admin/stats');
      const { runExpiry } = await import('../src/services/expiryService.js');
      runExpiry();
      assert.equal(sql.one('SELECT status_reason FROM shared_rides WHERE id = ?', id).status_reason, 'driver_no_show');
    }
    const strikes = sql.one("SELECT GROUP_CONCAT(consequence) AS c FROM (SELECT consequence FROM strikes WHERE user_id = ? ORDER BY id)", ids.user(PHONES.mahmoud)).c;
    assert.equal(strikes, 'warning,fine,suspended');
    assert.equal(balance(PHONES.mahmoud), -10000, 'two EGP 50 fines');
    assert.equal(balance(PHONES.ahmed), 5000, 'EGP 25 from each fine');
    assert.equal(sql.one('SELECT is_active FROM users WHERE id = ?', ids.user(PHONES.mahmoud)).is_active, 0);

    const list = (await as(api, t.admin).get(`/admin/strikes?userId=${ids.user(PHONES.mahmoud)}`)).body;
    assert.equal(list.length, 3);
    const w = await as(api, t.admin).post(`/admin/strikes/${list[0].id}/waive`).send({ note: 'car accident, report seen' });
    assert.equal(w.status, 200, JSON.stringify(w.body));
    assert.ok(w.body.waivedAt);
    assert.equal(balance(PHONES.mahmoud), -5000, 'the waived fine is refunded');
  });

  it('withdrawing within 2 hours of pickup is a strike; earlier is not', async () => {
    const id = await ride();
    at(pickupOf(id), -180);
    assert.equal((await drv(id, 'withdraw')).status, 200);
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM strikes WHERE user_id = ?', ids.user(PHONES.mahmoud)).n, 0);
    const id2 = await ride('2026-03-13');
    at(pickupOf(id2), -60);
    assert.equal((await drv(id2, 'withdraw')).status, 200);
    assert.equal(sql.one("SELECT reason FROM strikes WHERE user_id = ?", ids.user(PHONES.mahmoud)).reason, 'late_withdraw');
  });
});

describe('passenger strikes', () => {
  it('a third no-show within 90 days suspends the passenger', async () => {
    const days = ['2026-03-12', '2026-03-13', '2026-03-14'];
    for (const day of days) {
      sql.run('UPDATE users SET is_active = 1 WHERE id = ?', ids.user(PHONES.mariam));
      const id = await ride(day);
      const p = pickupOf(id);
      at(p, -5);
      await drv(id, 'arrive');
      at(p, 10);
      assert.equal((await drv(id, `passengers/${ids.user(PHONES.mariam)}/no-show`)).status, 200);
      await as(api, t.ahmed).post(`/passenger/rides/${id}/solo`).send({ accept: false });
      // Settle any no-show charge so she can book again.
      const b = balance(PHONES.mariam);
      if (b < 0) sql.run("INSERT INTO wallet_transactions (user_id, kind, amount, created_at) VALUES (?, 'topup', ?, ?)", ids.user(PHONES.mariam), -b, TODAY_NOON);
    }
    const c = sql.one("SELECT GROUP_CONCAT(consequence) AS c FROM (SELECT consequence FROM strikes WHERE user_id = ? ORDER BY id)", ids.user(PHONES.mariam)).c;
    assert.equal(c, 'warning,fine,suspended');
    assert.equal(sql.one('SELECT is_active FROM users WHERE id = ?', ids.user(PHONES.mariam)).is_active, 0);
  });
});
