import React, { useState } from 'react';
import { rideDestinationLabel } from '../../components/dropoff';
import { REASON_LABELS } from '../../components/ride';
import { Text } from 'react-native';
import { Badge, Card, Chips, colors, Empty, ErrorState, InfoRow, Loading, Muted, Row, Screen } from '../../components/ui';
import { api } from '../../lib/api';
import { egp, prettyDate, prettyTime, RIDE_STATUS, seatLabel } from '../../lib/format';
import { arrow, t, listSep } from '../../lib/i18n';
import { useLoader } from '../../lib/session';
import type { Ride, RideStatus } from '../../lib/types';

export default function AdminRides() {
  const [status, setStatus] = useState<RideStatus | 'all'>('all');
  const { data, error, loading, reload } = useLoader(() => api.get<Ride[]>('/admin/rides', { status: status === 'all' ? undefined : status }), [status]);
  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Chips value={status} onChange={setStatus}
        options={[{ value: 'all' as const, label: t('All') }, ...(Object.keys(RIDE_STATUS) as RideStatus[]).map((k) => ({ value: k, label: t(RIDE_STATUS[k].label) }))]} />
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && data.length === 0 ? <Empty icon="route" title={t('No rides')} /> : null}
      {data?.map((r) => (
        <Card key={r.id}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Row>
              <Badge label={t(RIDE_STATUS[r.status].label)} tone={RIDE_STATUS[r.status].tone} />
              {r.womenOnly ? <Badge label={t('Women only')} tone="info" /> : null}
            </Row>
            <Muted>#{r.id} · {prettyDate(r.travelDate)} · {t('Pickup {p} · arrive {a}', { p: prettyTime(r.pickupTime), a: prettyTime(r.arrivalTime) })}</Muted>
          </Row>
          <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text, marginTop: 8 }}>{r.checkpoint.name} {arrow()} {rideDestinationLabel(r)}</Text>
          {/* Each passenger's own amount (it includes their home pickup or second drop-off, if any). */}
          <InfoRow label={t('Passengers')} value={r.seating.map((p) => `${p.name} (${seatLabel(p.seat)}, ${p.boardStatus === 'no_show' ? t('No-show') : t('pays {amount}', { amount: egp(p.fareShare) })})`).join(listSep())} />
          <InfoRow label={t('Driver')} value={r.driver ? `${r.driver.name} · ${r.driver.vehicle.plateNumber}` : '—'} />
          <InfoRow label={t('Total fare')} value={egp(r.fare.total)} />
          <InfoRow label={t('Splitt fee')} value={egp(r.fare.platformFee)} />
          {r.statusReason ? <Muted>{t('Reason: {r}', { r: t(REASON_LABELS[r.statusReason] ?? r.statusReason.replace(/_/g, ' ')) })}</Muted> : null}
        </Card>
      ))}
    </Screen>
  );
}
