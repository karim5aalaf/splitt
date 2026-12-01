import React, { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { cairoTime, egp, num } from '../lib/format';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';
import type { Ride } from '../lib/types';
import { Banner, Button, confirm, Muted, notifyUser } from './ui';

/** Re-renders every second, for live timers. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

const MIN = 60_000;
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Default rules if the server did not send them (they match the server). */
export function useLatenessRules() {
  const { meta } = useSession();
  return meta?.lateness ?? {
    passengerFreeMinutes: 5, passengerNoShowMinutes: 10, perMinute: 2.5, driverFreeMinutes: 10, driverCancelMinutes: 15, driverNoShowFine: 50, strikeWindowDays: 90,
  };
}

/** When waiting starts: the later of the driver's arrival and the pickup time. */
export const waitStartOf = (arrivedAt: string | null, pickupAt: string) =>
  Math.max(arrivedAt ? Date.parse(arrivedAt) : 0, Date.parse(pickupAt));

/**
 * Passenger: live waiting / lateness status for their own pickup.
 *  - driver there: free minutes left, then the late fee growing, then "may mark you absent";
 *  - driver late: from 10 minutes you receive EGP 2.50/min; from 15 minutes you may cancel free.
 */
export function PassengerLateness({ ride, onChanged }: { ride: Ride; onChanged: () => void }) {
  const now = useNow();
  const L = useLatenessRules();
  const me = ride.seating.find((s) => s.isMe);
  const stop = me ? ride.pickups.find((p) => p.passengerIds.includes(me.passengerId)) : undefined;
  if (!me || !stop || me.boardStatus !== 'pending' || !['driver_assigned', 'driver_arrived', 'in_progress'].includes(ride.status)) return null;
  const pickupAt = Date.parse(stop.at);

  if (stop.arrivedAt) {
    const start = waitStartOf(stop.arrivedAt, stop.at);
    const freeEnd = start + L.passengerFreeMinutes * MIN;
    const absentFrom = start + L.passengerNoShowMinutes * MIN;
    if (now < start) {
      // The driver is early: waiting only starts at the pickup time.
      return (
        <Banner tone="good" title={t('Your driver is already here')}>
          {t('Your pickup is at {time}. The driver waits for free until {free}.', { time: cairoTime(stop.at), free: cairoTime(new Date(freeEnd).toISOString()) })}
        </Banner>
      );
    }
    if (now < freeEnd) {
      return (
        <Banner tone="good" title={t('Your driver is waiting for you')}>
          {t('Free waiting: {left} left. After that, the driver gets {fee} for each extra minute.', { left: clock(freeEnd - now), fee: egp(L.perMinute) })}
        </Banner>
      );
    }
    if (now < absentFrom) {
      // Each full minute counts, as on the server.
      const minutes = Math.floor((now - freeEnd) / MIN);
      return (
        <Banner tone="warn" title={t('Hurry, please: the driver is waiting')}>
          {minutes > 0
            ? t('Late fee so far: {fee} ({n} min). At {time} the driver may mark you absent.', { fee: egp(minutes * L.perMinute), n: num(minutes), time: cairoTime(new Date(absentFrom).toISOString()) })
            : t('Free waiting is over. Each full minute now costs {fee}. At {time} the driver may mark you absent.', { fee: egp(L.perMinute), time: cairoTime(new Date(absentFrom).toISOString()) })}
        </Banner>
      );
    }
    return <Banner tone="bad" title={t('You are very late')}>{t('The driver may now mark you absent. Go to the car now or call the driver.')}</Banner>;
  }

  // The driver has not reached this pickup yet.
  const lateMin = Math.floor((now - pickupAt) / MIN);
  if (lateMin < 1) return null;
  const payFrom = pickupAt + L.driverFreeMinutes * MIN;
  const cancelOpen = ride.driverLateCancel || (ride.status === 'driver_assigned' && now >= pickupAt + L.driverCancelMinutes * MIN);
  const cancel = async () => {
    const ok = await confirm(t('Cancel for free?'), t('Your driver is more than {n} minutes late. The ride will be cancelled at no cost to you, and the driver gets a strike.', { n: num(L.driverCancelMinutes) }), t('Cancel ride'), true);
    if (!ok) return;
    try { await api.post(`/passenger/rides/${ride.id}/cancel`); } catch (e) { notifyUser(t('Something went wrong'), errorMessage(e)); }
    onChanged();
  };
  return (
    <Banner tone="warn" title={t('Your driver is {n} min late', { n: num(lateMin) })}
      action={cancelOpen ? <Button small variant="danger" title={t('Cancel for free')} onPress={cancel} /> : undefined}>
      {now < payFrom
        ? t('If the driver is more than {n} minutes late, you receive {fee} for each extra minute.', { n: num(L.driverFreeMinutes), fee: egp(L.perMinute) })
        : t('You receive {fee} for each minute after {time}, paid into your Splitt wallet.', { fee: egp(L.perMinute), time: cairoTime(new Date(payFrom).toISOString()) })}
      {ride.status === 'driver_assigned' && !cancelOpen
        ? ` ${t('From {time} you can cancel for free.', { time: cairoTime(new Date(pickupAt + L.driverCancelMinutes * MIN).toISOString()) })}` : ''}
    </Banner>
  );
}

/** Driver, at a pickup: how long a passenger has waited and when a no-show is allowed. */
export function WaitingTimer({ arrivedAt, pickupAt }: { arrivedAt: string | null; pickupAt: string }) {
  const now = useNow();
  const L = useLatenessRules();
  const start = waitStartOf(arrivedAt, pickupAt);
  const freeEnd = start + L.passengerFreeMinutes * MIN;
  const absentFrom = start + L.passengerNoShowMinutes * MIN;
  if (now < start) return <Muted>{t('Pickup time {time}. Waiting starts then.', { time: cairoTime(pickupAt) })}</Muted>;
  return (
    <Muted>
      {now < freeEnd
        ? t('Waiting {w} · free for {left} more', { w: clock(now - start), left: clock(freeEnd - now) })
        : now < absentFrom
          ? t('Waiting {w} · late fee {fee} so far · no-show possible at {time}', { w: clock(now - start), fee: egp(Math.floor((now - freeEnd) / MIN) * L.perMinute), time: cairoTime(new Date(absentFrom).toISOString()) })
          : t('Waiting {w} · you may mark a no-show (call first)', { w: clock(now - start) })}
    </Muted>
  );
}

/** True when the driver may mark this passenger as a no-show (after 10 minutes of waiting). */
export function useNoShowAllowed(arrivedAt: string | null, pickupAt: string) {
  const now = useNow();
  const L = useLatenessRules();
  const { meta } = useSession();
  return !!meta?.demoMode || now >= waitStartOf(arrivedAt, pickupAt) + L.passengerNoShowMinutes * MIN;
}

/** Driver, on the way: a warning when running late (lateness pay after 10 minutes, cancel + strike after 15). */
export function DriverLateWarning({ pickupAt, first }: { pickupAt: string; first: boolean }) {
  const now = useNow();
  const L = useLatenessRules();
  const lateMin = Math.floor((now - Date.parse(pickupAt)) / MIN);
  if (lateMin < 1) return null;
  return (
    <Banner tone={lateMin >= L.driverFreeMinutes ? 'bad' : 'warn'} title={t('You are {n} min late', { n: num(lateMin) })}>
      {t('After {free} minutes you pay each waiting passenger {fee} per minute.', { free: num(L.driverFreeMinutes), fee: egp(L.perMinute) })}
      {first ? ` ${t('After {n} minutes the passengers may cancel and you get a strike.', { n: num(L.driverCancelMinutes) })}` : ''}
    </Banner>
  );
}
