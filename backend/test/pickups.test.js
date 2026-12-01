import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { homePickupCharge, planPickups, spotAllowed } from '../src/domain/pickups.js';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

const tariff = { baseFare: 2500, perKm: 600, minFare: 6000, roundTo: 500 };
// A straight-line "road" for the pure tests: 1 unit of lat = 1 km, 2 minutes per km.
const flat = (a, b) => { const km = Math.hypot(a.lat - b.lat, a.lng - b.lng); return { km, min: Math.round(km * 2) }; };
const C = { lat: 0, lng: 0 };
const D = { lat: 10, lng: 0 };

describe('pickup cases (pure rules)', () => {
  it('case 1: both at the meeting point → one stop, no home charge', () => {
    const p = planPickups({ passengers: [{ mode: 'checkpoint' }, { mode: 'checkpoint' }], checkpoint: C, dest: D, tariff }, flat);
    assert.equal(p.stops.length, 1);
    assert.deepEqual(p.stops[0].passengers, [0, 1]);
    assert.deepEqual(p.homeFares, [0, 0]);
    assert.equal(p.routeKm, 10);
  });

  it('case 2: meeting-point passenger first, then home; home pays the extra km (min EGP 5, rounded up to 5)', () => {
    const H = { lat: 0, lng: 2 }; // 2 km sideways from C
    const p = planPickups({ passengers: [{ mode: 'checkpoint' }, { mode: 'home', point: H }], checkpoint: C, dest: D, tariff, stopMinutes: 3 }, flat);
    assert.deepEqual(p.stops.map((s) => s.passengers), [[0], [1]]);
    assert.deepEqual(p.stops.map((s) => s.kind), ['checkpoint', 'home']);
    const extraKm = 2 + Math.hypot(10, 2) - 10;
    assert.equal(p.homeKm[1], Math.round(extraKm * 100) / 100);
    assert.equal(p.homeFares[1], homePickupCharge(extraKm, tariff));
    assert.equal(p.homeFares[1] % 500, 0);
    assert.equal(p.homeFares[0], 0);
    assert.equal(p.stops[1].offsetMin, 4 + 3, 'second pickup: drive 2 km (4 min) + one stop');
  });

  it('home on the way still costs the EGP 5 minimum', () => {
    const p = planPickups({ passengers: [{ mode: 'checkpoint' }, { mode: 'home', point: { lat: 3, lng: 0 } }], checkpoint: C, dest: D, tariff }, flat);
    assert.equal(p.homeFares[1], 500);
  });

  it('case 3: both at home → shorter order, extra shared by distance from the meeting point', () => {
    const near = { lat: 1, lng: 0 };
    const far = { lat: -3, lng: 0 };
    const p = planPickups({ passengers: [{ mode: 'home', point: near }, { mode: 'home', point: far }], checkpoint: C, dest: D, tariff }, flat);
    assert.deepEqual(p.stops.map((s) => s.passengers), [[1], [0]], 'the farther home is collected first');
    assert.ok(p.homeKm[1] > p.homeKm[0], 'the farther home pays more');
    assert.ok(p.homeFares.every((f) => f >= 500));
  });

  it('a different meeting point is allowed only if it keeps the route about as short', () => {
    const H = { lat: 0, lng: 2 };
    assert.equal(spotAllowed({ C, S: { lat: 0, lng: 1 }, H, D }, flat, 1), true);
    assert.equal(spotAllowed({ C, S: { lat: -5, lng: 0 }, H, D }, flat, 1), false);
  });
});

let api, t;
const MSA = () => ids.dest('MSA University');
const MARIAM_HOME = { lat: 29.972, lng: 30.95 };
const AHMED_HOME = { lat: 29.98, lng: 30.938 };
const book = (tok, body = {}) =>
  as(api, tok).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA(), ...body });

beforeEach(async () => { api = freshApp(); t = await tokens(api); });

