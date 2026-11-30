import assert from 'node:assert/strict';
import { describe, it, after } from 'node:test';
import { assertBookable, bookableDates, firstBookableDateFor, isValidSlot, matchingDeadline } from '../src/domain/bookingRules.js';
import { cairoClock, isRushHour, planPickup } from '../src/domain/schedule.js';
import { linkKey, meetingCost, selectCheckpoint } from '../src/domain/checkpointSelector.js';

describe('meeting cost (fair detours)', () => {
  // Real OpenStreetMap drive times (minutes) measured for Ahmed (Al Hosary) + Omar (October) → MSA.
  const direct = [5.9, 11.9];
  const onTheWay = meetingCost([2.3, 9.8], 5.4, direct); // Al Hosary Bus Bay
  const behindAhmed = meetingCost([4.2, 5.4], 7.2, direct); // Dar El Fouad: halfway, but backwards for Ahmed
  it('prefers a point on the way over a "halfway" point that sends one passenger backwards', () => {
    assert.ok(onTheWay < behindAhmed, `${onTheWay} should be < ${behindAhmed}`);
  });
  it('a passenger who simply lives further away is not counted as unfairness', () => {
    assert.equal(meetingCost([0, 6], 5, [5, 11]), 0, 'meeting exactly on both direct routes costs nothing');
  });
});
import { estimateTotalFare, extraDistanceCharge, fareView, PLATFORM_FEE_PIASTERS, splitFare, validateTariff, DEFAULT_TARIFF } from '../src/domain/fare.js';
import { planDropoffs } from '../src/domain/dropoffs.js';
import { assignSeats, vehicleFits } from '../src/domain/seating.js';
import { cairoDate, cairoLocalToUtc, setNow } from '../src/lib/clock.js';
import { parseNationalId } from '../src/lib/nationalId.js';

after(() => setNow(null));

describe('fare splitting and fixed platform fee', () => {
  it('splits the brief examples exactly in half', () => {
    assert.equal(splitFare(50000).perPassenger, 25000); // EGP 500 → 250 each
    assert.equal(splitFare(100000).perPassenger, 50000); // EGP 1000 → 500 each
  });

  it('charges the driver exactly EGP 5 regardless of the fare (never a percentage)', () => {
    for (const total of [20000, 50000, 100000, 1000000]) {
      const s = splitFare(total);
      assert.equal(s.platformFee, 500);
      assert.equal(s.driverNet, total - 500);
      assert.equal(s.passengerServiceFee, 0);
      assert.equal(s.perPassenger * 2 + 0, s.total, 'passengers together pay exactly the total');
    }
    assert.equal(PLATFORM_FEE_PIASTERS, 500);
  });

  it('exposes identical numbers to every interface', () => {
    assert.deepEqual(fareView(50000), {
      currency: 'EGP', total: 500, sharedTotal: 500, perPassenger: 250, extras: 0, myExtra: null, myShare: 250,
      passengerServiceFee: 0, platformFee: 5, driverNet: 495,
    });
  });

  it('adds a passenger own extras on top of the even split', () => {
    const v = fareView(20000, { extras: 1500, myExtra: 1500 });
    assert.equal(v.total, 215);
    assert.equal(v.perPassenger, 100);
    assert.equal(v.myShare, 115);
    assert.equal(v.driverNet, 210); // 200 − 5 fee + 15 extra
    assert.equal(fareView(20000, { extras: 1500, myExtra: 0 }).myShare, 100);
  });

  it('charges extra distance at the per-km price, rounded up to EGP 5', () => {
    assert.equal(extraDistanceCharge(0), 0);
    assert.equal(extraDistanceCharge(-1), 0);
    assert.equal(extraDistanceCharge(0.1), 500); // EGP 0.60 → minimum EGP 5
    assert.equal(extraDistanceCharge(1), 1000); // EGP 6 → EGP 10
    assert.equal(extraDistanceCharge(2.5), 1500); // EGP 15
  });

  it('rejects fares that cannot be split or do not cover the fee', () => {
    assert.throws(() => splitFare(10001));
    assert.throws(() => splitFare(500));
    assert.throws(() => splitFare(12.5));
  });

  it('tariff always produces whole-pound totals above the minimum', () => {
    for (const km of [0, 0.3, 7.77, 42, 68.1]) {
      const t = estimateTotalFare(km);
      assert.equal(t % 500, 0);
      assert.ok(t >= DEFAULT_TARIFF.minFare);
      splitFare(t);
    }
    assert.throws(() => validateTariff({ ...DEFAULT_TARIFF, minFare: 400 }));
  });
});

