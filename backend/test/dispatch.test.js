// Late driver dispatch (owner decision): passengers book 12 h – 7 days ahead, but a matched ride is
// shown to drivers only from 2 hours before pickup. 45 minutes before, still without a driver, Splitt
// adds an EGP 10 bonus (paid on completion); 30 minutes before, the ride expires.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { runExpiry } from '../src/services/expiryService.js';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

const MSA = () => ids.dest('MSA University');
const notes = (phone, type) => sql.one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = ?', ids.user(phone), type).n;
const at = (date, minutes) => new Date(date.getTime() + minutes * 60_000).toISOString();

let api, t;
beforeEach(async () => { api = freshApp({ lateDispatch: true }); t = await tokens(api); });

async function matchedRide() {
  const a = (await as(api, t.ahmed).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA() })).body.request;
  const j = (await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id })).body;
  const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.id}/accept`)).body;
  return { ride, pickup: new Date(ride.departureAt) };
}

describe('late driver dispatch', () => {
  it('hides a matched ride from drivers until 2 hours before pickup, then opens it and tells them', async () => {
    const { ride, pickup } = await matchedRide();
    assert.equal(ride.opensToDriversAt, at(pickup, -120));
    assert.equal((await as(api, t.mahmoud).get('/driver/available')).body.length, 0, 'hidden the day before');
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).body.error.code, 'NOT_OPEN_YET');
    assert.equal(notes(PHONES.mahmoud, 'ride_available'), 0, 'drivers are not pinged a day early');

    setNow(at(pickup, -121));
    runExpiry();
    assert.equal(notes(PHONES.mahmoud, 'ride_available'), 0);
    setNow(at(pickup, -119));
    runExpiry();
    assert.equal(notes(PHONES.mahmoud, 'ride_available'), 1, 'opened 2 h before pickup');
    runExpiry();
    assert.equal(notes(PHONES.mahmoud, 'ride_available'), 1, 'only once');
    const list = (await as(api, t.mahmoud).get('/driver/available')).body;
    assert.deepEqual(list.map((r) => r.id), [ride.id]);
    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).status, 200);
  });

  it('adds an EGP 10 bonus at 45 minutes, pays it on completion, and expires at 30 minutes', async () => {
    const { ride, pickup } = await matchedRide();
    setNow(at(pickup, -46));
    runExpiry();
    assert.equal(notes(PHONES.mahmoud, 'ride_bonus'), 0);
    setNow(at(pickup, -44));
    runExpiry();
    assert.equal(notes(PHONES.mahmoud, 'ride_bonus'), 1, 'drivers told about the bonus');
    const card = (await as(api, t.mahmoud).get('/driver/available')).body[0];
    assert.equal(card.driverBonus, 10);

    assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/accept`)).status, 200);
    for (const step of ['arrive']) assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/${step}`)).status, 200);
    setNow(at(pickup, 1));
    for (const p of [PHONES.ahmed, PHONES.mariam]) await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/passengers/${ids.user(p)}/board`);
    for (const step of ['start', 'complete']) assert.equal((await as(api, t.mahmoud).post(`/driver/rides/${ride.id}/${step}`)).status, 200);
    const bonus = sql.one("SELECT amount FROM wallet_transactions WHERE user_id = ? AND reference = 'driver bonus'", ids.user(PHONES.mahmoud));
    assert.equal(bonus.amount, 1000, 'EGP 10 credited to the driver');
    const earn = (await as(api, t.mahmoud).get('/driver/earnings')).body;
    assert.equal(earn.rides[0].bonus, 10);
  });

  it('a ride nobody takes expires 30 minutes before pickup and passengers are told', async () => {
    const { ride, pickup } = await matchedRide();
    setNow(at(pickup, -29));
    runExpiry();
    assert.equal(sql.one('SELECT status FROM shared_rides WHERE id = ?', ride.id).status, 'expired');
    assert.ok(notes(PHONES.ahmed, 'ride_expired') >= 1);
  });

  it('demo mode shows matched rides to drivers right away', async () => {
    config.relaxTripTimeGates = true;
    try {
      const { ride } = await matchedRide();
      assert.equal(notes(PHONES.mahmoud, 'ride_available'), 1);
      assert.deepEqual((await as(api, t.mahmoud).get('/driver/available')).body.map((r) => r.id), [ride.id]);
    } finally {
      config.relaxTripTimeGates = false;
    }
  });
});

describe('database upgrade', () => {
  it('renames departure_time to arrival_time in an existing database without losing rows', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitt-upgrade-'));
    const file = path.join(dir, 'old.db');
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE ride_requests (id INTEGER PRIMARY KEY, passenger_id INTEGER, destination_id INTEGER, area_id INTEGER,
      travel_date TEXT, departure_time TEXT, status TEXT DEFAULT 'open');
      INSERT INTO ride_requests (passenger_id, destination_id, area_id, travel_date, departure_time) VALUES (1, 1, 1, '2026-03-12', '09:00');`);
    old.close();
    openDb(file);
    assert.equal(sql.one('SELECT arrival_time FROM ride_requests WHERE id = 1').arrival_time, '09:00');
    openDb(':memory:');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
