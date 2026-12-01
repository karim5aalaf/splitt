import { useLocalSearchParams } from 'expo-router';
import React, { useEffect } from 'react';
import { Text } from 'react-native';
import { MiniMap } from '../../components/MiniMap';
import { eventLabel } from '../../components/ride';
import { Badge, Card, colors, Empty, InfoRow, Loading, Muted, Row, Screen, SectionTitle } from '../../components/ui';
import { api } from '../../lib/api';
import { cairoDateTime, prettyDate, prettyTime, RIDE_STATUS } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useLoader } from '../../lib/session';
import type { SharedTrip } from '../../lib/types';

/** Public "follow my trip" page opened from a link a passenger shared. No sign-in needed. */
export default function SharedTripPage() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const { data: trip, error, loading, reload } = useLoader(() => api.get<SharedTrip>(`/share/${token}`), [token], { requireAuth: false });
  // Family usually opens this in a browser, where "pull down to refresh" doesn't exist: refresh every minute.
  useEffect(() => {
    const timer = setInterval(reload, 60_000);
    return () => clearInterval(timer);
  }, [reload]);
  if (error) return <Screen><Empty icon="shield" title={t('This trip link is no longer active.')} body={t('The person who shared it has stopped sharing, or the trip is over.')} /></Screen>;
  if (!trip) return <Screen><Loading /></Screen>;
  const s = RIDE_STATUS[trip.status];
  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Card>
        <Row style={{ justifyContent: 'space-between' }}>
          <Badge label={t(s.label)} tone={s.tone} />
          <Muted>{t('Updated {time}', { time: cairoDateTime(trip.updatedAt) })}</Muted>
        </Row>
        <Text style={{ fontSize: 20, fontWeight: '800', color: colors.text, marginTop: 10 }}>
          {t('{name} is travelling to {dest}', { name: trip.sharedBy, dest: trip.destination.name })}
        </Text>
        <Muted>{prettyDate(trip.travelDate)} · {t('Pickup {p} · arrive {a}', { p: prettyTime(trip.pickupTime), a: prettyTime(trip.arrivalTime) })}</Muted>
      </Card>
      <Card>
        <SectionTitle>{t('Pickup')}</SectionTitle>
        {trip.checkpoint ? (
          <>
            <Text style={{ fontSize: 16, fontWeight: '700', color: colors.text }}>{trip.checkpoint.name}</Text>
            <Muted>{[trip.checkpoint.landmark, trip.checkpoint.area].filter(Boolean).join(' · ')}</Muted>
            <MiniMap lat={trip.checkpoint.lat} lng={trip.checkpoint.lng} label={trip.checkpoint.name} />
          </>
        ) : <Text style={{ fontSize: 16, fontWeight: '700', color: colors.text }}>{t('At home')}</Text>}
      </Card>
      <Card>
        <SectionTitle>{t('Driver')}</SectionTitle>
        {trip.driver ? (
          <>
            <InfoRow label={t('Name')} value={trip.driver.firstName} />
            <InfoRow label={t('Car')} value={trip.driver.vehicle} />
            <InfoRow label={t('Plate')} value={trip.driver.plateNumber} strong />
          </>
        ) : <Muted>{t('No driver assigned yet.')}</Muted>}
      </Card>
      <Card>
        <SectionTitle>{t('Timeline')}</SectionTitle>
        {trip.timeline.map((e, i) => <InfoRow key={i} label={eventLabel(e.event)} value={cairoDateTime(e.at)} />)}
      </Card>
      <Muted>{t('This page updates by itself every minute. In an emergency call 122.')}</Muted>
    </Screen>
  );
}
