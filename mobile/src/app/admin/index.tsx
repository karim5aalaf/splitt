import React, { useEffect, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { openInMaps } from '../../components/MiniMap';
import { LanguagePicker } from '../../components/shared-screens';
import { Banner, Button, Card, colors, confirm, ErrorState, Field, InfoRow, Loading, Muted, notifyUser, Row, Screen, SectionTitle } from '../../components/ui';
import { api } from '../../lib/api';
import { cairoDateTime, egp, num, RIDE_STATUS } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useLoader, useSession } from '../../lib/session';
import type { RideStatus } from '../../lib/types';

interface Stats {
  ridesByStatus: Partial<Record<RideStatus, number>>;
  openRequests: number;
  openSos: number;
  activeRecurring: number;
  averageRating: number | null;
  users: Record<string, number>;
  revenue: { feePerCompletedRide: number; completedRides: number; platformRevenue: number; outstandingFromDrivers: number };
}
interface Tariff { baseFare: number; perKm: number; minFare: number; roundTo: number; platformFeePerRide: number }
interface Fee { id: number; rideId: number; driverId: number; driverName: string; amount: number; status: 'due' | 'settled' }
interface Sos { id: number; rideId: number; user: { name: string; phone: string; role: string }; lat: number | null; lng: number | null; note: string | null; createdAt: string }
interface Balance { driverId: number; name: string; balance: number }
interface AppErrors { lastWeek: number; latest: { message: string; platform: string; screen: string | null; lastAt: string; count: number; people: number; crashed: boolean }[] }
const PLATFORMS: Record<string, string> = { ios: 'iPhone', android: 'Android', web: 'Web' };

