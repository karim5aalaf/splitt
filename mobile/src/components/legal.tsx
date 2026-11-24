import { router } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { api } from '../lib/api';
import { cairoDateTime } from '../lib/format';
import { getLang, ltr, t } from '../lib/i18n';
import { useSession } from '../lib/session';
import type { LegalDocId, Profile } from '../lib/types';
import { Banner, Button, Card, colors, H1, InfoRow, Muted, Screen, SectionTitle } from './ui';

export const LEGAL_TITLES: Record<LegalDocId, string> = {
  terms: 'Terms of Use',
  privacy: 'Privacy Policy',
  driver: 'Driver Partner Agreement',
};

export const openLegal = (doc: LegalDocId) => router.push(`/legal/${doc}` as never);

export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} onPress={() => onChange(!checked)}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 8 }}>
      <View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: colors.primary, marginTop: 1,
        backgroundColor: checked ? colors.primary : '#fff', alignItems: 'center', justifyContent: 'center' }}>
        {checked ? <Text style={{ color: '#fff', fontWeight: '900' }}>✓</Text> : null}
      </View>
      <View style={{ flex: 1 }}>{children}</View>
    </Pressable>
  );
}

/** Links to the documents that apply to a role. */
export function LegalLinks({ role }: { role: 'passenger' | 'driver' }) {
  const docs: LegalDocId[] = role === 'driver' ? ['terms', 'privacy', 'driver'] : ['terms', 'privacy'];
  return (
    <View style={{ gap: 2 }}>
      {docs.map((d) => <Button key={d} small variant="ghost" title={t('Read the {doc}', { doc: t(LEGAL_TITLES[d]) })} onPress={() => openLegal(d)} />)}
    </View>
  );
}

/** Profile card: which versions the user accepted, with links. */
export function LegalCard({ user }: { user: Profile }) {
  if (user.role === 'admin') return null;
  return (
    <Card>
      <SectionTitle>{t('Legal')}</SectionTitle>
      {user.acceptedLegal.map((a) => (
        <InfoRow key={`${a.doc}-${a.version}`} label={t(LEGAL_TITLES[a.doc])} value={t('Accepted {date}', { date: cairoDateTime(a.acceptedAt) })} />
      ))}
      <LegalLinks role={user.role} />
    </Card>
  );
}

/**
 * Shown instead of the passenger/driver app when a legal document has a new version.
 * The server also blocks bookings and driving until the user accepts (LEGAL_ACCEPTANCE_REQUIRED).
 */
export function LegalUpdateScreen({ user }: { user: Profile }) {
  const { refreshUser, signOut } = useSession();
  const [agreed, setAgreed] = useState(false);
  const lang = getLang();
  return (
    <Screen>
      <H1>{t('We have updated our terms')}</H1>
      <Banner tone="info" title={t('Please review the updated documents')}>
        {t('To keep using Splitt, read and accept the new versions below.')}
      </Banner>
      {user.pendingLegal.map((p) => (
        <Card key={p.doc} onPress={() => openLegal(p.doc)}>
          <Text style={{ fontSize: 16, fontWeight: '700', color: colors.text }}>{p.title[lang]}</Text>
          <Muted>{t('Version {v}', { v: ltr(p.version) })} · {t('Tap to read')}</Muted>
        </Card>
      ))}
      <Checkbox checked={agreed} onChange={setAgreed}>
        <Text style={{ fontSize: 15, color: colors.text }}>{t('I have read and accept the updated documents')}</Text>
      </Checkbox>
      <Button title={t('Accept and continue')} disabled={!agreed} onPress={async () => {
        await api.post('/me/legal/accept', { documents: user.pendingLegal.map((p) => p.doc) });
        await refreshUser();
      }} />
      <Button variant="ghost" title={t('Sign out')} onPress={signOut} />
    </Screen>
  );
}
