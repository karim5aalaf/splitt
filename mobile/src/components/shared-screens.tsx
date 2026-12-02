import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Alert, Animated, Platform, Pressable, Text, View } from 'react-native';
import { api, errorMessage } from '../lib/api';
import { DOC_LABELS, egp, genderLabel, licenseState, longDate, reputationText, timeAgo } from '../lib/format';
import { type Lang, t, listSep } from '../lib/i18n';
import { Icon } from './Icon';
import { useToggleAnim } from './motion';
import { routeForNotification } from '../lib/notificationRoute';
import { useLoader, useSession } from '../lib/session';
import type { NotificationItem, Profile, Role, SupportContacts } from '../lib/types';
import { Badge, Banner, Button, Card, Chips, colors, Empty, ErrorState, H1, IconBubble, InfoRow, Loading, Muted, notifyUser, Row, Screen, SectionTitle } from './ui';
import { LegalCard } from './legal';

export function NotificationsScreen({ role }: { role: Role }) {
  const { refreshUnread } = useSession();
  const { data, error, loading, reload } = useLoader(() => api.get<{ unread: number; items: NotificationItem[] }>('/notifications'));

  const open = async (n: NotificationItem) => {
    if (!n.read) await api.post(`/notifications/${n.id}/read`).catch(() => {});
    void refreshUnread();
    // Alerts that lead somewhere open it; the others are just marked read here.
    const to = routeForNotification(role, { ...n.data, type: n.type });
    if (to !== `/${role}/alerts` && to !== '/admin') router.push(to);
    else void reload();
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
      {data && data.items.length === 0 ? <Empty icon="bell" title={t('No notifications yet')} body={t('Matching requests, driver updates and ride changes will appear here.')} /> : null}
      {data?.items.map((n) => (
        <Card key={n.id} onPress={() => open(n)} style={!n.read ? { borderColor: '#C7DFF8', backgroundColor: '#F5FAFF' } : undefined}>
          <Row style={{ alignItems: 'flex-start', gap: 12 }}>
            <IconBubble name="bell" size={36} tint={n.read ? colors.faint : colors.primary} bg={n.read ? '#EEF3F8' : colors.primarySoft} />
            <View style={{ flex: 1 }}>
              <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <Text style={{ fontSize: 15, fontWeight: n.read ? '600' : '800', color: colors.text, flex: 1 }}>{n.title}</Text>
                <Muted style={{ fontSize: 12 }}>{timeAgo(n.createdAt)}</Muted>
              </Row>
              <Muted style={{ marginTop: 3 }}>{n.body}</Muted>
            </View>
            {!n.read ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent, marginTop: 6 }} /> : null}
          </Row>
        </Card>
      ))}
    </Screen>
  );
}

/** On a phone: take a photo with the camera or choose one from the gallery (the web only has files). */
function choosePhotoSource(): Promise<'camera' | 'library' | null> {
  if (Platform.OS === 'web') return Promise.resolve('library');
  return new Promise((resolve) =>
    Alert.alert(t('Add a photo'), undefined, [
      { text: t('Take a photo'), onPress: () => resolve('camera') },
      { text: t('Choose from gallery'), onPress: () => resolve('library') },
      { text: t('Back'), style: 'cancel', onPress: () => resolve(null) },
    ], { cancelable: true, onDismiss: () => resolve(null) }),
  );
}

/** A photo chosen (camera or gallery), ready to add to a form. `preview` can be shown in an <Image>. */
export type PickedPhoto = { preview: string; append: (form: FormData) => Promise<void> };

export async function pickPhoto(name: string): Promise<PickedPhoto | null> {
  const source = await choosePhotoSource();
  if (!source) return null;
  if (source === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
    await notifyUser(t('Camera not allowed'), t('Allow Splitt to use the camera in your phone settings, or choose a photo from your gallery.'));
    return null;
  }
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.7 };
  const res = source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (res.canceled || !res.assets?.[0]) return null;
  const asset = res.assets[0];
  return {
    preview: asset.uri,
    append: async (form) => {
      if (Platform.OS === 'web') {
        const blob = asset.file ?? (await (await fetch(asset.uri)).blob());
        form.append('file', blob, asset.fileName ?? `${name}.jpg`);
      } else {
        form.append('file', { uri: asset.uri, name: asset.fileName ?? `${name}.jpg`, type: asset.mimeType ?? 'image/jpeg' } as unknown as Blob);
      }
    },
  };
}

async function pickAndUpload(path: string, name: string): Promise<boolean> {
  const photo = await pickPhoto(name);
  if (!photo) return false;
  const form = new FormData();
  await photo.append(form);
  await api.post(path, form);
  return true;
}
export { pickAndUpload };

