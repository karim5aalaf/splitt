import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback } from 'react';
import { FareBox, PeopleCard, RatePeople, ReportProblem, RideHeader, SafetyActions, SeatMap, Timeline } from '../../../components/ride';
import { myShareOf, soloFareOf } from '../../../components/dropoff';
import { MyPickupCard } from '../../../components/pickup';
import { PassengerLateness } from '../../../components/lateness';
import { DriverOnTheWay, useDriverPositionRefresh } from '../../../components/liveLocation';
import { WeeklyPartnerCard } from '../../../components/partner';
import { Banner, Button, Card, colors, confirm, ErrorState, Gap, InfoRow, Loading, Muted, notifyUser, Screen, SectionTitle } from '../../../components/ui';
import { api, ApiError, errorMessage } from '../../../lib/api';
import { cairoTime, egp, prettyDate } from '../../../lib/format';
import { t } from '../../../lib/i18n';
import { useLoader, useSession } from '../../../lib/session';
import type { Ride } from '../../../lib/types';

/** Owner rule: when the partner doesn't come, the present passenger pays the full fare or the trip is cancelled. */
function PartnerNoShowChoice({ ride, onChanged }: { ride: Ride; onChanged: () => void }) {
  const partner = ride.seating.find((s) => !s.isMe);
  const solo = egp(soloFareOf(ride.fare));
  const decide = async (accept: boolean, payCash = false) => {
    try {
      await api.post(`/passenger/rides/${ride.id}/solo`, { accept, payCash });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'INSUFFICIENT_BALANCE') {
        const cash = await confirm(t('Not enough wallet balance'), t('Pay the full fare of {total} in cash to the driver instead?', { total: solo }), t('Pay cash'));
        if (cash) return decide(true, true);
        return;
      }
      notifyUser(t('Something went wrong'), errorMessage(e));
    }
    onChanged();
  };
  return (
    <Card style={{ borderColor: colors.warn, borderWidth: 2 }}>
      <SectionTitle>{t('Your ride partner did not come')}</SectionTitle>
      <Muted>{t('{name} did not come to their pickup. You can continue alone by paying the full fare, or cancel the trip at no cost.', { name: partner?.name ?? '' })}</Muted>
      <InfoRow label={t('Full fare')} value={solo} strong />
      <InfoRow label={t('Instead of')} value={egp(myShareOf(ride.fare))} />
      {ride.soloDeadline ? <Muted>{t('Please decide before {time}, otherwise the driver may cancel the trip.', { time: cairoTime(ride.soloDeadline) })}</Muted> : null}
      <Gap h={10} />
      <Button title={t('Continue alone — pay {total}', { total: solo })} onPress={async () => {
        if (await confirm(t('Pay the full fare?'), t('You will pay {total} for this trip.', { total: solo }), t('Continue alone'))) await decide(true);
      }} />
      <Gap h={8} />
      <Button variant="danger" title={t('Cancel the trip (no charge)')} onPress={async () => {
        if (await confirm(t('Cancel the trip?'), t('The trip will be cancelled and you will not be charged.'), t('Cancel trip'), true)) await decide(false);
      }} />
    </Card>
  );
}

