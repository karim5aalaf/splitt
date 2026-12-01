import { router } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Icon } from '../../../components/Icon';
import { PressableScale } from '../../../components/motion';
import { DebtBanner, PendingApproval } from '../../../components/shared-screens';
import { Badge, Button, Card, colors, confirm, Empty, ErrorState, IconBubble, InfoRow, Loading, Muted, Row, Screen, SectionTitle, tracking } from '../../../components/ui';
import { api } from '../../../lib/api';
import { egp, num, prettyDate, prettyTime, REQUEST_STATUS, RIDE_STATUS, WEEKDAYS } from '../../../lib/format';
import { t, listSep } from '../../../lib/i18n';
import { useLoader, useSession } from '../../../lib/session';
import type { OwnRequest, Recurring } from '../../../lib/types';

function RequestCard({ r, onChanged }: { r: OwnRequest; onChanged: () => void }) {
  const st = r.sharedRide?.missed ? { label: 'You missed this ride', tone: 'bad' as const }
    : r.sharedRide ? RIDE_STATUS[r.sharedRide.status] : REQUEST_STATUS[r.status];
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <Badge label={t(st.label)} tone={st.tone} />
        <Muted>{prettyDate(r.travelDate)}</Muted>
      </Row>
      <Row style={{ marginTop: 12, gap: 12 }}>
        <IconBubble name="flag" size={40} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 18, fontWeight: '800', color: colors.text }}>{r.destination.name}</Text>
          <Row style={{ gap: 5, marginTop: 2 }}>
            <Icon name="clock" size={14} color={colors.muted} />
            <Muted>{r.returnOf
              ? `${t('Back by {time}', { time: prettyTime(r.arrivalTime) })} · ${t('from {area}', { area: r.proposedCheckpoint?.name ?? r.area.name })}`
              : `${t('Arrive by {time}', { time: prettyTime(r.arrivalTime) })} · ${t('from {area}', { area: r.area.name })}`}</Muted>
          </Row>
        </View>
      </Row>
      <Row style={{ flexWrap: 'wrap', marginTop: 4 }}>
        {r.flexMinutes ? <Badge label={t('±{n} min', { n: num(r.flexMinutes) })} tone="neutral" /> : null}
        {r.womenOnly ? <Badge label={t('Women only')} tone="info" /> : null}
        {r.recurringId ? <Badge label={t('Repeating')} tone="neutral" /> : null}
        {r.returnOf ? <Badge label={t('Way back')} tone="info" /> : null}
        {r.pickupMode === 'home' ? <Badge label={t('Home pickup')} tone="info" /> : null}
      </Row>
      {r.status === 'open' && r.pickupMode === 'home' ? (
        r.estimatedFare ? <InfoRow label={t('Estimated share')} value={t('{share} + home pickup charge', { share: egp(r.estimatedFare.perPassenger) })} /> : null
      ) : r.status === 'open' && r.proposedCheckpoint ? (
        <>
          <InfoRow label={r.returnOf ? t('Pickup') : t('Proposed meeting point')} value={r.proposedCheckpoint.name} />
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
      <Muted>{r.weekdays.map((d) => t(WEEKDAYS[d])).join(listSep())} · {t('Arrive by {time}', { time: prettyTime(r.arrivalTime) })} · {t('from {area}', { area: r.area.name })}</Muted>
      {r.returnArrivalTime ? <Muted>{t('Way back: back by {time}', { time: prettyTime(r.returnArrivalTime) })}</Muted> : null}
      {r.partner ? <Badge label={t('Weekly partner: {name}', { name: r.partner.name })} tone="good" /> : null}
      <Muted style={{ marginTop: 4 }}>{r.isActive
        ? t('Each trip is posted automatically 2 days before.')
        : t('Paused: no new trips are posted. Trips already posted stay booked; cancel them under Upcoming if you do not need them.')}</Muted>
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
  // A ride you were marked absent from is over for you, even while it goes on for your partner.
  const isActive = (r: OwnRequest) => (r.status === 'open' || r.status === 'matched') && !r.sharedRide?.missed;
  // Upcoming: soonest first (the list comes newest first, which suits the history).
  const active = reqs.filter(isActive).sort((a, b) => `${a.travelDate} ${a.arrivalTime}`.localeCompare(`${b.travelDate} ${b.arrivalTime}`));
  const past = reqs.filter((r) => !isActive(r));
  const tomorrow = meta?.bookableDates[0];

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <PendingApproval user={user} />
      <DebtBanner user={user} />
      {user.verificationStatus === 'approved' && tomorrow && user.walletBalance >= 0 ? (
        <View style={st.hero}>
          <HeroBackdrop />
          <Text style={st.heroHi}>{t('Hi {name}', { name: user.fullName.split(' ')[0] })}</Text>
          <Text style={[st.heroTitle, tracking(-0.3)]}>{t('Where are you going next?')}</Text>
          <Text style={st.heroBody}>{t('Book 12 hours to 7 days ahead. Choose when you want to arrive; we work out your pickup time.')}</Text>
          <PressableScale onPress={() => router.push('/passenger/book')} style={st.heroBtn} accessibilityRole="button">
            <Icon name="plus" size={19} color={colors.primaryDark} />
            <Text style={st.heroBtnText}>{t('Book a shared ride')}</Text>
          </PressableScale>
        </View>
      ) : null}
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && user.verificationStatus === 'approved' && reqs.length === 0 && data.recurring.length === 0
        ? <Empty icon="car" title={t('No trips yet')} body={t("Book a trip and we'll show you passengers going the same way.")} /> : null}
      {active.length > 0 ? <SectionTitle>{t('Upcoming')}</SectionTitle> : null}
      {active.map((r) => <RequestCard key={r.id} r={r} onChanged={reload} />)}
      {data?.recurring.length ? <SectionTitle>{t('Repeating rides')}</SectionTitle> : null}
      {data?.recurring.map((r) => <RecurringCard key={r.id} r={r} onChanged={reload} />)}
      {past.length > 0 ? <SectionTitle>{t('History')}</SectionTitle> : null}
      {past.map((r) => <RequestCard key={r.id} r={r} onChanged={reload} />)}
    </Screen>
  );
}

/** Clean glossy blue gradient, the colours of the app icon (no decoration behind the text). */
function HeroBackdrop() {
  return (
    <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" preserveAspectRatio="none" pointerEvents="none">
      <Defs>
        <LinearGradient id="heroG" x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor="#0866DA" /><Stop offset="1" stopColor="#3C93EE" />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#heroG)" />
    </Svg>
  );
}

const st = StyleSheet.create({
  hero: { backgroundColor: colors.primary, borderRadius: 24, padding: 20, marginBottom: 18, overflow: 'hidden', boxShadow: '0 12px 30px rgba(11, 107, 219, 0.32)' },
  heroHi: { color: '#D6E8FD', fontSize: 14, fontWeight: '700' },
  heroTitle: { color: '#fff', fontSize: 22, fontWeight: '800', marginTop: 4 },
  heroBody: { color: '#DCEBFC', fontSize: 14, lineHeight: 20, marginTop: 6 },
  heroBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#fff', borderRadius: 14, minHeight: 48, marginTop: 16 },
  heroBtnText: { color: colors.primaryDark, fontSize: 16, fontWeight: '800' },
});