// ---------- server settings (cached) ----------
type ServerSettings = { phoneVerificationRequired: boolean; paymentsEnabled: boolean; testMode: boolean; support?: SupportContacts };
let settingsCache: Promise<ServerSettings> | null = null;
/** Settings the server shares before sign-in (e.g. whether this is a test server). */
export function useServerSettings() {
  const [s, setS] = useState<ServerSettings | null>(null);
  useEffect(() => {
    settingsCache ??= api.get<ServerSettings>('/auth/settings').catch((e) => { settingsCache = null; throw e; });
    settingsCache.then(setS).catch(() => {});
  }, []);
  return s;
}

export const REQUIRED_DOCS: Record<Role, string[]> = {
  passenger: ['national_id_front', 'national_id_back'],
  driver: ['national_id_front', 'national_id_back', 'driver_license', 'vehicle_license'],
  admin: [],
};

/**
 * The ID documents a user must upload, each with Upload / Replace. On test servers each missing
 * document also offers "Use a sample", which attaches a file marked "Not a real document".
 */
export function IdDocuments({ user }: { user: Profile }) {
  const { refreshUser } = useSession();
  const settings = useServerSettings();
  const uploaded = new Set(user.documents.map((d) => d.type));
  const docs = REQUIRED_DOCS[user.role];
  return (
    <>
      {docs.map((d, i) => {
        const has = uploaded.has(d);
        return (
          <View key={d} style={[{ paddingVertical: 10 }, i > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Row style={{ flex: 1, gap: 10 }}>
                <IconBubble name={has ? 'check' : 'shield'} size={34} tint={has ? colors.good : colors.primary} bg={has ? colors.goodSoft : colors.primarySoft} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>{t(DOC_LABELS[d])}</Text>
                  <Muted>{has ? t('Uploaded') : t('Required')}</Muted>
                </View>
              </Row>
              <Button small variant={has ? 'ghost' : 'primary'} title={has ? t('Replace') : t('Upload')}
                onPress={async () => {
                  try {
                    if (await pickAndUpload(`/me/documents/${d}`, d)) { await refreshUser(); notifyUser(t('Uploaded'), t('{doc} saved.', { doc: t(DOC_LABELS[d]) })); }
                  } catch (e) { notifyUser(t('Upload failed'), errorMessage(e)); }
                }} />
            </Row>
            {settings?.testMode && (!has || user.verificationStatus === 'rejected') ? (
              <Button small variant="ghost" title={t('Test mode: use a sample instead')} style={{ alignSelf: 'flex-end', marginTop: 2 }}
                onPress={async () => {
                  try { await api.post(`/me/documents/${d}/sample`); await refreshUser(); } catch (e) { notifyUser(t('Upload failed'), errorMessage(e)); }
                }} />
            ) : null}
          </View>
        );
      })}
      {settings?.testMode && (docs.some((d) => !uploaded.has(d)) || user.verificationStatus === 'rejected') ? (
        <Muted style={{ fontSize: 12, marginTop: 4 }}>{t('Test server only: a sample is a file marked "Not a real document", so you can try the admin review without real photos.')}</Muted>
      ) : null}
    </>
  );
}

export function VerificationBanner({ user, onProfile = false }: { user: Profile; onProfile?: boolean }) {
  if (user.verificationStatus === 'approved') return null;
  // "Upload now" leads to the Documents card on the profile (not shown when already there).
  const goUpload = onProfile ? undefined : <Button small title={t('Upload now')} onPress={() => router.push(`/${user.role}/profile` as never)} />;
  if (user.verificationStatus === 'rejected') {
    const fix = onProfile ? t('Replace the photo below and we will check your account again.') : t('Upload a new photo from your profile and we will check your account again.');
    return (
      <Banner tone="bad" title={t('Please update your documents')} action={goUpload}>
        {user.verificationNote ? `${t('Note from our team: {note}', { note: user.verificationNote })}\n${fix}` : fix}
      </Banner>
    );
  }
  const docs = user.missingDocuments.map((d) => t(DOC_LABELS[d])).join(listSep());
  return (
    <Banner tone="warn" title={t('Account under review')} action={user.missingDocuments.length ? goUpload : undefined}>
      {user.missingDocuments.length
        ? (onProfile ? t('Add {docs} below so we can verify you.', { docs }) : t('Upload {docs} from your profile so we can verify you.', { docs }))
        : user.role === 'driver' ? t('We are reviewing your documents. You will see ride requests once approved.') : t('We are reviewing your ID. You can book rides once approved.')}
    </Banner>
  );
}

/**
 * What a new account sees until an admin approves it: where they are in the process and what comes next,
 * instead of an empty screen. A rejected account sees the reason and how to fix it.
 */
export function PendingApproval({ user }: { user: Profile }) {
  if (user.verificationStatus === 'approved') return null;
  if (user.verificationStatus === 'rejected') return <VerificationBanner user={user} />;
  const driver = user.role === 'driver';
  const docsDone = user.missingDocuments.length === 0;
  const steps: { title: string; body: string; state: 'done' | 'now' | 'next'; action?: React.ReactNode }[] = [
    { title: t('Account created'), body: t('Your phone number is confirmed.'), state: 'done' },
    {
      title: driver ? t('Documents uploaded') : t('ID photos uploaded'),
      body: docsDone
        ? t('Thank you. Your documents are with our team.')
        : t('Still needed: {docs}.', { docs: user.missingDocuments.map((d) => t(DOC_LABELS[d])).join(listSep()) }),
      state: docsDone ? 'done' : 'now',
      action: docsDone ? undefined : <Button small title={t('Upload now')} onPress={() => router.push(`/${user.role}/profile` as never)} />,
    },
    {
      title: t('Admin review'),
      body: t('We check that your details match your documents, and notify you as soon as you are approved.'),
      state: docsDone ? 'now' : 'next',
    },
    {
      title: driver ? t('Start driving') : t('Book your first ride'),
      body: driver ? t('Ride requests near you appear here.') : t('Choose where and when to arrive; we find someone going your way.'),
      state: 'next',
    },
  ];
  return (
    <Card>
      <Text style={{ fontSize: 12, fontWeight: '800', color: colors.warn, marginBottom: 4 }}>{t('Account under review').toUpperCase()}</Text>
      <H1>{driver ? t('Almost ready to drive') : t('Almost ready to ride')}</H1>
      <Muted style={{ marginTop: 4, marginBottom: 14 }}>{t('Every Splitt account is checked by a person, so everyone you ride with is who they say they are.')}</Muted>
      {steps.map((s, i) => (
        <View key={s.title} style={{ flexDirection: 'row', gap: 12, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: colors.line, opacity: s.state === 'next' ? 0.6 : 1 }}>
          <IconBubble size={34} name={s.state === 'done' ? 'check' : s.state === 'now' ? 'clock' : 'sparkle'}
            tint={s.state === 'done' ? colors.good : s.state === 'now' ? colors.warn : colors.faint}
            bg={s.state === 'done' ? colors.goodSoft : s.state === 'now' ? colors.warnSoft : colors.line} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 15, fontWeight: '700', color: colors.text }}>{s.title}</Text>
            <Muted style={{ marginTop: 2 }}>{s.body}</Muted>
            {s.action ? <View style={{ marginTop: 8, alignSelf: 'flex-start' }}>{s.action}</View> : null}
          </View>
        </View>
      ))}
    </Card>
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

function LangOption({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const a = useToggleAnim(on, 220);
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={label} style={{ flex: 1 }}>
      <Animated.View style={{
        paddingVertical: 9, borderRadius: 999, alignItems: 'center',
        backgroundColor: a.interpolate({ inputRange: [0, 1], outputRange: ['rgba(255,255,255,0)', 'rgba(255,255,255,1)'] }),
        boxShadow: on ? '0 1px 3px rgba(13,40,80,0.12)' : undefined,
      }}>
        <Text style={{ fontSize: 14, fontWeight: '700', color: on ? colors.primaryDark : colors.muted }}>{label}</Text>
      </Animated.View>
    </Pressable>
  );
}

/** English / العربية switch. The choice lights up at once; the app then fades into the new language. */
export function LanguagePicker() {
  const { lang, setLanguage } = useSession();
  const [pending, setPending] = useState<Lang>(lang);
  useEffect(() => setPending(lang), [lang]);
  const choose = async (l: Lang) => {
    if (l === pending) return;
    setPending(l);
    const restart = await setLanguage(l);
    if (restart) notifyUser(l === 'ar' ? 'أعد تشغيل التطبيق' : 'Restart the app', l === 'ar' ? 'أغلق التطبيق وافتحه مرة أخرى لتطبيق اتجاه الكتابة من اليمين إلى اليسار.' : 'Close and reopen the app to switch the layout direction.');
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 16 }}>
      <Icon name="globe" size={18} color={colors.muted} />
      <View style={{ flexDirection: 'row', backgroundColor: '#E6EEF7', borderRadius: 999, padding: 3, width: 220 }}>
        <LangOption label="English" on={pending === 'en'} onPress={() => choose('en')} />
        <LangOption label="العربية" on={pending === 'ar'} onPress={() => choose('ar')} />
      </View>
    </View>
  );
}