/** Why the trip will not happen, what it cost (nothing) and what happens to the partner's request. */
function EndedBanner({ ride }: { ride: Ride }) {
  const partner = (ride.seating.find((s) => !s.isMe)?.name ?? '').split(' ')[0];
  const reopened = ride.cancelledAt ? Date.parse(ride.cancelledAt) < Date.parse(ride.rematchUntil) : false;
  switch (ride.statusReason) {
    case 'partner_no_show': return <Banner tone="info" title={t('Trip cancelled')}>{t('Your partner did not come, so the trip was cancelled. You have not been charged.')}</Banner>;
    case 'driver_no_show': return <Banner tone="info" title={t('Trip cancelled')}>{t('The driver did not come, so the trip was cancelled. You have not been charged.')}</Banner>;
    case 'no_driver': return <Banner tone="info" title={t('No driver found')}>{t('No driver accepted this ride in time, so it was cancelled. You have not been charged.')}</Banner>;
    default: break;
  }
  if (ride.cancelledBy === 'me') {
    return (
      <Banner tone="info" title={t('You cancelled this ride')}>
        {t('You have not been charged.')} {reopened
          ? t("{name}'s request was opened again so they can find someone else.", { name: partner })
          : t('It was too late for {name} to find someone else, so their trip was cancelled too.', { name: partner })}
      </Banner>
    );
  }
  if (ride.cancelledBy === 'passenger') {
    return (
      <Banner tone="warn" title={t('Your partner cancelled')}>
        {reopened
          ? t('Your request was opened again so another passenger can join you. You find it under My trips.')
          : t('It was too late to find you a new partner, so this trip is cancelled. You have not been charged.')}
      </Banner>
    );
  }
  return <Banner tone="info" title={t('Trip cancelled')}>{t('This trip will not take place. You have not been charged.')}</Banner>;
}

