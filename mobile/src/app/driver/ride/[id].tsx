import { router, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { openInMaps } from '../../../components/MiniMap';
import { DriverLateWarning, useNoShowAllowed, WaitingTimer } from '../../../components/lateness';
import { firstStopLabel, rideDestinationLabel } from '../../../components/dropoff';
import { PickupStopsCard } from '../../../components/pickup';
import { LocationSharingNote, useShareDriverLocation } from '../../../components/liveLocation';
import { FareBox, PeopleCard, RatePeople, ReportProblem, RideHeader, SafetyActions, SeatMap, Timeline } from '../../../components/ride';
import { Banner, Button, Card, colors, confirm, ErrorState, Gap, Loading, Muted, notifyUser, Row, Screen } from '../../../components/ui';
import { api, errorMessage } from '../../../lib/api';
import { cairoTime, egp, num, prettyDate, seatLabel } from '../../../lib/format';
import { listSep, t } from '../../../lib/i18n';
import { useLoader, useSession } from '../../../lib/session';
import type { Ride } from '../../../lib/types';

/**
 * The driver's trip, one clear step at a time:
 * go to pickup → I've arrived → board / no-show → next pickup → … → drop off → complete.
 */
function NextStepCard({ ride, onChanged }: { ride: Ride; onChanged: () => void }) {
  const step = ride.nextStep;
  if (!step || step.action === 'wait' || step.action === 'cancel') return null;
  const post = async (path: string) => {
    try {
      await api.post(`/driver/rides/${ride.id}/${path}`);
    } catch (e) {
      notifyUser(t('Something went wrong'), errorMessage(e));
    }
    onChanged();
  };
  const nameOf = (pid: number) => ride.seating.find((x) => x.passengerId === pid)?.name ?? '';
  const stop = step.stop != null ? ride.pickups.find((p) => p.order === step.stop) : undefined;
  const stopTitle = stop ? (stop.kind === 'home' ? t("{name}'s home", { name: stop.passengerIds.map((pid) => nameOf(pid).split(' ')[0]).join(', ') }) : stop.name ?? ride.checkpoint.name) : '';
  const many = ride.pickups.length > 1;
  const absentNames = ride.seating.filter((x) => x.boardStatus === 'no_show').map((x) => x.name.split(' ')[0]).join(listSep());
  const inCar = ride.seating.filter((x) => x.boardStatus === 'boarded').map((x) => x.name.split(' ')[0]).join(listSep());

  if (step.action === 'arrive' && stop) {
    return (
      <Card style={st.next}>
        <Text style={st.kicker}>{many ? t('Pickup {n} of {total}', { n: num(stop.order), total: num(ride.pickups.length) }) : t('Pickup')}</Text>
        <Text style={st.title}>{stopTitle}</Text>
        {stop.kind === 'home' && stop.name ? <Muted>{stop.name}</Muted> : null}
        <Muted>{t('Pickup at {time}', { time: cairoTime(stop.at) })} · {stop.passengerIds.map(nameOf).join(', ')}</Muted>
        <View style={{ marginTop: 8 }}><DriverLateWarning pickupAt={stop.at} first={stop.order === ride.pickups[0]?.order} /></View>
        {stop.lat != null && stop.lng != null ? (
          <Button small variant="secondary" style={{ marginTop: 10 }} title={t('Directions in Google Maps')} onPress={() => openInMaps(stop.lat!, stop.lng!, stopTitle)} />
        ) : null}
        <Gap h={10} />
        <Button title={t("I've arrived")} onPress={() => post(`stops/${stop.order}/arrive`)} />
      </Card>
    );
  }

  if (step.action === 'mark' && stop) {
    const mark = async (pid: number, outcome: 'board' | 'no-show') => {
      if (outcome === 'no-show') {
        const ok = await confirm(t('Mark {name} as no-show?', { name: nameOf(pid) }),
          t('Only do this after the pickup time and after calling the passenger. The other passenger will then choose to pay the full fare or cancel the trip.'),
          t('Mark no-show'), true);
        if (!ok) return;
      }
      await post(`passengers/${pid}/${outcome}`);
    };
    return (
      <Card style={st.next}>
        <Text style={st.kicker}>{t('You are at {place}', { place: stopTitle })}</Text>
        <Text style={st.title}>{t('Who got in?')}</Text>
        {(step.passengerIds ?? []).map((pid) => {
          const p = ride.seating.find((x) => x.passengerId === pid)!;
          return <PassengerRow key={pid} p={p} arrivedAt={stop.arrivedAt} pickupAt={p.pickupAt} onMark={(o) => mark(pid, o)} />;
        })}
        {inCar ? <Muted style={{ marginTop: 4 }}>{t('In the car: {names}', { names: inCar })}</Muted> : null}
        {p2Note(ride)}
      </Card>
    );
  }

  if (step.action === 'start') {
    return (
      <Card style={st.next}>
        <Text style={st.kicker}>{absentNames ? t('Ready to go') : t('Everyone is in')}</Text>
        <Text style={st.title}>{t('Start the trip')}</Text>
        <Muted>{absentNames ? t('{name} did not come. Only the passengers in the car travel.', { name: absentNames }) : t('Make sure the passengers are seated as shown.')}</Muted>
        <Gap h={10} />
        <Button title={t('Start trip')} onPress={() => post('start')} />
      </Card>
    );
  }

  const drop = step.action === 'dropoff' ? ride.dropoffs.find((d) => d.order === step.stop) : ride.dropoffs[ride.dropoffs.length - 1];
  const who = drop ? drop.passengerIds.filter((pid) => ride.seating.find((x) => x.passengerId === pid)?.boardStatus === 'boarded').map(nameOf).join(', ') : '';
  // Cash is collected as each passenger gets out: "Collect in cash: EGP 30 from Laila."
  const cashFrom = (pids: number[]) => {
    const cash = ride.seating.filter((p) => pids.includes(p.passengerId) && p.boardStatus === 'boarded' && p.paymentMethod !== 'wallet');
    return cash.length
      ? t('Collect in cash: {list}.', { list: cash.map((p) => `${egp(p.fareShare)} ${t('from {name}', { name: p.name.split(' ')[0] })}`).join(listSep()) })
      : '';
  };
  if (step.action === 'dropoff' && drop) {
    return (
      <Card style={st.next}>
        <Text style={st.kicker}>{t('Drop-off {n} of {total}', { n: num(drop.order), total: num(ride.dropoffs.length) })}</Text>
        <Text style={st.title}>{drop.destination.name}</Text>
        <Muted>{who}</Muted>
        {cashFrom(drop.passengerIds) ? <Muted style={{ marginTop: 4, color: colors.text, fontWeight: '700' }}>{cashFrom(drop.passengerIds)}</Muted> : null}
        <Button small variant="secondary" style={{ marginTop: 10 }} title={t('Directions in Google Maps')} onPress={() => openInMaps(drop.destination.lat, drop.destination.lng, drop.destination.name)} />
        <Gap h={10} />
        <Button title={t('Dropped off')} onPress={() => post(`dropoffs/${drop.order}/done`)} />
      </Card>
    );
  }
  // complete: the last drop-off
  return (
    <Card style={st.next}>
      <Text style={st.kicker}>{ride.dropoffs.length > 1 ? t('Last drop-off') : t('Drop-off')}</Text>
      <Text style={st.title}>{drop?.destination.name ?? ride.destination.name}</Text>
      {who ? <Muted>{who}</Muted> : null}
      {drop ? <Button small variant="secondary" style={{ marginTop: 10 }} title={t('Directions in Google Maps')} onPress={() => openInMaps(drop.destination.lat, drop.destination.lng, drop.destination.name)} /> : null}
      <Gap h={10} />
      <Button title={t('Complete trip')} onPress={async () => {
        // Cash from whoever is still in the car (anyone dropped off earlier paid at their stop).
        const stillIn = ride.dropoffs.filter((d) => !d.droppedAt).flatMap((d) => d.passengerIds);
        const collect = cashFrom(ride.dropoffs.length ? stillIn : ride.seating.map((p) => p.passengerId)) || t('Paid in the app. Nothing to collect in cash.');
        if (await confirm(t('Complete trip'), `${collect}\n\n${t('In-app payments and the fixed fee are settled automatically.')}`, t('Confirm'))) await post('complete');
      }} />
    </Card>
  );
}

/** One passenger at the pickup: live waiting time; No-show unlocks after 10 minutes of waiting. */
function PassengerRow({ p, arrivedAt, pickupAt, onMark }: {
  p: Ride['seating'][number]; arrivedAt: string | null; pickupAt: string; onMark: (o: 'board' | 'no-show') => void;
}) {
  const canNoShow = useNoShowAllowed(arrivedAt, pickupAt);
  return (
    <View style={{ paddingVertical: 8 }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontWeight: '700', color: colors.text, fontSize: 16 }}>{p.name}</Text>
          <Muted>{seatLabel(p.seat)} · {p.paymentMethod === 'wallet' ? t('Pays in app') : t('Pays cash {amount}', { amount: egp(p.fareShare) })}</Muted>
        </View>
        <Row>
          <Button small variant="ghost" disabled={!canNoShow} title={t('No-show')} onPress={() => onMark('no-show')} />
          <Button small title={t('Boarded')} onPress={() => onMark('board')} />
        </Row>
      </Row>
      <WaitingTimer arrivedAt={arrivedAt} pickupAt={pickupAt} />
    </View>
  );
}

