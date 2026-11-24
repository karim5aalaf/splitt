import { router } from 'expo-router';
import React from 'react';
import { Text, View } from 'react-native';
import { DebtBanner, VerificationBanner } from '../../../components/shared-screens';
import { Badge, Banner, Button, Card, colors, confirm, Empty, ErrorState, InfoRow, Loading, Muted, Row, Screen, SectionTitle } from '../../../components/ui';
import { api } from '../../../lib/api';
import { egp, num, prettyDate, prettyTime, REQUEST_STATUS, RIDE_STATUS, WEEKDAYS } from '../../../lib/format';
import { t, listSep } from '../../../lib/i18n';
import { useLoader, useSession } from '../../../lib/session';
import type { OwnRequest, Recurring } from '../../../lib/types';

function RequestCard({ r, onChanged }: { r: OwnRequest; onChanged: () => void }) {
  const st = r.sharedRide ? RIDE_STATUS[r.sharedRide.status] : REQUEST_STATUS[r.status];
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <Badge label={t(st.label)} tone={st.tone} />
        <Muted>{prettyDate(r.travelDate)}</Muted>
      </Row>
      <Text style={{ fontSize: 18, fontWeight: '800', color: colors.text, marginTop: 8 }}>{r.destination.name}</Text>
      <Muted>{prettyTime(r.departureTime)} · {t('from {area}', { area: r.area.name })}</Muted>
      <Row style={{ flexWrap: 'wrap', marginTop: 4 }}>
        {r.flexMinutes ? <Badge label={t('±{n} min', { n: num(r.flexMinutes) })} tone="neutral" /> : null}
        {r.womenOnly ? <Badge label={t('Women only')} tone="info" /> : null}
        {r.recurringId ? <Badge label={t('Repeating')} tone="neutral" /> : null}
      </Row>
      {r.status === 'open' && r.proposedCheckpoint ? (
        <>
          <InfoRow label={t('Proposed checkpoint')} value={r.proposedCheckpoint.name} />
          {r.estimatedFare ? <InfoRow label={t('Estimated share')} value={t('{share} of {total}', { share: egp(r.estimatedFare.perPassenger), total: egp(r.estimatedFare.total) })} /> : null}
        </>
      ) : null}
      {r.statusReason === 'partner_cancelled' && r.status === 'open' ? <Muted style={{ color: colors.warn }}>{t('Your previous partner cancelled — your request is open again.')}</Muted> : null}
      {r.status === 'expired' && r.statusReason ? <Muted>{r.statusReason === 'no_driver' ? t('No driver accepted this ride.') : t('No partner was found in time.')}</Muted> : null}
      {r.status === 'open' ? (
        <Row style={{ marginTop: 10, flexWrap: 'wrap' }}>
          {r.pendingIncoming > 0 ? <Button small title={t('Review {n} join request(s)', { n: num(r.pendingIncoming) })} onPress={() => router.push('/passenger/requests')} /> : null}
          <Button small variant="secondary" title={t('See matching passengers')}
            onPress={() => router.push({ pathname: '/passenger/find', params: { requestId: String(r.id) } })} />
        </Row>
      ) : null}
      {r.sharedRide ? <Button small variant="ghost" title={t('View ride details')} onPress={() => router.push(`/passenger/ride/${r.sharedRide!.id}`)} /> : null}
      {r.status === 'open' ? (
        <Button small variant="ghost" title={t('Cancel request')} onPress={async () => {
          if (!(await confirm(t('Cancel this request?'), t('Other passengers will no longer see it.'), t('Cancel request'), true))) return;
          await api.post(`/passenger/requests/${r.id}/cancel`);
          onChanged();
        }} />
      ) : null}
    </Card>
  );
}

function RecurringCard({ r, onChanged }: { r: Recurring; onChanged: () => void }) {
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text, flex: 1 }}>{r.destination.name}</Text>
        <Badge label={r.isActive ? t('Active') : t('Paused')} tone={r.isActive ? 'good' : 'neutral'} />
      </Row>
      <Muted>{r.weekdays.map((d) => t(WEEKDAYS[d])).join(listSep())} · {prettyTime(r.departureTime)} · {t('from {area}', { area: r.area.name })}</Muted>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <Button small variant="secondary" title={r.isActive ? t('Pause') : t('Resume')} onPress={async () => {
          await api.post(`/passenger/recurring/${r.id}/${r.isActive ? 'pause' : 'resume'}`);
          onChanged();
        }} />
        <Button small variant="ghost" title={t('Delete')} onPress={async () => {
          if (!(await confirm(t('Delete repeating ride?'), t('Rides already posted stay in My trips.'), t('Delete'), true))) return;
          await api.post(`/passenger/recurring/${r.id}/delete`);
          onChanged();
        }} />
      </View>
    </Card>
  );
}

export default function MyTrips() {
  const { user, meta } = useSession();
  const { data, error, loading, reload } = useLoader(async () => {
    const [requests, recurring] = await Promise.all([api.get<OwnRequest[]>('/passenger/requests'), api.get<Recurring[]>('/passenger/recurring')]);
    return { requests, recurring };
  });
  if (!user) return null;
  const reqs = data?.requests ?? [];
  const active = reqs.filter((r) => r.status === 'open' || r.status === 'matched');
  const past = reqs.filter((r) => !(r.status === 'open' || r.status === 'matched'));
  const tomorrow = meta?.bookableDates[0];

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <VerificationBanner user={user} />
      <DebtBanner user={user} />
      {user.verificationStatus === 'approved' && tomorrow && user.walletBalance >= 0 ? (
        <Banner tone="info" title={t('Booking is open for {date}', { date: prettyDate(tomorrow) })}
          action={<Button small title={t('Book a shared ride')} onPress={() => router.push('/passenger/book')} />}>
          {t("Rides are booked the day before. Same-day bookings aren't possible.")}
        </Banner>
      ) : null}
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && reqs.length === 0 && data.recurring.length === 0
        ? <Empty title={t('No trips yet')} body={t("Book tomorrow's trip and we'll show you passengers going the same way.")} /> : null}
      {active.length > 0 ? <SectionTitle>{t('Upcoming')}</SectionTitle> : null}
      {active.map((r) => <RequestCard key={r.id} r={r} onChanged={reload} />)}
      {data?.recurring.length ? <SectionTitle>{t('Repeating rides')}</SectionTitle> : null}
      {data?.recurring.map((r) => <RecurringCard key={r.id} r={r} onChanged={reload} />)}
      {past.length > 0 ? <SectionTitle>{t('History')}</SectionTitle> : null}
      {past.map((r) => <RequestCard key={r.id} r={r} onChanged={reload} />)}
    </Screen>
  );
}