describe('seating rules', () => {
  const m1 = { id: 1, gender: 'male' }, m2 = { id: 2, gender: 'male' };
  const f1 = { id: 3, gender: 'female' }, f2 = { id: 4, gender: 'female' };
  const seatOf = (r, id) => r.seats.find((s) => s.passengerId === id).seat;

  it('male + female → female rear, male front (either order)', () => {
    for (const r of [assignSeats(m1, f1), assignSeats(f1, m1)]) {
      assert.equal(seatOf(r, 1), 'front');
      assert.equal(seatOf(r, 3), 'rear');
    }
  });
  it('two males → one front, one rear', () => {
    const r = assignSeats(m1, m2);
    assert.deepEqual([seatOf(r, 1), seatOf(r, 2)].sort(), ['front', 'rear']);
  });
  it('two females → both rear', () => {
    const r = assignSeats(f1, f2);
    assert.equal(r.requiredFront, 0);
    assert.equal(r.requiredRear, 2);
  });
  it('vehicle capacity check', () => {
    assert.ok(vehicleFits({ front_passenger_seats: 1, rear_seats: 3 }, 0, 2));
    assert.ok(!vehicleFits({ front_passenger_seats: 1, rear_seats: 1 }, 0, 2));
    assert.ok(!vehicleFits({ front_passenger_seats: 0, rear_seats: 3 }, 1, 1));
  });
});

describe('Egyptian national ID', () => {
  it('decodes birth date and gender', () => {
    assert.deepEqual(parseNationalId('30305140123456'), { valid: true, dateOfBirth: '2003-05-14', gender: 'male', governorate: '01' });
    assert.equal(parseNationalId('30402202134521').gender, 'female');
    assert.equal(parseNationalId('29912250155673').dateOfBirth, '1999-12-25');
  });
  it('rejects malformed IDs', () => {
    assert.equal(parseNationalId('123').valid, false);
    assert.equal(parseNationalId('40305140123456').valid, false); // bad century
    assert.equal(parseNationalId('30302300123456').valid, false); // Feb 30
    assert.equal(parseNationalId('30305149923456').valid, false); // governorate 99
  });
});

describe('booking window: at least 12 hours before arrival, up to 7 days (Africa/Cairo)', () => {
  it('accepts arrivals 12 h to 7 days ahead, including later today', () => {
    setNow('2026-03-11T04:00:00Z'); // 06:00 Cairo, Wednesday
    assert.doesNotThrow(() => assertBookable('2026-03-11', '18:00')); // exactly 12 h ahead, same day
    assert.throws(() => assertBookable('2026-03-11', '17:30'), (e) => e.code === 'TOO_SOON');
    assert.doesNotThrow(() => assertBookable('2026-03-18', '23:30')); // 7 days ahead
    assert.throws(() => assertBookable('2026-03-19', '09:00'), (e) => e.code === 'OUTSIDE_BOOKING_WINDOW');
    assert.throws(() => assertBookable('2026-03-10', '09:00'), (e) => e.code === 'TOO_SOON');
    // Today is still listed because 18:00 onwards can be booked; the list runs 7 days ahead.
    assert.deepEqual(bookableDates(), ['2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14', '2026-03-15', '2026-03-16', '2026-03-17', '2026-03-18']);
  });

  it('drops today once no slot is 12 hours away, and uses Cairo time, not UTC', () => {
    setNow('2026-03-11T22:30:00Z'); // 00:30 on 12 March in Cairo
    assert.equal(cairoDate(), '2026-03-12');
    assert.equal(bookableDates()[0], '2026-03-12'); // 12:30 onwards today is still bookable
    assert.throws(() => assertBookable('2026-03-12', '09:00'), (e) => e.code === 'TOO_SOON');
    assert.doesNotThrow(() => assertBookable('2026-03-12', '13:00'));
    assert.equal(firstBookableDateFor('09:00'), '2026-03-13');
  });

  it('the matching deadline is 12 hours before arrival', () => {
    assert.equal(matchingDeadline('2026-03-12', '09:00').toISOString(), '2026-03-11T19:00:00.000Z'); // 21:00 Cairo the evening before
  });

  it('enforces 30-minute arrival slots', () => {
    assert.ok(isValidSlot('09:30'));
    assert.ok(!isValidSlot('09:15'));
    assert.ok(!isValidSlot('09:07'));
    assert.ok(!isValidSlot('24:00'));
  });
});

describe('pickup planning (work back from the arrival time)', () => {
  it('pickup = arrival − drive − safety margin (10 min + 20%), rounded down to 5 minutes', () => {
    // Saturday: no rush hour. 30-min drive → margin 10 + 6 = 16 → 46 min before 13:00 → 12:14 → 12:10.
    const p = planPickup({ travelDate: '2026-03-14', arrivalTime: '13:00', driveMinutes: 30 });
    assert.equal(p.rush, false);
    assert.equal(p.marginMinutes, 16);
    assert.equal(cairoClock(p.pickupAt), '12:10');
  });

  it('assumes rush-hour drives are 30% slower on working days', () => {
    // Thursday 09:00: 30-min drive → 39 min, margin 10 + 8 = 18 → 57 min before → 08:03 → 08:00.
    const p = planPickup({ travelDate: '2026-03-12', arrivalTime: '09:00', driveMinutes: 30 });
    assert.equal(p.rush, true);
    assert.equal(p.driveMinutes, 39);
    assert.equal(cairoClock(p.pickupAt), '08:00');
    assert.equal(isRushHour('2026-03-13', '09:00'), false); // Friday
  });

  it('adds time for each extra pickup stop', () => {
    const one = planPickup({ travelDate: '2026-03-14', arrivalTime: '13:00', driveMinutes: 30 });
    const two = planPickup({ travelDate: '2026-03-14', arrivalTime: '13:00', driveMinutes: 30, stops: 2 });
    assert.ok(two.pickupAt <= one.pickupAt);
  });

  it('converts Cairo wall time to UTC across DST', () => {
    assert.equal(cairoLocalToUtc('2026-03-12', '09:00').toISOString(), '2026-03-12T07:00:00.000Z'); // UTC+2
    assert.equal(cairoLocalToUtc('2026-07-15', '09:00').toISOString(), '2026-07-15T06:00:00.000Z'); // summer UTC+3
  });
});

