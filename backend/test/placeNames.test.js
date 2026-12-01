import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { as, freshApp, ids, setNow, sql, tokens, TOMORROW } from './helpers.js';

after(() => setNow(null));

let api, t;
beforeEach(async () => { api = freshApp(); t = await tokens(api); });

describe('place names in Arabic', () => {
  it('public data follows the app language; admin screens keep English', async () => {
    const ar = (await api.get('/meta').set('Accept-Language', 'ar')).body;
    assert.ok(ar.areas.some((a) => a.name === 'الحصري'));
    assert.ok(ar.destinations.some((d) => d.name === 'جامعة القاهرة'));
    const en = (await api.get('/meta')).body;
    assert.ok(en.areas.some((a) => a.name === 'Al Hosary'));
    sql.run("UPDATE users SET language = 'ar' WHERE role = 'admin'");
    const areas = (await as(api, t.admin).get('/admin/areas')).body;
    assert.ok(areas.some((a) => a.name === 'Al Hosary'), 'admins edit the English originals');
  });

  it("an Arabic user's trips and notifications name places in Arabic", async () => {
    sql.run("UPDATE users SET language = 'ar' WHERE phone = '01022222222'"); // Mariam
    const r = await as(api, t.mariam).post('/passenger/requests')
      .send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: ids.dest('MSA University') });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.request.destination.name, 'جامعة MSA');
    assert.equal(r.body.request.proposedCheckpoint.name, 'مسجد الحصري – البوابة الرئيسية');
    const j = await as(api, t.ahmed).post('/passenger/join-requests').send({ targetRequestId: r.body.request.id });
    assert.equal(j.status, 201, JSON.stringify(j.body));
    const n = sql.one("SELECT body FROM notifications WHERE type = 'match_request_received' ORDER BY id DESC LIMIT 1");
    assert.match(n.body, /مسجد الحصري/);
  });

  it('Arabic search finds Splitt destinations', async () => {
    const s = await as(api, t.mariam).get('/places/search').query({ q: 'القاهرة', purpose: 'destination' });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.ok(s.body.results.some((x) => x.destinationId === ids.dest('Cairo University')));
  });
});
