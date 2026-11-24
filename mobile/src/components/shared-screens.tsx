import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import React from 'react';
import { Platform, Text, View } from 'react-native';
import { api, errorMessage } from '../lib/api';
import { DOC_LABELS, egp, genderLabel, reputationText, timeAgo } from '../lib/format';
import { t, listSep } from '../lib/i18n';
import { routeForNotification } from '../lib/push';
import { useLoader, useSession } from '../lib/session';
import type { NotificationItem, Profile, Role } from '../lib/types';
import { Badge, Banner, Button, Card, Chips, colors, Empty, ErrorState, H1, InfoRow, Loading, Muted, notifyUser, Row, Screen, SectionTitle } from './ui';
import { LegalCard } from './legal';

export function NotificationsScreen({ role }: { role: Role }) {
  const { refreshUnread } = useSession();
  const { data, error, loading, reload } = useLoader(() => api.get<{ unread: number; items: NotificationItem[] }>('/notifications'));

  const open = async (n: NotificationItem) => {
    if (!n.read) await api.post(`/notifications/${n.id}/read`).catch(() => {});
    void refreshUnread();
    if ((n.data.rideId && role !== 'admin') || (n.type === 'match_suggestion' && n.data.requestId) || (n.data.matchRequestId && role === 'passenger')) {
      router.push(routeForNotification(role, { ...n.data, type: n.type }));
    } else void reload();
  };

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Row style={{ justifyContent: 'space-between' }}>
        <H1>{t('Notifications')}</H1>
        {data && data.unread > 0 ? (
          <Button small variant="ghost" title={t('Mark all read')} onPress={async () => { await api.post('/notifications/read-all'); await reload(); await refreshUnread(); }} />
        ) : null}
      </Row>
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && data.items.length === 0 ? <Empty title={t('No notifications yet')} body={t('Matching requests, driver updates and ride changes will appear here.')} /> : null}
      {data?.items.map((n) => (
        <Card key={n.id} onPress={() => open(n)} style={!n.read ? { borderColor: colors.primary, backgroundColor: '#F6FBFA' } : undefined}>
          <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <Text style={{ fontSize: 15, fontWeight: n.read ? '600' : '800', color: colors.text, flex: 1 }}>{n.title}</Text>
            <Muted>{timeAgo(n.createdAt)}</Muted>
          </Row>
          <Muted style={{ marginTop: 4 }}>{n.body}</Muted>
        </Card>
      ))}
    </Screen>
  );
}

async function pickAndUpload(path: string, name: string): Promise<boolean> {
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7 });
  if (res.canceled || !res.assets?.[0]) return false;
  const asset = res.assets[0];
  const form = new FormData();
  if (Platform.OS === 'web') {
    const blob = asset.file ?? (await (await fetch(asset.uri)).blob());
    form.append('file', blob, asset.fileName ?? `${name}.jpg`);
  } else {
    form.append('file', { uri: asset.uri, name: asset.fileName ?? `${name}.jpg`, type: asset.mimeType ?? 'image/jpeg' } as unknown as Blob);
  }
  await api.post(path, form);
  return true;
}
export { pickAndUpload };

export function VerificationBanner({ user }: { user: Profile }) {
  if (user.verificationStatus === 'approved') return null;
  if (user.verificationStatus === 'rejected') {
    return <Banner tone="bad" title={t('Verification not approved')}>{user.verificationNote ?? t('Please re-upload your documents from your profile.')}</Banner>;
  }
  return (
    <Banner tone="warn" title={t('Account under review')}>
      {user.missingDocuments.length
        ? t('Upload {docs} from your profile so we can verify you.', { docs: user.missingDocuments.map((d) => t(DOC_LABELS[d])).join(listSep()) })
        : user.role === 'driver' ? t('We are reviewing your documents. You will see ride requests once approved.') : t('We are reviewing your ID. You can book rides once approved.')}
    </Banner>
  );
}

/** Shown when a passenger owes money (e.g. a no-show charge). */
export function DebtBanner({ user }: { user: Profile }) {
  if (user.role !== 'passenger' || user.walletBalance >= 0) return null;
  return (
    <Banner tone="bad" title={t('Outstanding balance: {amount}', { amount: egp(-user.walletBalance) })}
      action={<Button small title={t('Open wallet')} onPress={() => router.push('/passenger/wallet')} />}>
      {t('Please settle it before booking your next ride.')}
    </Banner>
  );
}

export function LanguagePicker() {
  const { lang, setLanguage } = useSession();
  return (
    <Chips value={lang} onChange={async (l) => {
      const restart = await setLanguage(l);
      if (restart) notifyUser(l === 'ar' ? 'أعد تشغيل التطبيق' : 'Restart the app', l === 'ar' ? 'أغلق التطبيق وافتحه مرة أخرى لتطبيق اتجاه الكتابة من اليمين إلى اليسار.' : 'Close and reopen the app to switch the layout direction.');
    }} options={[{ value: 'en', label: 'English' }, { value: 'ar', label: 'العربية' }]} />
  );
}