describe('automatic checkpoint selection', () => {
  const areasById = new Map([
    [1, { id: 1, center_lat: 29.9758, center_lng: 30.944 }], // Al Hosary
    [2, { id: 2, center_lat: 29.945, center_lng: 30.912 }], // October districts
    [3, { id: 3, center_lat: 30.028, center_lng: 31.47 }], // New Cairo
  ]);
  const checkpoints = [
    { id: 10, area_id: 1, lat: 29.9763, lng: 30.9447, is_active: 1 },
    { id: 11, area_id: 1, lat: 29.9781, lng: 30.9419, is_active: 1 },
    { id: 20, area_id: 2, lat: 29.954, lng: 30.923, is_active: 1 },
    { id: 30, area_id: 3, lat: 30.019, lng: 31.493, is_active: 1 },
  ];
  const linkSet = new Set([linkKey(1, 2)]);
  const destination = { lat: 29.997, lng: 30.96 };
  const base = { areasById, linkSet, checkpoints, destination, maxKm: 8 };

  it('picks a checkpoint in the shared area for two passengers from the same area', () => {
    const r = selectCheckpoint({ ...base, passengers: [{ areaId: 1 }, { areaId: 1 }] });
    assert.equal(r.checkpoint.area_id, 1);
  });

  it('links neighbouring areas and picks the fairest checkpoint', () => {
    const r = selectCheckpoint({ ...base, passengers: [{ areaId: 1 }, { areaId: 2 }] });
    assert.ok(r.checkpoint);
    assert.ok(Math.max(...r.distancesKm) <= 8);
  });

  it('never matches distant areas just because the destination is the same (6th of October vs New Cairo)', () => {
    const r = selectCheckpoint({ ...base, passengers: [{ areaId: 1 }, { areaId: 3 }] });
    assert.equal(r.checkpoint, null);
    assert.equal(r.reason, 'AREAS_NOT_COMPATIBLE');
  });

  it('even linked areas fail if no checkpoint is within reach of both', () => {
    const r = selectCheckpoint({ ...base, linkSet: new Set([linkKey(1, 3)]), passengers: [{ areaId: 1 }, { areaId: 3 }] });
    assert.equal(r.reason, 'NO_CHECKPOINT_WITHIN_REACH');
  });

  it('ignores inactive checkpoints and is deterministic', () => {
    const cps = checkpoints.map((c) => (c.id === 10 ? { ...c, is_active: 0 } : c));
    const a = selectCheckpoint({ ...base, checkpoints: cps, passengers: [{ areaId: 1 }] });
    const b = selectCheckpoint({ ...base, checkpoints: [...cps].reverse(), passengers: [{ areaId: 1 }] });
    assert.notEqual(a.checkpoint.id, 10);
    assert.equal(a.checkpoint.id, b.checkpoint.id);
  });

  it('uses the approximate GPS location when given', () => {
    const near11 = { areaId: 1, lat: 29.9785, lng: 30.9415 };
    const r = selectCheckpoint({ ...base, passengers: [near11, near11] });
    assert.equal(r.checkpoint.id, 11);
  });
});

describe('two drop-offs (nearby destinations)', () => {
  const tariff = { baseFare: 2500, perKm: 600, minFare: 6000, roundTo: 500 };
  it('drops the nearer destination first and charges the second passenger beyond the free km', () => {
    const d = planDropoffs({ toA: { km: 10, min: 20 }, toB: { km: 12, min: 24 }, between: { km: 2.5, min: 6 } }, 1, tariff);
    assert.equal(d.first, 0);
    assert.equal(d.sharedKm, 10);
    assert.deepEqual(d.extras, [0, 1000]); // 1.5 km × EGP 6 = EGP 9 → EGP 10
  });
  it('picks the other order when it is shorter', () => {
    const d = planDropoffs({ toA: { km: 12, min: 24 }, toB: { km: 9, min: 18 }, between: { km: 2, min: 5 } }, 1, tariff);
    assert.equal(d.first, 1);
    assert.deepEqual(d.extras, [1000, 0]);
  });
  it('charges nothing when the second drop-off is within the free km', () => {
    const d = planDropoffs({ toA: { km: 10, min: 20 }, toB: { km: 10.5, min: 21 }, between: { km: 0.8, min: 2 } }, 1, tariff);
    assert.deepEqual(d.extras, [0, 0]);
  });
});
