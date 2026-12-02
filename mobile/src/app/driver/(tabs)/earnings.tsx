import { router } from 'expo-router';
import React from 'react';
import { Text } from 'react-native';
import { Badge, Card, colors, Empty, ErrorState, InfoRow, Loading, Muted, Row, Screen, SectionTitle } from '../../../components/ui';
import { api } from '../../../lib/api';
import { egp, num, prettyDate, prettyTime } from '../../../lib/format';
import { t } from '../../../lib/i18n';
import { useLoader } from '../../../lib/session';

interface Earnings {
  completedRides: number; grossFares: number; platformFees: number; netEarnings: number; feesDue: number; feePerRide: number; walletBalance: number;
  rides: { rideId: number; travelDate: string; arrivalTime: string; pickupTime: string; total: number; fee: number; net: number; bonus: number; feeStatus: 'due' | 'settled' }[];
}

export default function DriverEarnings() {
  const { data, error, loading, reload } = useLoader(() => api.get<Earnings>('/driver/earnings'));
  return (
    <Screen refreshing={loading} onRefresh={reload}>
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data ? (
        <>
          <Card>
            <Muted>{t('Net earnings')}</Muted>
            <Text style={{ fontSize: 34, fontWeight: '800', color: colors.primary }}>{egp(data.netEarnings)}</Text>
            <InfoRow label={t('Completed rides')} value={num(data.completedRides)} />
            <InfoRow label={t('Fares collected')} value={egp(data.grossFares)} />
            <InfoRow label={t('Splitt fees ({fee} × {n})', { fee: egp(data.feePerRide), n: num(data.completedRides) })} value={`− ${egp(data.platformFees)}`} />
            <InfoRow label={t('Cash fees still to pay Splitt')} value={egp(data.feesDue)} strong />
          </Card>
          <Card>
            <SectionTitle>{t('In-app wallet')}</SectionTitle>
            <InfoRow label={t('Balance to be paid out')} value={egp(data.walletBalance)} strong />
            <Muted>{t('Shares paid in the app land here, already minus the fixed fee. Splitt pays out your balance regularly.')}</Muted>
          </Card>
          <Muted style={{ marginBottom: 8 }}>{t('Splitt charges a fixed {fee} per completed ride — never a percentage. You keep the rest.', { fee: egp(data.feePerRide) })}</Muted>
          <SectionTitle>{t('Completed rides')}</SectionTitle>
          {data.rides.length === 0 ? <Empty icon="cash" title={t('No completed rides yet')} /> : null}
          {data.rides.map((r) => (
            // Tap a ride for its trip statement (what each passenger paid, the fee, what you kept).
            <Card key={r.rideId} onPress={() => router.push({ pathname: '/receipt/[id]', params: { id: String(r.rideId) } })}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Text style={{ fontWeight: '700', color: colors.text }}>{prettyDate(r.travelDate)} · {prettyTime(r.pickupTime)}</Text>
                <Badge label={r.feeStatus === 'due' ? t('Fee due') : t('Fee settled')} tone={r.feeStatus === 'due' ? 'warn' : 'good'} />
              </Row>
              <InfoRow label={t('Fare')} value={egp(r.total)} />
              <InfoRow label={t('Fee')} value={`− ${egp(r.fee)}`} />
              <InfoRow label={t('Net')} value={egp(r.net)} strong />
              <Muted style={{ fontSize: 12 }}>{t('Tap for the trip statement')}</Muted>
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  );
}