export default function AdminOverview() {
  const { signOut } = useSession();
  const stats = useLoader(() => api.get<Stats>('/admin/stats'));
  const fees = useLoader(() => api.get<Fee[]>('/admin/fees', { status: 'due' }));
  const tariff = useLoader(() => api.get<Tariff>('/admin/tariff'));
  const sos = useLoader(() => api.get<Sos[]>('/admin/sos', { status: 'open' }));
  const balances = useLoader(() => api.get<Balance[]>('/admin/driver-balances'));
  const appErrors = useLoader(() => api.get<AppErrors>('/admin/app-errors'));
  const [tf, setTf] = useState<Record<string, string>>({});
  useEffect(() => {
    if (tariff.data) setTf({ baseFare: String(tariff.data.baseFare), perKm: String(tariff.data.perKm), minFare: String(tariff.data.minFare), roundTo: String(tariff.data.roundTo) });
  }, [tariff.data]);

  const reloadAll = () => Promise.all([stats.reload(), fees.reload(), sos.reload(), balances.reload(), appErrors.reload()]);
  const dueByDriver = Object.values((fees.data ?? []).reduce<Record<number, { id: number; name: string; total: number; count: number }>>((acc, f) => {
    acc[f.driverId] ??= { id: f.driverId, name: f.driverName, total: 0, count: 0 };
    acc[f.driverId].total += f.amount;
    acc[f.driverId].count += 1;
    return acc;
  }, {}));

  const s = stats.data;
  return (
    <Screen refreshing={stats.loading} onRefresh={() => { void reloadAll(); }}>
      {sos.data?.length ? (
        <Banner tone="bad" title={t('{n} open SOS alert(s)', { n: num(sos.data.length) })}>
          {t('Contact the user immediately and escalate to the police (122) if needed.')}
        </Banner>
      ) : null}
      {sos.data?.map((a) => (
        <Card key={a.id} style={{ borderColor: colors.danger }}>
          <Text style={{ fontWeight: '800', color: colors.danger }}>{t('SOS · Ride #{id}', { id: a.rideId })}</Text>
          <InfoRow label={t('From')} value={`${a.user.name} (${t(a.user.role === 'driver' ? 'Driver' : 'Passenger')})`} />
          <InfoRow label={t('Time')} value={cairoDateTime(a.createdAt)} />
          {a.note ? <InfoRow label={t('Note')} value={a.note} /> : null}
          <Row style={{ marginTop: 8, flexWrap: 'wrap' }}>
            <Button small title={t('Call {phone}', { phone: a.user.phone })} onPress={() => Linking.openURL(`tel:${a.user.phone}`)} />
            {a.lat != null && a.lng != null ? <Button small variant="secondary" title={t('Location')} onPress={() => openInMaps(a.lat!, a.lng!, 'SOS')} /> : null}
            <Button small variant="ghost" title={t('Mark resolved')} onPress={async () => { await api.post(`/admin/sos/${a.id}/resolve`); await reloadAll(); }} />
          </Row>
        </Card>
      ))}

      {stats.error ? <ErrorState message={stats.error} onRetry={stats.reload} /> : null}
      {!s ? <Loading /> : (
        <>
          <Card>
            <Muted>{t('Platform revenue ({fee} × completed rides)', { fee: egp(s.revenue.feePerCompletedRide) })}</Muted>
            <Text style={{ fontSize: 34, fontWeight: '800', color: colors.primary }}>{egp(s.revenue.platformRevenue)}</Text>
            <InfoRow label={t('Completed rides')} value={num(s.revenue.completedRides)} />
            <InfoRow label={t('Outstanding cash fees from drivers')} value={egp(s.revenue.outstandingFromDrivers)} strong />
          </Card>
          <Card>
            <SectionTitle>{t('Rides')}</SectionTitle>
            <InfoRow label={t('Open passenger requests')} value={num(s.openRequests)} />
            <InfoRow label={t('Active repeating rides')} value={num(s.activeRecurring)} />
            <InfoRow label={t('Average rating')} value={s.averageRating != null ? `★ ${num(s.averageRating)}` : '—'} />
            {(Object.keys(RIDE_STATUS) as RideStatus[]).map((k) => <InfoRow key={k} label={t(RIDE_STATUS[k].label)} value={num(s.ridesByStatus[k] ?? 0)} />)}
          </Card>
          <Card>
            <SectionTitle>{t('Accounts')}</SectionTitle>
            {Object.entries(s.users).map(([k, n]) => {
              const [role, status] = k.split(':');
              return <InfoRow key={k} label={`${t(role === 'driver' ? 'Driver' : role === 'admin' ? 'Admin' : 'Passenger')} · ${t(status === 'approved' ? 'Verified' : status === 'rejected' ? 'Rejected' : 'Pending review')}`} value={num(n)} />;
            })}
          </Card>
        </>
      )}

      <Card>
        <SectionTitle>{t('Cash fees to collect')}</SectionTitle>
        {dueByDriver.length === 0 ? <Muted>{t('No outstanding fees.')}</Muted> : null}
        {dueByDriver.map((d) => (
          <Row key={d.id} style={{ justifyContent: 'space-between', paddingVertical: 6 }}>
            <Text style={{ flex: 1, color: colors.text }}>{d.name} · {d.count === 1 ? t('1 ride') : t('{n} rides', { n: num(d.count) })} · {egp(d.total)}</Text>
            <Button small variant="secondary" title={t('Mark collected')} onPress={async () => {
              if (!(await confirm(t('Mark collected'), t('Confirm that {name} paid {amount} in Splitt fees in cash.', { name: d.name, amount: egp(d.total) })))) return;
              await api.post(`/admin/drivers/${d.id}/settle-fees`);
              await reloadAll();
            }} />
          </Row>
        ))}
      </Card>

      <Card>
        <SectionTitle>{t('Driver wallet payouts')}</SectionTitle>
        {(balances.data ?? []).filter((b) => b.balance > 0).length === 0 ? <Muted>{t('Nothing to pay out.')}</Muted> : null}
        {(balances.data ?? []).filter((b) => b.balance > 0).map((b) => (
          <Row key={b.driverId} style={{ justifyContent: 'space-between', paddingVertical: 6 }}>
            <Text style={{ flex: 1, color: colors.text }}>{b.name} · {egp(b.balance)}</Text>
            <Button small variant="secondary" title={t('Mark paid out')} onPress={async () => {
              if (!(await confirm(t('Mark paid out'), t('Confirm that you paid {amount} to {name}. Their wallet goes back to zero.', { name: b.name, amount: egp(b.balance) })))) return;
              await api.post(`/admin/drivers/${b.driverId}/payout`);
              await reloadAll();
            }} />
          </Row>
        ))}
      </Card>

      <Card>
        <SectionTitle>{t('App problems (last 7 days)')}</SectionTitle>
        {appErrors.data && appErrors.data.lastWeek === 0 ? <Muted>{t('No crashes or errors reported by the app.')}</Muted> : null}
        {appErrors.data?.latest.map((e) => (
          <View key={`${e.platform}-${e.message}`} style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.line }}>
            <Text style={{ color: e.crashed ? colors.danger : colors.text, fontWeight: '700' }} numberOfLines={2}>{e.message}</Text>
            <Muted style={{ fontSize: 12 }}>
              {[PLATFORMS[e.platform] ?? e.platform, e.screen, e.count === 1 ? t('once') : t('{n} times', { n: num(e.count) }),
                e.people === 1 ? t('1 person') : e.people > 1 ? t('{n} people', { n: num(e.people) }) : null, cairoDateTime(e.lastAt)].filter(Boolean).join(' · ')}
            </Muted>
          </View>
        ))}
        {appErrors.data?.lastWeek ? <Muted style={{ marginTop: 6 }}>{t('Send these to your developer. With ALERT_WEBHOOK_URL set, each one also arrives in your team chat.')}</Muted> : null}
      </Card>

      <Card>
        <SectionTitle>{t('Fare tariff (EGP)')}</SectionTitle>
        <Muted style={{ marginBottom: 10 }}>{t('Total = max(minimum, base + per km × road km), rounded up. Passengers each pay half. The {fee} driver fee is fixed and not editable.', { fee: egp(tariff.data?.platformFeePerRide ?? 5) })}</Muted>
        <Row style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          {([['baseFare', 'Base'], ['perKm', 'Per km'], ['minFare', 'Minimum'], ['roundTo', 'Round up to']] as const).map(([k, label]) => (
            <View key={k} style={{ flexBasis: '45%', flexGrow: 1 }}>
              <Field label={t(label)} keyboardType="decimal-pad" value={tf[k] ?? ''} onChangeText={(v) => setTf({ ...tf, [k]: v })} />
            </View>
          ))}
        </Row>
        <Button small title={t('Save tariff')} onPress={async () => {
          await api.put('/admin/tariff', Object.fromEntries(Object.entries(tf).map(([k, v]) => [k, Number(v)])));
          await tariff.reload();
          notifyUser(t('Tariff saved'), t('New requests and matches use the new tariff. Existing matches keep their locked fare.'));
        }} />
      </Card>
      <Card>
        <SectionTitle>{t('Language')}</SectionTitle>
        <LanguagePicker />
      </Card>
      <Button variant="danger" title={t('Sign out')} onPress={signOut} />
    </Screen>
  );
}
