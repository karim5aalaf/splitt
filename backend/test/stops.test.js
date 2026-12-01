import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

let api, t;
const MSA = () => ids.dest('MSA University');
const MARIAM_HOME = { lat: 29.972, lng: 30.95 };
const book = (tok, body = {}) =>
  as(api, tok).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA(), ...body });
const drv = (rideId, path) => as(api, t.mahmoud).post(`/driver/rides/${rideId}/${path}`);
const view = async (rideId) => (await as(api, t.mahmoud).get(`/driver/rides/${rideId}`)).body;
const notes = (phone, type) => sql.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = ?', ids.user(phone), type).n;

beforeEach(async () => { api = freshApp(); t = await tokens(api); });

/** Mariam (home) posts, Ahmed (meeting point, optional other destination) joins → ride accepted by Mahmoud. */
async function twoStopRide(ahmedBody = {}) {
  const m = (await book(t.mariam, { pickupMode: 'home', ...MARIAM_HOME, homeAddress: 'Street 5' })).body.request;
  const a = (await book(t.ahmed, ahmedBody)).body.request;
  const j = await as(api, t.ahmed).post('/passenger/join-requests').send({ targetRequestId: m.id, myRequestId: a.id });
  assert.equal(j.status, 201, JSON.stringify(j.body));
  const ride = (await as(api, t.mariam).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
  assert.equal((await drv(ride.id, 'accept')).status, 200);
  const first = new Date(sql.one('SELECT departure_at FROM shared_rides WHERE id = ?', ride.id).departure_at);
  setNow(new Date(first.getTime() - 10 * 60_000).toISOString());
  return ride;
}

describe('driver trip, stop by stop', () => {
  it('meeting point → home → destination, guided step by step', async () => {
    const ride = await twoStopRide();
    const ahmed = ids.user(PHONES.ahmed);
    const mariam = ids.user(PHONES.mariam);
    assert.deepEqual((await view(ride.id)).nextStep, { action: 'arrive', stop: 1, last: false });

    assert.equal((await drv(ride.id, 'stops/1/arrive')).status, 200);
    assert.equal(notes(PHONES.ahmed, 'ride_status_changed'), 1, 'the meeting-point passenger is told the driver is there');
    assert.equal(notes(PHONES.mariam, 'ride_status_changed'), 0, 'the home passenger is not told yet');
    assert.equal((await drv(ride.id, `passengers/${mariam}/board`)).body.error.code, 'INVALID_STATE', 'cannot board someone at a stop not reached');
    assert.equal((await drv(ride.id, 'stops/2/arrive')).body.error.code, 'PASSENGERS_UNCONFIRMED');
    assert.equal((await drv(ride.id, `passengers/${ahmed}/board`)).status, 200);
    assert.deepEqual((await view(ride.id)).nextStep, { action: 'arrive', stop: 2, last: true });

    const at2 = await drv(ride.id, 'stops/2/arrive');
    assert.equal(at2.status, 200, JSON.stringify(at2.body));
    assert.equal(at2.body.status, 'in_progress', 'leaving the first pickup starts the trip');
    assert.ok(at2.body.pickups[1].arrivedAt);
    assert.equal(notes(PHONES.mariam, 'ride_status_changed'), 1, 'now the home passenger is told');
    assert.equal((await drv(ride.id, `passengers/${mariam}/board`)).status, 200);
    assert.deepEqual((await view(ride.id)).nextStep, { action: 'complete' });
    const done = await drv(ride.id, 'complete');
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.status, 'completed');
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM ride_seats WHERE ride_id = ? AND dropped_at IS NOT NULL', ride.id).n, 2);
  });

  it('two drop-offs: drop the first, then complete at the second', async () => {
    sql.run("INSERT INTO destinations (name, address, lat, lng) VALUES ('MSA Business Park', 'Near MSA', 30.015, 30.96)");
    const ride = await twoStopRide({ destinationId: ids.dest('MSA Business Park') });
    for (const [path] of [['stops/1/arrive']]) assert.equal((await drv(ride.id, path)).status, 200);
    await drv(ride.id, `passengers/${ids.user(PHONES.ahmed)}/board`);
    await drv(ride.id, 'stops/2/arrive');
    await drv(ride.id, `passengers/${ids.user(PHONES.mariam)}/board`);
    const next = (await view(ride.id)).nextStep;
    assert.equal(next.action, 'dropoff');
    assert.equal(next.stop, 1);
    const d1 = await drv(ride.id, 'dropoffs/1/done');
    assert.equal(d1.status, 200, JSON.stringify(d1.body));
    assert.ok(d1.body.dropoffs[0].droppedAt);
    assert.deepEqual(d1.body.nextStep, { action: 'complete' });
    assert.equal((await drv(ride.id, 'complete')).body.status, 'completed');
  });

  it('a no-show at the first stop: the home passenger decides before the driver goes on', async () => {
    const ride = await twoStopRide();
    const ahmed = ids.user(PHONES.ahmed);
    const mariam = ids.user(PHONES.mariam);
    await drv(ride.id, 'stops/1/arrive');
    const ahmedPickup = new Date(sql.one('SELECT pickup_at FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, ahmed).pickup_at);
    setNow(new Date(ahmedPickup.getTime() + 10 * 60_000).toISOString());
    assert.equal((await drv(ride.id, `passengers/${ahmed}/no-show`)).status, 200);
    assert.equal(notes(PHONES.mariam, 'partner_no_show_choice'), 1);
    assert.deepEqual((await view(ride.id)).nextStep, { action: 'wait' });
    assert.equal((await drv(ride.id, 'stops/2/arrive')).body.error.code, 'SOLO_DECISION_PENDING');

    const solo = await as(api, t.mariam).post(`/passenger/rides/${ride.id}/solo`).send({ accept: true });
    assert.equal(solo.status, 200, JSON.stringify(solo.body));
    assert.equal((await drv(ride.id, 'stops/2/arrive')).status, 200);
    assert.equal((await drv(ride.id, `passengers/${mariam}/board`)).status, 200);
    assert.equal((await drv(ride.id, 'complete')).body.status, 'completed');
  });

  it('a no-show cannot be marked before that passenger\'s own pickup time', async () => {
    const ride = await twoStopRide();
    const ahmed = ids.user(PHONES.ahmed);
    const mariam = ids.user(PHONES.mariam);
    await drv(ride.id, 'stops/1/arrive');
    await drv(ride.id, `passengers/${ahmed}/board`);
    await drv(ride.id, 'stops/2/arrive');
    const mariamPickup = new Date(sql.one('SELECT pickup_at FROM ride_seats WHERE ride_id = ? AND passenger_id = ?', ride.id, mariam).pickup_at);
    setNow(new Date(mariamPickup.getTime() - 60_000).toISOString());
    assert.equal((await drv(ride.id, `passengers/${mariam}/no-show`)).body.error.code, 'TOO_EARLY');
  });
});