/** When the next pickup is someone's home, say so (the driver goes on after this stop). */
function p2Note(ride: Ride) {
  const next = ride.pickups.find((p) => !p.arrivedAt);
  return next ? <Muted style={{ marginTop: 6 }}>{t('Next: pickup {n} at {time}.', { n: num(next.order), time: cairoTime(next.at) })}</Muted> : null;
}

export default function DriverRide() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useSession();
  const { data: ride, error, loading, reload } = useLoader(() => api.get<Ride>(`/driver/rides/${id}`), [id]);
  // On the way to the pickups: waiting passengers see where the car is.
  const sharing = useShareDriverLocation(ride, !!ride && !!user && ride.driver?.id === user.id);
  if (error) return <Screen><ErrorState message={error} onRetry={reload} /></Screen>;
  if (!ride || !user) return <Screen><Loading /></Screen>;
  const mine = ride.driver?.id === user.id;
  const arrived = mine && ['driver_arrived', 'in_progress'].includes(ride.status);
  const absent = ride.seating.filter((s) => s.boardStatus === 'no_show');
  const present = ride.seating.find((s) => s.boardStatus !== 'no_show');
  const allAbsent = absent.length === ride.seating.length;
  const soloTotal = egp((ride.fare.sharedTotal ?? ride.fare.total) + (present?.extraFare ?? 0));

  const act = async (action: string, title: string, message: string) => {
    if (!(await confirm(title, message, t('Confirm')))) return;
    await api.post(`/driver/rides/${ride.id}/${action}`);
    await reload();
  };

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <RideHeader ride={ride} />
      {mine ? <NextStepCard ride={ride} onChanged={reload} /> : null}
      <LocationSharingNote state={sharing} />

      {arrived && absent.length > 0 && !allAbsent && ride.soloStatus === 'pending' ? (
        <Banner tone="warn" title={t('Waiting for {name} to decide', { name: present?.name ?? '' })}
          action={<Button small variant="danger" title={t('Cancel the trip')} onPress={() => act('cancel-no-show', t('Cancel the trip?'),
            t('Only cancel if the passenger declined, or did not accept within 10 minutes.'))} />}>
          {t('They can continue alone by paying the full fare ({total}) or cancel. If they do not accept by {time}, you may cancel.', {
            total: soloTotal, time: ride.soloDeadline ? cairoTime(ride.soloDeadline) : '' })}
        </Banner>
      ) : null}
      {arrived && ride.soloStatus === 'accepted' ? (
        <Banner tone="good" title={t('Passenger will travel alone')}>{t('{name} agreed to pay the full fare of {total}. You can start the trip.', { name: present?.name ?? '', total: soloTotal })}</Banner>
      ) : null}
      {arrived && allAbsent ? (
        <Button variant="danger" title={t('Cancel the trip (no passengers came)')} onPress={() => act('cancel-no-show', t('Cancel the trip?'), t('Neither passenger came. The trip will be cancelled.'))} />
      ) : null}
      {ride.status === 'cancelled' && (ride.statusReason === 'partner_no_show' || ride.statusReason === 'all_no_show')
        ? (
          <Banner tone="info" title={t('Trip cancelled — no-show')}>
            {t('No fixed fee is charged for cancelled trips.')}
            {absent.some((p) => p.noShowFee > 0)
              ? ` ${t('You receive {list} in no-show fees in your wallet.', { list: absent.filter((p) => p.noShowFee > 0).map((p) => `${egp(p.noShowFee)} ${t('from {name}', { name: p.name.split(' ')[0] })}`).join(listSep()) })}`
              : ''}
          </Banner>
        ) : null}

      {ride.status === 'awaiting_driver' ? (
        <Button title={t('Accept this ride')} onPress={async () => {
          const ok = await confirm(t('Accept this ride?'),
            t('2 passengers to {dest}\nBe at {cp} by {time} on {date}.\nYou earn {net} (fare {total} − {fee} fee).', {
              dest: rideDestinationLabel(ride), cp: firstStopLabel(ride), time: cairoTime(ride.checkpointArrivalAt), date: prettyDate(ride.travelDate),
              net: egp(ride.fare.driverNet), total: egp(ride.fare.total), fee: egp(ride.fare.platformFee) }), t('Accept ride'));
          if (!ok) return;
          await api.post(`/driver/rides/${ride.id}/accept`); await reload();
        }} />
      ) : null}
      <Gap />
      <RatePeople ride={ride} meId={user.id} onDone={reload} />
      <PickupStopsCard ride={ride} />
      {mine ? <SafetyActions ride={ride} viewer="driver" /> : null}
      <SeatMap seating={ride.seating} />
      {/* A cancelled trip earns nothing (any no-show fee is shown with that passenger). */}
      {['cancelled', 'expired'].includes(ride.status) ? null : <FareBox fare={ride.fare} mode="driver" soloRide={ride.soloStatus === 'accepted'} />}
      {mine && ride.status === 'completed' ? (
        <Button variant="secondary" title={t('Trip statement')} onPress={() => router.push({ pathname: '/receipt/[id]', params: { id: String(ride.id) } })} />
      ) : null}
      <PeopleCard ride={ride} viewer="driver" />
      <Timeline ride={ride} />
      {mine && ride.status === 'driver_assigned' ? (
        <Button variant="danger" title={t("I can't make this ride")} onPress={async () => {
          const late = Date.now() >= Date.parse(ride.departureAt) - 2 * 60 * 60 * 1000;
          const body = t('The passengers will be notified and the ride will be offered to other drivers. You cannot take it back afterwards.')
            + (late ? ` ${t('Pickup is less than 2 hours away, so this counts as a strike.')}` : '');
          if (!(await confirm(t('Withdraw from this ride?'), body, t('Withdraw'), true))) return;
          try { await api.post(`/driver/rides/${ride.id}/withdraw`, {}); } catch (e) { notifyUser(t('Could not withdraw'), errorMessage(e)); reload(); return; }
          router.replace('/driver/rides');
        }} />
      ) : null}
      {mine ? <ReportProblem rideId={ride.id} /> : null}
    </Screen>
  );
}

const st = StyleSheet.create({
  next: { borderWidth: 2, borderColor: colors.primary },
  kicker: { fontSize: 12.5, fontWeight: '800', color: colors.primary, textTransform: 'uppercase', letterSpacing: 0.6 },
  title: { fontSize: 20, fontWeight: '800', color: colors.text, marginTop: 4, marginBottom: 2 },
});
