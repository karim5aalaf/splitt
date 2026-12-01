import { router } from 'expo-router';
import { rideDestinationLabel } from '../../../components/dropoff';
import React from 'react';
import { Text } from 'react-native';
import { VerificationBanner } from '../../../components/shared-screens';
import { Badge, Card, colors, Empty, ErrorState, InfoRow, Loading, Muted, Row, Screen, SectionTitle } from '../../../components/ui';
import { api } from '../../../lib/api';
import { cairoTime, egp, prettyDate, prettyTime, RIDE_STATUS } from '../../../lib/format';
import { arrow, t } from '../../../lib/i18n';
import { useLoader, useSession } from '../../../lib/session';
import type { Ride } from '../../../lib/types';

const ACTIVE = ['driver_assigned', 'driver_arrived', 'in_progress'];

export default function DriverRides() {
  const { user } = useSession();
  const approved = user?.verificationStatus === 'approved';
  const { data, error, loading, reload } = useLoader(() => (approved ? api.get<Ride[]>('/driver/rides') : Promise.resolve([] as Ride[])), [approved]);
  if (!user) return null;
  if (!approved) return <Screen><VerificationBanner user={user} /></Screen>;
  const active = data?.filter((r) => ACTIVE.includes(r.status)) ?? [];
  const past = data?.filter((r) => !ACTIVE.includes(r.status)) ?? [];

  const Item = ({ r }: { r: Ride }) => (
    <Card onPress={() => router.push(`/driver/ride/${r.id}`)}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Badge label={t(RIDE_STATUS[r.status].label)} tone={RIDE_STATUS[r.status].tone} />
        <Muted>{prettyDate(r.travelDate)}</Muted>
      </Row>
      <Text style={{ fontSize: 17, fontWeight: '800', color: colors.text, marginTop: 8 }}>{r.checkpoint.name} {arrow()} {rideDestinationLabel(r)}</Text>
      <InfoRow label={t('Pickup time')} value={prettyTime(r.pickupTime)} />
      <InfoRow label={t('Be at the meeting point')} value={cairoTime(r.checkpointArrivalAt)} />
      <InfoRow label={t('Your earnings')} value={egp(r.fare.driverNet)} strong />
    </Card>
  );

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && data.length === 0 ? <Empty icon="route" title={t('No rides yet')} body={t('Rides you accept will appear here.')} /> : null}
      {active.length ? <SectionTitle>{t('Upcoming & active')}</SectionTitle> : null}
      {active.map((r) => <Item key={r.id} r={r} />)}
      {past.length ? <SectionTitle>{t('History')}</SectionTitle> : null}
      {past.map((r) => <Item key={r.id} r={r} />)}
    </Screen>
  );
}
