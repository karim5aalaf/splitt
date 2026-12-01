import { router } from 'expo-router';
import React from 'react';
import { Text } from 'react-native';
import { DropoffNote, myShareOf, shareText } from '../../../components/dropoff';
import { PairPickupNote } from '../../../components/pickup';
import { PartnerInvites } from '../../../components/partner';
import { Badge, Button, Card, colors, confirm, Empty, ErrorState, InfoRow, Loading, Muted, Row, Screen, SectionTitle } from '../../../components/ui';
import { api } from '../../../lib/api';
import { egp, genderLabel, prettyDate, prettyTime, reputationText, REQUEST_STATUS } from '../../../lib/format';
import { t } from '../../../lib/i18n';
import { useLoader, useSession } from '../../../lib/session';
import type { JoinRequest, Ride } from '../../../lib/types';

/** Stage 4–5: join requests the passenger received (accept/decline) and sent (withdraw). */
export default function Requests() {
  const { refreshUnread } = useSession();
  const { data, error, loading, reload } = useLoader(() => api.get<JoinRequest[]>('/passenger/join-requests'));
  const incoming = data?.filter((j) => j.direction === 'incoming') ?? [];
  const outgoing = data?.filter((j) => j.direction === 'outgoing') ?? [];

  const accept = async (j: JoinRequest) => {
    const ok = await confirm(t('Share your ride?'),
      t('{name} ({gender}) will share your ride.\n\nYour pickup: {cp}\nYour share: {share}\n\nWe will then look for a driver.', {
        name: j.otherPassenger.displayName, gender: genderLabel(j.otherPassenger.gender),
        cp: j.pickup?.mode === 'home' ? t('At your home') : j.proposedCheckpoint.name,
        share: shareText(j.fare) }), t('Accept'));
    if (!ok) return;
    const ride = await api.post<Ride>(`/passenger/join-requests/${j.id}/accept`);
    void refreshUnread();
    router.push(`/passenger/ride/${ride.id}`);
  };

  const Item = ({ j }: { j: JoinRequest }) => {
    const st = REQUEST_STATUS[j.status] ?? { label: j.status, tone: 'neutral' as const };
    return (
      <Card>
        <Row style={{ justifyContent: 'space-between' }}>
          <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text, flex: 1 }}>
            {j.direction === 'incoming' ? t('{name} wants to join', { name: j.otherPassenger.displayName }) : t('You asked {name}', { name: j.otherPassenger.displayName })}
          </Text>
          <Badge label={t(st.label)} tone={st.tone} />
        </Row>
        <Muted>{genderLabel(j.otherPassenger.gender)} · {t('from {area}', { area: j.otherArea.name })}{j.otherPassenger.verified ? ` · ${t('ID verified')}` : ''}</Muted>
        <Muted>{reputationText(j.otherPassenger.reputation)}</Muted>
        <InfoRow label={t('Destination')} value={j.destination.name} />
        <InfoRow label={t('When')} value={`${prettyDate(j.travelDate)} · ${t('Arrive by {time}', { time: prettyTime(j.arrivalTime) })}`} />
        {j.pickup?.mode !== 'home' ? <InfoRow label={t('Meeting point')} value={j.proposedCheckpoint.name} /> : null}
        <InfoRow label={t('You pay')} value={egp(myShareOf(j.fare))} strong />
        <DropoffNote info={j.dropoff} fare={j.fare} />
        <PairPickupNote pickup={j.pickup} />
        {j.status === 'pending' && j.direction === 'incoming' ? (
          <Row style={{ marginTop: 10 }}>
            <Button style={{ flex: 1 }} small variant="danger" title={t('Decline')} onPress={async () => {
              if (!(await confirm(t('Decline this request?'), t("{name} won't be able to ask again for this ride.", { name: j.otherPassenger.displayName }), t('Decline'), true))) return;
              await api.post(`/passenger/join-requests/${j.id}/reject`);
              await reload();
            }} />
            <Button style={{ flex: 2 }} small title={t('Accept')} onPress={() => accept(j)} />
          </Row>
        ) : null}
        {j.status === 'pending' && j.direction === 'outgoing' ? (
          <Button small variant="ghost" title={t('Withdraw request')} onPress={async () => {
            await api.post(`/passenger/join-requests/${j.id}/cancel`);
            await reload();
          }} />
        ) : null}
      </Card>
    );
  };

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <PartnerInvites />
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && data.length === 0 ? <Empty icon="swap" title={t('No join requests')} body={t('When someone asks to share your ride — or you ask to join theirs — it shows up here.')} /> : null}
      {incoming.length ? <SectionTitle>{t('Received')}</SectionTitle> : null}
      {incoming.map((j) => <Item key={j.id} j={j} />)}
      {outgoing.length ? <SectionTitle>{t('Sent')}</SectionTitle> : null}
      {outgoing.map((j) => <Item key={j.id} j={j} />)}
    </Screen>
  );
}
