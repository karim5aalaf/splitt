import { router } from 'expo-router';
import { firstStopLabel, rideDestinationLabel } from '../../../components/dropoff';
import React from 'react';
import { Text, View } from 'react-native';
import { LicenseNotice, PendingApproval } from '../../../components/shared-screens';
import { Badge, Button, Card, colors, confirm, Empty, ErrorState, InfoRow, Loading, Muted, notifyUser, Row, Screen } from '../../../components/ui';
import { api } from '../../../lib/api';
import { cairoTime, egp, genderLabel, num, prettyDate, prettyTime, seatLabel } from '../../../lib/format';
import { arrow, t } from '../../../lib/i18n';
import { useLoader, useSession } from '../../../lib/session';
import type { Ride } from '../../../lib/types';

/** Stage 7–8: confirmed passenger pairs the driver can accept or decline. */
export default function DriverRequests() {
  const { user } = useSession();
  const approved = user?.verificationStatus === 'approved';
  const { data, error, loading, reload } = useLoader(
    () => (approved ? api.get<Ride[]>('/driver/available') : Promise.resolve([] as Ride[])), [approved]);
  if (!user) return null;
  if (!approved) return <Screen><PendingApproval user={user} /></Screen>;

  const accept = async (r: Ride) => {
    const ok = await confirm(t('Accept this ride?'),
      t('2 passengers to {dest}\nBe at {cp} by {time} on {date}.\nYou earn {net} (fare {total} − {fee} fee).', {
        dest: rideDestinationLabel(r), cp: firstStopLabel(r), time: cairoTime(r.checkpointArrivalAt), date: prettyDate(r.travelDate),
        net: egp(r.fare.driverNet), total: egp(r.fare.total), fee: egp(r.fare.platformFee) }), t('Accept ride'));
    if (!ok) return;
    await api.post(`/driver/rides/${r.id}/accept`);
    router.push(`/driver/ride/${r.id}`);
  };

  const decline = async (r: Ride) => {
    if (!(await confirm(t('Decline this ride?'), t('It will be hidden from you and offered to other drivers.'), t('Decline'), true))) return;
    await api.post(`/driver/rides/${r.id}/reject`, {});
    notifyUser(t('Declined'), t('The ride stays available to other drivers.'));
    await reload();
  };

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <LicenseNotice user={user} withAction />
      <Muted style={{ marginBottom: 10 }}>{t('Confirmed passenger pairs in your service areas. Every ride has exactly 2 passengers, going to the same place or to two places up to 3 km apart.')}</Muted>
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && data.length === 0 ? <Empty icon="car" title={t('No ride requests right now')} body={t("New shared rides appear here as passengers are matched. We'll notify you.")} /> : null}
      {data?.map((r) => (
        <Card key={r.id}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Row>
              <Badge label={t('2 passengers')} tone="info" />
              {r.womenOnly ? <Badge label={t('Women only')} tone="info" /> : null}
            </Row>
            <Muted>{prettyDate(r.travelDate)}</Muted>
          </Row>
          <Text style={{ fontSize: 18, fontWeight: '800', color: colors.text, marginTop: 8 }}>{firstStopLabel(r)} {arrow()} {rideDestinationLabel(r)}</Text>
          <InfoRow label={t('Pickup time')} value={prettyTime(r.pickupTime)} strong />
          <InfoRow label={t('Passengers arrive by')} value={prettyTime(r.arrivalTime)} />
          {r.driverBonus ? <InfoRow label={t('Splitt bonus')} value={'+' + egp(r.driverBonus)} strong /> : null}
          <InfoRow label={t('Arrive at the meeting point by')} value={cairoTime(r.checkpointArrivalAt)} strong />
          <InfoRow label={t('Distance')} value={t('~{km} km · ~{min} min', { km: num(r.distanceKm), min: num(r.estDurationMin) })} />
          <InfoRow label={t('Passengers')} value={r.seating.map((p) => `${genderLabel(p.gender)} (${seatLabel(p.seat)})`).join(' · ')} />
          <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 8 }} />
          <InfoRow label={t('Total fare')} value={egp(r.fare.total)} />
          <InfoRow label={t('Splitt fee (fixed)')} value={`− ${egp(r.fare.platformFee)}`} />
          <InfoRow label={t('You earn')} value={egp(r.fare.driverNet)} strong />
          {r.acceptBy ? <Muted>{t('Accept by {time} on {date}', { time: cairoTime(r.acceptBy), date: prettyDate(r.travelDate) })}</Muted> : null}
          {r.timeConflict ? <Muted style={{ color: colors.danger }}>{t('Overlaps with one of your accepted rides.')}</Muted> : null}
          <Row style={{ marginTop: 10 }}>
            <Button style={{ flex: 1 }} small variant="danger" title={t('Decline')} onPress={() => decline(r)} />
            <Button style={{ flex: 1 }} small variant="secondary" title={t('Details')} onPress={() => router.push(`/driver/ride/${r.id}`)} />
            <Button style={{ flex: 1 }} small title={t('Accept')} disabled={r.timeConflict} onPress={() => accept(r)} />
          </Row>
        </Card>
      ))}
    </Screen>
  );
}