/** Mariam (home) posts, Ahmed (meeting point) joins, Mariam accepts → ride. */
async function homeRide({ ahmed = {} } = {}) {
  const m = await book(t.mariam, { pickupMode: 'home', ...MARIAM_HOME, homeAddress: '12 Street 5, Al Hosary' });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  const a = (await book(t.ahmed, ahmed)).body;
  const card = a.suggestedMatches.find((x) => x.id === m.body.request.id);
  assert.ok(card, 'Mariam is suggested to Ahmed');
  assert.equal(card.pairPreview.pickup.partnerAtHome, true);
  assert.equal(card.pairPreview.pickup.order, 1, 'the meeting-point passenger is picked up first');
  const j = await as(api, t.ahmed).post('/passenger/join-requests').send({ targetRequestId: m.body.request.id, myRequestId: a.request.id });
  assert.equal(j.status, 201, JSON.stringify(j.body));
  const ride = await as(api, t.mariam).post(`/passenger/join-requests/${j.body.id}/accept`);
  assert.equal(ride.status, 200, JSON.stringify(ride.body));
  return ride.body;
}

describe('home pickup', () => {
  it('needs a home location', async () => {
    const r = await book(t.mariam, { pickupMode: 'home' });
    assert.equal(r.body.error.code, 'HOME_LOCATION_REQUIRED');
  });

  it('meeting point first, then home; the home passenger pays half plus the home charge', async () => {
    const ride = await homeRide();
    assert.equal(ride.pickups.length, 2);
    assert.deepEqual(ride.pickups.map((p) => p.kind), ['checkpoint', 'home']);
    const mariam = ids.user(PHONES.mariam);
    const seat = sql.one('SELECT * FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, mariam);
    const row = sql.one('SELECT * FROM shared_rides WHERE id = ?', ride.id);
    assert.ok(seat.home_fare >= 500 && seat.home_fare % 500 === 0);
    assert.equal(seat.fare_share, row.passenger_share + seat.home_fare);
    assert.equal(ride.mySeat.homeFare, seat.home_fare / 100);
    assert.equal(ride.mySeat.homeAddress, '12 Street 5, Al Hosary', 'Mariam sees her own home');
    assert.ok(new Date(seat.pickup_at) > new Date(row.departure_at), 'Mariam is picked up after Ahmed');
    assert.equal(sql.one('SELECT profile FROM (SELECT saved_home_address AS profile FROM passenger_profiles WHERE user_id = ?)', mariam).profile,
      '12 Street 5, Al Hosary', 'home remembered for next time');
  });

  it('the other passenger never sees the home; the driver sees it only after accepting', async () => {
    const ride = await homeRide();
    const ahmedView = (await as(api, t.ahmed).get(`/passenger/rides/${ride.id}`)).body;
    const raw = JSON.stringify(ahmedView);
    assert.ok(!raw.includes(String(MARIAM_HOME.lat)) && !raw.includes('Street 5'), 'no home position or address for the partner');
    assert.equal(ahmedView.pickups[1].lat, null);

    const before = (await as(api, t.mahmoud).get('/driver/available')).body.find((r) => r.id === ride.id);
    assert.ok(!JSON.stringify(before).includes('Street 5'), 'not before the driver accepts');
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).status, 200);
    const drv = (await as(api, t.mahmoud).get(`/driver/rides/${ride.id}`)).body;
    assert.equal(drv.pickups[1].lat, MARIAM_HOME.lat);
    assert.equal(drv.pickups[1].name, '12 Street 5, Al Hosary');
  });

  it('switching to the meeting point removes the charge; the driver and partner are told; locked 1 hour before', async () => {
    const ride = await homeRide();
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).status, 200);
    const sw = await as(api, t.mariam).post(`/passenger/rides/${ride.id}/pickup`).send({ mode: 'checkpoint' });
    assert.equal(sw.status, 200, JSON.stringify(sw.body));
    assert.equal(sw.body.pickups.length, 1);
    assert.equal(sw.body.mySeat.homeFare, 0);
    assert.equal(sw.body.mySeat.fareShare, sw.body.fare.perPassenger);
    const notes = (phone, type) => sql.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = ?', ids.user(phone), type).n;
    assert.equal(notes(PHONES.ahmed, 'pickup_changed'), 1);
    assert.equal(notes(PHONES.mahmoud, 'pickup_changed_driver'), 1);

    // Back home: allowed until 1 hour before pickup.
    const back = await as(api, t.mariam).post(`/passenger/rides/${ride.id}/pickup`).send({ mode: 'home', ...MARIAM_HOME });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal(back.body.pickups.length, 2);
    const dep = new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', ride.id).departure_at);
    setNow(new Date(dep.getTime() - 59 * 60_000).toISOString());
    const late = await as(api, t.mariam).post(`/passenger/rides/${ride.id}/pickup`).send({ mode: 'checkpoint' });
    assert.equal(late.body.error.code, 'PICKUP_LOCKED');
  });

  it('wallet reservations follow the new share', async () => {
    const mariam = ids.user(PHONES.mariam);
    sql.run("UPDATE users SET payment_method = 'wallet' WHERE id = ?", mariam);
    sql.run("INSERT INTO wallet_transactions (user_id, kind, amount, created_at) VALUES (?, 'topup', 50000, '2026-03-11T10:00:00Z')", mariam);
    const ride = await homeRide();
    const held = () => 0 - sql.one("SELECT COALESCE(SUM(amount),0) AS n FROM wallet_transactions WHERE user_id = ? AND ride_id = ? AND kind IN ('hold','release','adjustment')", mariam, ride.id).n;
    const seatShare = () => sql.one('SELECT fare_share FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, mariam).fare_share;
    assert.equal(held(), seatShare());
    await as(api, t.mariam).post(`/passenger/rides/${ride.id}/pickup`).send({ mode: 'checkpoint' });
    assert.equal(held(), seatShare());
    await as(api, t.mariam).post(`/passenger/rides/${ride.id}/cancel`);
    assert.equal(held(), 0, 'everything released on cancel');
  });

  it('the meeting-point passenger may pick another nearby meeting point while the partner is at home', async () => {
    const ride = await homeRide();
    const spots = (await as(api, t.ahmed).get(`/passenger/rides/${ride.id}/spots`)).body;
    assert.ok(spots.length >= 2);
    const other = spots.find((s) => !s.current && s.allowed);
    assert.ok(other, 'another allowed meeting point exists');
    const r = await as(api, t.ahmed).post(`/passenger/rides/${ride.id}/pickup`).send({ mode: 'spot', checkpointId: other.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.pickups[0].kind, 'spot');
    assert.equal(r.body.pickups[0].checkpointId, other.id);
    // When the partner switches to the meeting point, both meet at the shared one again.
    await as(api, t.mariam).post(`/passenger/rides/${ride.id}/pickup`).send({ mode: 'checkpoint' });
    const after = (await as(api, t.ahmed).get(`/passenger/rides/${ride.id}`)).body;
    assert.equal(after.pickups.length, 1);
    assert.equal(after.pickups[0].kind, 'checkpoint');
  });

  it('home + home: your switch never raises your partner\'s charge', async () => {
    const ride = await homeRide();
    const mariam = ids.user(PHONES.mariam);
    const before = sql.one('SELECT home_fare FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, mariam).home_fare;
    const r = await as(api, t.ahmed).post(`/passenger/rides/${ride.id}/pickup`).send({ mode: 'home', ...AHMED_HOME });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.pickups.length, 2);
    assert.ok(r.body.pickups.every((p) => p.kind === 'home'));
    const afterFare = sql.one('SELECT home_fare FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, mariam).home_fare;
    assert.ok(afterFare <= before, 'Mariam never pays more because Ahmed switched');
    assert.ok(r.body.mySeat.homeFare >= 5);
  });

  it('an open request can switch pickup; join requests sent on the old pickup are closed', async () => {
    const m = (await book(t.mariam)).body.request;
    const a = (await book(t.ahmed)).body.request;
    const j = await as(api, t.ahmed).post('/passenger/join-requests').send({ targetRequestId: m.id, myRequestId: a.id });
    assert.equal(j.status, 201);
    const r = await as(api, t.mariam).post(`/passenger/requests/${m.id}/pickup`).send({ mode: 'home', ...MARIAM_HOME });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.pickupMode, 'home');
    assert.equal(sql.one('SELECT status FROM match_requests WHERE id = ?', j.body.id).status, 'superseded');
  });
});
