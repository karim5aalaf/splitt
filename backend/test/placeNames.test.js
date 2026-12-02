import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { arabicText, render } from '../src/i18n/notifications.js';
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

  it('admins set Arabic names when adding a place, or later', async () => {
    const area = (await as(api, t.admin).get('/admin/areas')).body.find((a) => a.name === 'Al Hosary');
    assert.equal(area.nameAr, 'الحصري');
    const cp = await as(api, t.admin).post('/admin/checkpoints').send({ areaId: area.id, name: 'Test Gate', nameAr: 'بوابة الاختبار', lat: 29.977, lng: 30.945 });
    assert.equal(cp.status, 201, JSON.stringify(cp.body));
    assert.equal(cp.body.nameAr, 'بوابة الاختبار');
    assert.equal((await as(api, t.admin).post('/admin/place-names').send({ en: 'Test Gate', ar: 'البوابة الجديدة' })).status, 200);
    const ar = (await api.get('/meta').set('Accept-Language', 'ar')).body;
    assert.ok(ar.checkpoints.some((c) => c.name === 'البوابة الجديدة'));
    await as(api, t.admin).post('/admin/place-names').send({ en: 'Test Gate', ar: '' });
    assert.ok((await api.get('/meta').set('Accept-Language', 'ar')).body.checkpoints.some((c) => c.name === 'Test Gate'), 'an empty Arabic name falls back to English');
  });

  it('alerts follow the language the user picks now, with Arabic digits and counts', async () => {
    const r = await as(api, t.mariam).post('/passenger/requests')
      .send({ travelDate: TOMORROW, arrivalTime: '09:00', destinationId: ids.dest('MSA University') });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await as(api, t.ahmed).post('/passenger/join-requests').send({ targetRequestId: r.body.request.id })).status, 201);
    const en = (await as(api, t.mariam).get('/notifications')).body.items[0];
    assert.equal(en.title, 'A passenger wants to share your ride');
    await as(api, t.mariam).patch('/me').send({ language: 'ar' });
    const ar = (await as(api, t.mariam).get('/notifications')).body.items[0];
    assert.equal(ar.title, 'راكب يريد مشاركة رحلتك');
    assert.match(ar.body, /مسجد الحصري/);
    assert.equal(arabicText('انتظرك السائق 7 دقيقة'), 'انتظرك السائق ٧ دقائق');
    assert.equal(arabicText('1 دقيقة · 2 ساعة · 15 دقيقة · 5 يوم'), 'دقيقة واحدة · ساعتان · ١٥ دقيقة · ٥ أيام');
    assert.equal(render('sos_alert', 'ar', { rideId: 12, name: 'مريم' }).title, '🚨 استغاثة في الرحلة رقم ١٢');
  });

  it('Arabic search finds Splitt destinations', async () => {
    const s = await as(api, t.mariam).get('/places/search').query({ q: 'القاهرة', purpose: 'destination' });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.ok(s.body.results.some((x) => x.destinationId === ids.dest('Cairo University')));
  });
});
