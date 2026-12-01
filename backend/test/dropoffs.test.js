import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { extraDistanceCharge } from '../src/domain/fare.js';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

let api, t;
const MSA = () => ids.dest('MSA University');
/** A second place about 2 km north of MSA (nearby) and one about 5 km away (too far). */
function addDestinations() {
  sql.run("INSERT INTO destinations (name, address, lat, lng) VALUES ('MSA Business Park', 'Near MSA', 30.015, 30.96)");
  sql.run("INSERT INTO destinations (name, address, lat, lng) VALUES ('October Far Office', 'Far away', 30.042, 30.96)");
}
const book = (tok, destinationId, body = {}) =>
  as(api, tok).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId, ...body });

beforeEach(async () => { api = freshApp(); t = await tokens(api); addDestinations(); });

describe('nearby destinations: two drop-offs', () => {
  it('matches passengers going to places within 3 km and shows each one their own share', async () => {
    sql.run("UPDATE users SET payment_method = 'wallet' WHERE id = ?", ids.user(PHONES.mariam));
    sql.run("INSERT INTO wallet_transactions (user_id, kind, amount, created_at) VALUES (?, 'topup', 30000, '2026-03-11T10:00:00Z')", ids.user(PHONES.mariam));
    const a = (await book(t.ahmed, MSA())).body.request;
    const m = await book(t.mariam, ids.dest('MSA Business Park'));
    assert.equal(m.status, 201, JSON.stringify(m.body));
    const card = m.body.suggestedMatches.find((x) => x.id === a.id);
    assert.ok(card, 'Ahmed (MSA) is suggested to Mariam (Business Park, ~2 km away)');
    assert.ok(card.pairPreview.dropoff, 'two drop-offs are explained');
    assert.equal(card.pairPreview.fare.myShare, card.pairPreview.fare.perPassenger + card.pairPreview.fare.myExtra);

    const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id, myRequestId: m.body.request.id });
    assert.equal(j.status, 201, JSON.stringify(j.body));
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    assert.equal(ride.dropoffs.length, 2);
    assert.deepEqual(ride.dropoffs.map((d) => d.order), [1, 2]);

    // The second passenger pays the distance beyond the first free km; the first pays exactly half.
    const seats = sql.one('SELECT SUM(extra_fare) AS e, MIN(extra_fare) AS lo FROM ride_seats WHERE ride_id = ?', ride.id);
    const row = sql.one('SELECT * FROM shared_rides WHERE id = ?', ride.id);
    assert.equal(seats.lo, 0);
    assert.equal(row.extras_fare, seats.e);
    const secondKm = sql.one('SELECT second_leg_km FROM match_requests WHERE id = ?', j.body.id).second_leg_km;
    assert.equal(seats.e, extraDistanceCharge(Math.max(0, secondKm - 1)));
    assert.ok(seats.e >= 500, 'about 2 km apart → at least EGP 5 extra');
    assert.equal(ride.fare.total, (row.total_fare + row.extras_fare) / 100);

    // Each passenger's wallet hold / cash amount is half plus their own extra.
    for (const s of ride.seating) {
      const expected = row.passenger_share / 100 + s.extraFare;
      assert.equal(s.fareShare, expected);
    }
    const mariamHold = sql.one("SELECT amount FROM wallet_transactions WHERE user_id = ? AND ride_id = ? AND kind = 'hold'", ids.user(PHONES.mariam), ride.id);
    const mariamSeat = ride.seating.find((s) => s.passengerId === ids.user(PHONES.mariam));
    assert.equal(-mariamHold.amount, Math.round(mariamSeat.fareShare * 100), 'Mariam (wallet) has her own share reserved');

    // The driver sees both drop-offs and earns the extras.
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).status, 200);
    const drv = (await as(api, t.mahmoud).get(`/driver/rides/${ride.id}`)).body;
    assert.equal(drv.dropoffs.length, 2);
    assert.equal(drv.fare.driverNet, (row.driver_net + row.extras_fare) / 100);
  });

  it('never matches destinations more than 3 km apart', async () => {
    const a = (await book(t.ahmed, MSA())).body.request;
    const o = await book(t.mariam, ids.dest('October Far Office'));
    assert.equal(o.body.suggestedMatches.length, 0);
    const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id, myRequestId: o.body.request.id });
    assert.equal(j.body.error.code, 'DESTINATION_MISMATCH');
  });

  it('keeps one drop-off and an exact 50/50 split for the same destination', async () => {
    const a = (await book(t.ahmed, MSA())).body.request;
    const m = (await book(t.mariam, MSA())).body;
    assert.equal(m.suggestedMatches[0].pairPreview.dropoff, null);
    assert.equal(m.suggestedMatches[0].pairPreview.fare.myExtra, 0);
    const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id, myRequestId: m.request.id });
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    assert.equal(ride.dropoffs.length, 1);
    assert.equal(ride.fare.extras, 0);
    assert.equal(ride.seating[0].fareShare, ride.seating[1].fareShare);
  });

  it('a passenger travelling alone after a no-show pays the shared fare plus their own extra', async () => {
    const a = (await book(t.ahmed, MSA())).body.request;
    const m = (await book(t.mariam, ids.dest('MSA Business Park'))).body;
    const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id, myRequestId: m.request.id });
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).status, 200);
    const pickup = new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', ride.id).departure_at);
    setNow(new Date(pickup.getTime() - 15 * 60_000).toISOString());
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/arrive`)).status, 200);
    setNow(new Date(pickup.getTime() + 10 * 60_000).toISOString());
    const mariam = ids.user(PHONES.mariam);
    const ahmed = ids.user(PHONES.ahmed);
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/passengers/${ahmed}/no-show`)).status, 200);
    const r = await as(api, t.mariam).post(`/passenger/rides/${ride.id}/solo`).send({ accept: true, payCash: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = sql.one('SELECT total_fare FROM shared_rides WHERE id = ?', ride.id);
    const seat = sql.one('SELECT fare_share, extra_fare FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, mariam);
    assert.equal(seat.fare_share, row.total_fare + seat.extra_fare);
  });
});