/** Driver's licence: a warning when it ends within 14 days, and an error once it has ended. */
export function LicenseNotice({ user, withAction = false }: { user: Profile; withAction?: boolean }) {
  if (!user.driver) return null;
  const { state, days } = licenseState(user.driver.licenseExpiry);
  if (state === 'valid') return null;
  const waiting = user.driver.pendingChanges?.includes('license');
  return (
    <Banner tone={state === 'expired' ? 'bad' : 'warn'} title={state === 'expired' ? t('Your driving licence has expired') : days === 0 ? t('Your driving licence ends today') : t('Your driving licence ends in {n} days', { n: days })}
      action={withAction && !waiting ? <Button small title={t('Update licence')} onPress={() => router.push('/driver/vehicle')} /> : undefined}>
      {waiting ? t('Your renewed licence is waiting for review.') : state === 'expired'
        ? t('You cannot accept rides until your renewed licence is approved.')
        : t('Renew it and send the new one here, so you can keep accepting rides.')}
    </Banner>
  );
}

export function ProfileScreen() {
  const { user, signOut, refreshUser } = useSession();
  if (!user) return null;
  const statusTone = user.verificationStatus === 'approved' ? 'good' : user.verificationStatus === 'rejected' ? 'bad' : 'warn';
  const docsFirst = user.missingDocuments.length > 0 || user.verificationStatus === 'rejected';

  return (
    <Screen onRefresh={refreshUser}>
      <H1>{user.fullName}</H1>
      <Row style={{ marginBottom: 6 }}>
        <Badge label={user.role === 'driver' ? t('Driver') : user.role === 'admin' ? t('Admin') : t('Passenger')} tone="info" />
        <Badge label={user.verificationStatus === 'approved' ? t('Verified') : user.verificationStatus === 'rejected' ? t('Needs attention') : t('Pending review')} tone={statusTone} />
      </Row>
      {user.reputation ? <Muted style={{ marginBottom: 12 }}>{reputationText(user.reputation)} · {user.reputation.completedRides === 1 ? t('1 completed ride') : t('{n} completed rides', { n: user.reputation.completedRides })}</Muted> : null}
      <VerificationBanner user={user} onProfile />
      {user.role !== 'admin' && docsFirst ? (
        // Missing or rejected documents come first on the profile, so they're impossible to miss.
        <Card>
          <SectionTitle>{t('Documents')}</SectionTitle>
          <IdDocuments user={user} />
        </Card>
      ) : null}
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
        <Button small variant="secondary" title={t('Change phone number or password')} style={{ marginTop: 10 }} onPress={() => router.push({ pathname: '/security' })} />
      </Card>
      {user.driver ? (
        <Card>
          <SectionTitle>{t('Vehicle & license')}</SectionTitle>
          <InfoRow label={t('Vehicle')} value={`${user.driver.vehicle.color} ${user.driver.vehicle.make} ${user.driver.vehicle.model} ${user.driver.vehicle.year}`} />
          <InfoRow label={t('Plate')} value={user.driver.vehicle.plateNumber} />
          <InfoRow label={t('Passenger seats')} value={t('{f} front · {r} rear', { f: user.driver.vehicle.frontPassengerSeats, r: user.driver.vehicle.rearSeats })} />
          <InfoRow label={t('License')} value={user.driver.licenseNumber} />
          <InfoRow label={t('Valid until')} value={longDate(user.driver.licenseExpiry)} />
          <InfoRow label={t('Service areas')} value={user.driver.serviceAreas.map((a) => a.name).join(listSep())} />
          <LicenseNotice user={user} />
          {user.driver.pendingChanges?.length ? <Badge label={t('Update waiting for review')} tone="warn" /> : null}
          <Button small variant="secondary" title={t('Renew licence or change car')} style={{ marginTop: 10 }} onPress={() => router.push('/driver/vehicle')} />
        </Card>
      ) : null}
      {user.role !== 'admin' && !docsFirst ? (
        <Card>
          <SectionTitle>{t('Documents')}</SectionTitle>
          <IdDocuments user={user} />
        </Card>
      ) : null}
      <LegalCard user={user} />
      <Card onPress={() => router.push({ pathname: '/help' })}>
        <Row style={{ gap: 12 }}>
          <IconBubble name="info" size={36} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 15, fontWeight: '800', color: colors.text }}>{t('Help & support')}</Text>
            <Muted>{t('Report a problem, a lost item, or ask us anything.')}</Muted>
          </View>
        </Row>
      </Card>
      <Button variant="danger" title={t('Sign out')} onPress={signOut} />
      {user.role !== 'admin' ? (
        <Button variant="ghost" title={t('Delete account')} style={{ marginTop: 8 }} onPress={() => router.push({ pathname: '/delete-account' })} />
      ) : null}
    </Screen>
  );
}
