import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { runScheduledJobs } from '../src/services/expiryService.js';
import { as, freshApp, ids, PHONES, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

let api, t;
const MSA = () => ids.dest('MSA University');
const book = (tok, body = {}) =>
  as(api, tok).post('/passenger/requests').send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: MSA(), ...body });

beforeEach(async () => { api = freshApp(); t = await tokens(api); });

describe('round trip', () => {
  it('one booking creates the way there and the way back to your meeting point', async () => {
    const r = await book(t.ahmed, { returnArrivalTime: '16:00' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const back = r.body.returnRequest;
    assert.ok(back, 'the way back is booked too');
    assert.equal(back.returnOf, r.body.request.id);
    assert.equal(back.arrivalTime, '16:00');
    assert.equal(back.destination.name, r.body.request.proposedCheckpoint.name, 'back to the meeting point near home');

    const m = await book(t.mariam, { returnArrivalTime: '16:00' });
    assert.ok(m.body.returnMatches.some((x) => x.id === back.id), 'others coming back at the same time are suggested');
    assert.ok(m.body.suggestedMatches.some((x) => x.id === r.body.request.id));
    // The way back starts where they are: at the university, not at the meeting point they are going to.
    assert.equal(back.proposedCheckpoint.name, 'MSA University');
    const pair = m.body.returnMatches.find((x) => x.id === back.id);
    assert.equal(pair.pairPreview.checkpoint.name, 'MSA University');
    const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: back.id });
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    assert.equal(ride.checkpoint.name, 'MSA University');
    assert.equal(ride.wayBack, true);
    assert.equal(ride.pickupChange.allowed, false, 'the way back cannot switch to a home pickup');
    // Pickup points made for the way back are never offered as everyday meeting points.
    const out = (await book(t.omar, { travelDate: TOMORROW, arrivalTime: '11:00' })).body.request;
    assert.notEqual(out.proposedCheckpoint.name, 'MSA University');
  });

  it('the way back must be at least 1 hour after the way there', async () => {
    const r = await book(t.ahmed, { returnArrivalTime: '09:30' });
    assert.equal(r.body.error.code, 'RETURN_TOO_EARLY');
    assert.equal(sql.one('SELECT COUNT(*) AS n FROM ride_requests').n, 0, 'nothing is booked when the way back fails');
  });

  it('a weekly plan can include the way back', async () => {
    const rec = await as(api, t.ahmed).post('/passenger/recurring').send({
      destinationId: MSA(), areaId: ids.area('Al Hosary'), arrivalTime: '09:00', returnArrivalTime: '16:00', weekdays: [4, 5],
    });
    assert.equal(rec.status, 201, JSON.stringify(rec.body));
    const posted = sql.one('SELECT COUNT(*) AS n FROM ride_requests WHERE passenger_id = ? AND return_of IS NOT NULL', ids.user(PHONES.ahmed)).n;
    assert.ok(posted >= 1, 'return trips are posted with the outbound ones');
  });
});

describe('weekly partner', () => {
  async function shareOnce() {
    const a = (await book(t.ahmed)).body.request;
    const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    sql.run("UPDATE shared_rides SET status = 'completed', completed_at = ? WHERE id = ?", new Date().toISOString(), ride.id); // they rode together
    return ride;
  }

  it('after one shared ride, partners are matched automatically every week', async () => {
    const ride = await shareOnce();
    const p = await as(api, t.mariam).post(`/passenger/rides/${ride.id}/weekly-partner`).send({ weekdays: [5] }); // Fridays
    assert.equal(p.status, 201, JSON.stringify(p.body));
    const incoming = (await as(api, t.ahmed).get('/passenger/partnerships')).body;
    assert.equal(incoming[0].direction, 'incoming');
    assert.equal(sql.one("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = 'partner_proposed'", ids.user(PHONES.ahmed)).n, 1);

    const ok = await as(api, t.ahmed).post(`/passenger/partnerships/${p.body.id}/accept`);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.status, 'active');
    // Friday 2026-03-13 is within the 2-day posting window: both trips posted and matched together.
    const fri = sql.one(`SELECT r.* FROM shared_rides r WHERE r.travel_date = '2026-03-13'`);
    assert.ok(fri, 'Friday ride booked automatically');
    assert.deepEqual([fri.passenger_a_id, fri.passenger_b_id].sort(), [ids.user(PHONES.ahmed), ids.user(PHONES.mariam)].sort());
    assert.equal(sql.one("SELECT COUNT(*) AS n FROM notifications WHERE type = 'partner_matched'").n, 2);

    // Next week too, through the minute job.
    setNow('2026-03-18T10:00:00Z');
    await runScheduledJobs();
    assert.ok(sql.one("SELECT 1 AS x FROM shared_rides WHERE travel_date = '2026-03-20'"), 'next Friday booked as well');
  });

  it('either partner can stop; later trips stay open for others', async () => {
    const ride = await shareOnce();
    const p = (await as(api, t.mariam).post(`/passenger/rides/${ride.id}/weekly-partner`).send({ weekdays: [5] })).body;
    await as(api, t.ahmed).post(`/passenger/partnerships/${p.id}/accept`);
    assert.equal((await as(api, t.mariam).post(`/passenger/partnerships/${p.id}/end`)).status, 200);
    setNow('2026-03-18T10:00:00Z');
    await runScheduledJobs();
    assert.equal(sql.one("SELECT COUNT(*) AS n FROM shared_rides WHERE travel_date = '2026-03-20'").n, 0);
    assert.equal(sql.one("SELECT COUNT(*) AS n FROM ride_requests WHERE travel_date = '2026-03-20' AND status = 'open'").n, 2);
  });

  it('no invitation before the trip together is completed', async () => {
    const a = (await book(t.ahmed)).body.request;
    const j = await as(api, t.mariam).post('/passenger/join-requests').send({ targetRequestId: a.id });
    const ride = (await as(api, t.ahmed).post(`/passenger/join-requests/${j.body.id}/accept`)).body;
    assert.equal((await as(api, t.mariam).post(`/passenger/rides/${ride.id}/weekly-partner`).send({ weekdays: [5] })).body.error.code, 'RIDE_NOT_SHARED');
  });

  it('only one invitation at a time; only someone you rode with', async () => {
    const ride = await shareOnce();
    assert.equal((await as(api, t.mariam).post(`/passenger/rides/${ride.id}/weekly-partner`).send({ weekdays: [0] })).status, 201);
    assert.equal((await as(api, t.ahmed).post(`/passenger/rides/${ride.id}/weekly-partner`).send({ weekdays: [1] })).body.error.code, 'ALREADY_PARTNERS');
    assert.equal((await as(api, t.omar).post(`/passenger/rides/${ride.id}/weekly-partner`).send({ weekdays: [1] })).status, 403);
  });
});