export function ProfileScreen() {
  const { user, signOut, refreshUser } = useSession();
  if (!user) return null;
  const requiredDocs = user.role === 'driver'
    ? ['national_id_front', 'national_id_back', 'driver_license', 'vehicle_license']
    : ['national_id_front', 'national_id_back'];
  const uploaded = new Set(user.documents.map((d) => d.type));
  const statusTone = user.verificationStatus === 'approved' ? 'good' : user.verificationStatus === 'rejected' ? 'bad' : 'warn';

  return (
    <Screen onRefresh={refreshUser}>
      <H1>{user.fullName}</H1>
      <Row style={{ marginBottom: 6 }}>
        <Badge label={user.role === 'driver' ? t('Driver') : user.role === 'admin' ? t('Admin') : t('Passenger')} tone="info" />
        <Badge label={user.verificationStatus === 'approved' ? t('Verified') : user.verificationStatus === 'rejected' ? t('Rejected') : t('Pending review')} tone={statusTone} />
      </Row>
      {user.reputation ? <Muted style={{ marginBottom: 12 }}>{reputationText(user.reputation)} · {t('{n} completed rides', { n: user.reputation.completedRides })}</Muted> : null}
      <VerificationBanner user={user} />
      <DebtBanner user={user} />
      <Card>
        <SectionTitle>{t('Language')}</SectionTitle>
        <LanguagePicker />
      </Card>
      {user.role === 'passenger' ? (
        <Card onPress={() => router.push('/passenger/wallet')}>
          <SectionTitle>{t('Wallet & payment')}</SectionTitle>
          <InfoRow label={t('Balance')} value={egp(user.walletBalance)} strong />
          <InfoRow label={t('Pay rides with')} value={user.paymentMethod === 'wallet' ? t('Splitt wallet') : t('Cash')} />
          <Muted>{t('Tap to top up or change how you pay.')}</Muted>
        </Card>
      ) : null}
      <Card>
        <SectionTitle>{t('Personal information')}</SectionTitle>
        <InfoRow label={t('Phone')} value={user.phone} />
        {user.email ? <InfoRow label={t('Email')} value={user.email} /> : null}
        <InfoRow label={t('Gender')} value={genderLabel(user.gender)} />
        <InfoRow label={t('Date of birth')} value={user.dateOfBirth} />
        <InfoRow label={t('National ID')} value={user.nationalIdMasked} />
        {user.homeArea ? <InfoRow label={t('Home area')} value={user.homeArea.name} /> : null}
      </Card>
      {user.driver ? (
        <Card>
          <SectionTitle>{t('Vehicle & license')}</SectionTitle>
          <InfoRow label={t('Vehicle')} value={`${user.driver.vehicle.color} ${user.driver.vehicle.make} ${user.driver.vehicle.model} ${user.driver.vehicle.year}`} />
          <InfoRow label={t('Plate')} value={user.driver.vehicle.plateNumber} />
          <InfoRow label={t('Passenger seats')} value={t('{f} front · {r} rear', { f: user.driver.vehicle.frontPassengerSeats, r: user.driver.vehicle.rearSeats })} />
          <InfoRow label={t('License')} value={t('{n} (exp. {d})', { n: user.driver.licenseNumber, d: user.driver.licenseExpiry })} />
          <InfoRow label={t('Service areas')} value={user.driver.serviceAreas.map((a) => a.name).join(listSep())} />
        </Card>
      ) : null}
      {user.role !== 'admin' ? (
        <Card>
          <SectionTitle>{t('Documents')}</SectionTitle>
          {requiredDocs.map((d) => (
            <Row key={d} style={{ justifyContent: 'space-between', paddingVertical: 6 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14, color: colors.text }}>{t(DOC_LABELS[d])}</Text>
                <Muted>{uploaded.has(d) ? t('Uploaded') : t('Required')}</Muted>
              </View>
              <Button small variant={uploaded.has(d) ? 'ghost' : 'secondary'} title={uploaded.has(d) ? t('Replace') : t('Upload')}
                onPress={async () => {
                  try {
                    if (await pickAndUpload(`/me/documents/${d}`, d)) { await refreshUser(); notifyUser(t('Uploaded'), t('{doc} saved.', { doc: t(DOC_LABELS[d]) })); }
                  } catch (e) { notifyUser(t('Upload failed'), errorMessage(e)); }
                }} />
            </Row>
          ))}
        </Card>
      ) : null}
      <LegalCard user={user} />
      <Button variant="danger" title={t('Sign out')} onPress={signOut} />
    </Screen>
  );
}
