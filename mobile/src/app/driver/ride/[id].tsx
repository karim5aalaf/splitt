import { router, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { Text, View } from 'react-native';
import { PickupStopsCard } from '../../../components/pickup';
import { FareBox, PeopleCard, RatePeople, RideHeader, SafetyActions, SeatMap, Timeline } from '../../../components/ride';
import { Badge, Banner, Button, Card, colors, confirm, ErrorState, Gap, Loading, Muted, Row, Screen, SectionTitle } from '../../../components/ui';
import { api } from '../../../lib/api';
import { cairoTime, egp, seatLabel } from '../../../lib/format';
import { t } from '../../../lib/i18n';
import { useLoader, useSession } from '../../../lib/session';
import type { Ride } from '../../../lib/types';

/** At the checkpoint: confirm each passenger as boarded or no-show. */
function BoardingCard({ ride, onChanged }: { ride: Ride; onChanged: () => void }) {
  const mark = async (pid: number, outcome: 'board' | 'no-show', name: string) => {
    if (outcome === 'no-show') {
      const ok = await confirm(t('Mark {name} as no-show?', { name }),
        t('Only do this after the pickup time and after calling the passenger. The other passenger will then choose to pay the full fare or cancel the trip.'),
        t('Mark no-show'), true);
      if (!ok) return;
    }
    await api.post(`/driver/rides/${ride.id}/passengers/${pid}/${outcome}`);
    onChanged();
  };
  return (
    <Card>
      <SectionTitle>{t('Passengers at the checkpoint')}</SectionTitle>
      {ride.seating.map((p) => (
        <Row key={p.passengerId} style={{ justifyContent: 'space-between', paddingVertical: 6 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: '700', color: colors.text }}>{p.name}</Text>
            <Muted>{seatLabel(p.seat)} · {p.paymentMethod === 'wallet' ? t('Pays in app') : t('Pays cash {amount}', { amount: egp(p.fareShare) })}</Muted>
          </View>
          {p.boardStatus === 'pending' ? (
            <Row>
              <Button small variant="ghost" title={t('No-show')} onPress={() => mark(p.passengerId, 'no-show', p.name)} />
              <Button small title={t('Boarded')} onPress={() => mark(p.passengerId, 'board', p.name)} />
            </Row>
          ) : (
            <Badge label={p.boardStatus === 'boarded' ? t('Boarded') : t('No-show')} tone={p.boardStatus === 'boarded' ? 'good' : 'bad'} />
          )}
        </Row>
      ))}
    </Card>
  );
}

export default function DriverRide() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useSession();
  const { data: ride, error, loading, reload } = useLoader(() => api.get<Ride>(`/driver/rides/${id}`), [id]);
  if (error) return <Screen><ErrorState message={error} onRetry={reload} /></Screen>;
  if (!ride || !user) return <Screen><Loading /></Screen>;
  const mine = ride.driver?.id === user.id;
  const arrived = mine && ride.status === 'driver_arrived';
  const pendingSeats = ride.seating.some((s) => s.boardStatus === 'pending');
  const absent = ride.seating.filter((s) => s.boardStatus === 'no_show');
  const present = ride.seating.find((s) => s.boardStatus !== 'no_show');
  const allAbsent = absent.length === ride.seating.length;
  const canStart = !pendingSeats && !allAbsent && (absent.length === 0 || ride.soloStatus === 'accepted');

  const act = async (action: string, title: string, message: string) => {
    if (!(await confirm(title, message, t('Confirm')))) return;
    await api.post(`/driver/rides/${ride.id}/${action}`);
    await reload();
  };

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <RideHeader ride={ride} />
      {arrived ? <BoardingCard ride={ride} onChanged={reload} /> : null}

      {arrived && absent.length > 0 && !allAbsent && ride.soloStatus === 'pending' ? (
        <Banner tone="warn" title={t('Waiting for {name} to decide', { name: present?.name ?? '' })}
          action={<Button small variant="danger" title={t('Cancel the trip')} onPress={() => act('cancel-no-show', t('Cancel the trip?'),
            t('Only cancel if the passenger declined, or did not accept within 10 minutes.'))} />}>
          {t('They can continue alone by paying the full fare ({total}) or cancel. If they do not accept by {time}, you may cancel.', {
            total: egp(ride.fare.total), time: ride.soloDeadline ? cairoTime(ride.soloDeadline) : '' })}
        </Banner>
      ) : null}
      {arrived && ride.soloStatus === 'accepted' ? (
        <Banner tone="good" title={t('Passenger will travel alone')}>{t('{name} agreed to pay the full fare of {total}. You can start the trip.', { name: present?.name ?? '', total: egp(ride.fare.total) })}</Banner>
      ) : null}
      {arrived && allAbsent ? (
        <Button variant="danger" title={t('Cancel the trip (no passengers came)')} onPress={() => act('cancel-no-show', t('Cancel the trip?'), t('Neither passenger came. The trip will be cancelled.'))} />
      ) : null}
      {ride.status === 'cancelled' && (ride.statusReason === 'partner_no_show' || ride.statusReason === 'all_no_show')
        ? <Banner tone="info" title={t('Trip cancelled — no-show')}>{t('No fixed fee is charged for cancelled trips.')}</Banner> : null}

      {mine && ride.status === 'driver_assigned' ? (
        <Button title={t("I've arrived at the checkpoint")} onPress={() => act('arrive', t("I've arrived at the checkpoint"), t('Both passengers will be told you are waiting.'))} />
      ) : null}
      {arrived && !allAbsent ? (
        <Button title={t('Start trip')} disabled={!canStart} onPress={() => act('start', t('Start trip'), t('Make sure the passengers are seated as shown.'))} />
      ) : null}
      {mine && ride.status === 'in_progress' ? (
        <Button title={t('Complete trip')} onPress={() => act('complete', t('Complete trip'), t('Cash passengers pay you their share now. In-app payments and the fixed fee are settled automatically.'))} />
      ) : null}
      {ride.status === 'awaiting_driver' ? (
        <Button title={t('Accept this ride')} onPress={async () => { await api.post(`/driver/rides/${ride.id}/accept`); await reload(); }} />
      ) : null}
      <Gap />
      <RatePeople ride={ride} meId={user.id} onDone={reload} />
      <PickupStopsCard ride={ride} />
      {mine ? <SafetyActions ride={ride} viewer="driver" /> : null}
      <SeatMap seating={ride.seating} />
      <FareBox fare={ride.fare} mode="driver" />
      <PeopleCard ride={ride} viewer="driver" />
      <Timeline ride={ride} />
      {mine && ride.status === 'driver_assigned' ? (
        <Button variant="danger" title={t("I can't make this ride")} onPress={async () => {
          if (!(await confirm(t('Withdraw from this ride?'), t('The passengers will be notified and the ride will be offered to other drivers.'), t('Withdraw'), true))) return;
          await api.post(`/driver/rides/${ride.id}/withdraw`, {});
          router.replace('/driver/rides');
        }} />
      ) : null}
    </Screen>
  );
}