export default function PassengerRide() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useSession();
  const { data: ride, error, loading, reload, setData } = useLoader(() => api.get<Ride>(`/passenger/rides/${id}`), [id]);
  // While the driver is on the way: refresh quietly (no spinner) so the car's position stays current.
  const quietRefresh = useCallback(() => { api.get<Ride>(`/passenger/rides/${id}`).then(setData).catch(() => {}); }, [id, setData]);
  useDriverPositionRefresh(ride, quietRefresh);
  if (error) return <Screen><ErrorState message={error} onRetry={reload} /></Screen>;
  if (!ride || !user) return <Screen><Loading /></Screen>;
  const canCancel = ride.status === 'awaiting_driver' || ride.status === 'driver_assigned';
  const me = ride.seating.find((s) => s.isMe);
  const missed = me?.boardStatus === 'no_show';
  const ended = ['cancelled', 'expired'].includes(ride.status);
  const mustChoose = ride.status === 'driver_arrived' && ride.soloStatus === 'pending' && !missed;

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <RideHeader ride={ride} />
      {mustChoose ? <PartnerNoShowChoice ride={ride} onChanged={reload} /> : null}
      {ride.status === 'awaiting_driver' ? (
        <Banner tone="warn" title={t('Matched — finding a driver')}>
          {Date.now() < new Date(ride.opensToDriversAt).getTime()
            ? t("Drivers see your ride from {time} on {date} (2 hours before pickup). You'll be notified when one accepts.", {
              time: cairoTime(ride.opensToDriversAt), date: prettyDate(ride.travelDate) })
            : t("Drivers serving {area} can see your ride now. You'll be notified when one accepts.", { area: ride.checkpoint.area?.name ?? '' })}
        </Banner>
      ) : null}
      {ride.status === 'driver_assigned' ? <Banner tone="good" title={t('Your ride is confirmed')}>{ride.mySeat?.pickupMode === 'home' ? t('Be ready at home a few minutes early.') : t('Be at the meeting point a few minutes early.')}</Banner> : null}
      {(() => {
        // Two pickups: tell the second passenger where the driver is.
        const mine = me ? ride.pickups.find((p) => p.passengerIds.includes(me.passengerId)) : undefined;
        if (!mine || me?.boardStatus !== 'pending' || !['driver_arrived', 'in_progress'].includes(ride.status)) return null;
        if (mine.arrivedAt || Date.now() > Date.parse(mine.at)) return null; // the live lateness banner takes over
        return (
          <Banner tone="info" title={t('Your driver is on the way')}>{t('The driver is collecting your partner first, then comes to you. Be ready by {time}.', { time: cairoTime(ride.passengerArriveBy) })}</Banner>
        );
      })()}
      <DriverOnTheWay ride={ride} />
      <PassengerLateness ride={ride} onChanged={reload} />
      {me?.boardStatus === 'no_show' ? (
        me.noShowFee > 0
          ? <Banner tone="bad" title={t('No-show fee charged')}
            action={me.paymentMethod !== 'wallet' ? <Button small title={t('Open wallet')} onPress={() => router.push('/passenger/wallet')} /> : undefined}>
            {t('You did not come to your pickup. As this is not your first no-show, a fee of {fee} (your half of the fare) goes to the driver.', { fee: egp(me.noShowFee) })}
            {me.paymentMethod !== 'wallet' ? ` ${t('Settle it from your wallet before your next booking.')}` : ''}
          </Banner>
          : <Banner tone="warn" title={t('Warning: you missed this ride')}>{t('This time it is only a warning. From your next no-show you pay your half of the fare, and a third within 90 days suspends your account.')}</Banner>
      ) : null}
      {ended && !missed ? <EndedBanner ride={ride} /> : null}
      {/* Marked absent, or the trip will not happen: only the outcome and the history are shown. */}
      {ended && !missed ? <PeopleCard ride={ride} viewer="passenger" /> : null}
      {missed || ended ? <Timeline ride={ride} /> : null}
      {missed || ended ? null : <>
      <RatePeople ride={ride} meId={user.id} onDone={reload} />
      {/* Once you're in the car (or the trip is over) the pickup details are no longer useful. */}
      {me?.boardStatus === 'boarded' && ride.status === 'in_progress' && ride.dropoffs?.find((d) => d.passengerIds.includes(me.passengerId))?.droppedAt
        ? <Banner tone="good" title={t('You have arrived')}>{t('You were dropped off at {dest}. The driver is taking your partner on to their stop.', { dest: (ride.myDestination ?? ride.destination).name })}</Banner>
        : me?.boardStatus === 'boarded' && ride.status === 'in_progress'
        ? <Banner tone="good" title={t('You are on your way')}>{t('Heading to {dest}. Have a safe trip!', { dest: (ride.myDestination ?? ride.destination).name })}</Banner>
        : me?.boardStatus === 'boarded' || ride.status === 'completed' ? null
          : <MyPickupCard ride={ride} onChanged={reload} />}
      <SafetyActions ride={ride} viewer="passenger" onChanged={reload} />
      {ride.mySeat ? <FareBox fare={ride.fare} mode="passenger" paymentMethod={ride.mySeat.paymentMethod} myShare={ride.mySeat.fareShare} homeFare={ride.mySeat.homeFare} lateFee={ride.mySeat.lateFee} lateComp={ride.mySeat.driverLateComp} /> : null}
      {ride.status === 'completed' && me?.boardStatus === 'boarded' ? (
        <Button variant="secondary" title={t('View receipt')} onPress={() => router.push({ pathname: '/receipt/[id]', params: { id: String(ride.id) } })} />
      ) : null}
      <SeatMap seating={ride.seating} />
      <PeopleCard ride={ride} viewer="passenger" />
      <WeeklyPartnerCard ride={ride} />
      <Timeline ride={ride} />
      {canCancel ? (
        <Button variant="danger" title={t('Cancel my seat')} onPress={async () => {
          const partner = (ride.seating.find((s) => !s.isMe)?.name ?? '').split(' ')[0];
          const canRematch = Date.now() < Date.parse(ride.rematchUntil);
          const body = [t('You will not be charged.'),
            canRematch ? t("{name}'s request opens again so they can find someone else.", { name: partner })
              : t('It is too late for {name} to find someone else, so the trip is cancelled for them too.', { name: partner }),
            ride.status === 'driver_assigned' ? t('The driver is told.') : '',
            ride.status === 'driver_assigned' || !canRematch ? t('Cancelling this late counts against your reliability.') : ''].filter(Boolean).join(' ');
          if (!(await confirm(t('Cancel your seat?'), body, t('Cancel my seat'), true))) return;
          try { await api.post(`/passenger/rides/${ride.id}/cancel`); } catch (e) { notifyUser(t('Could not cancel'), errorMessage(e)); }
          await reload();
        }} />
      ) : null}
      </>}
      <ReportProblem rideId={ride.id} />
    </Screen>
  );
}
