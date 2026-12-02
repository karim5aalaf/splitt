import { router } from 'expo-router';
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { Banner, Button, Card, colors, confirm, ErrorState, Field, Loading, Muted, notifyUser, Screen, SectionTitle } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { egp } from '../lib/format';
import { t } from '../lib/i18n';
import { useLoader, useSession } from '../lib/session';

type Blocker = { code: 'HAS_UPCOMING_RIDE' | 'WALLET_NOT_EMPTY' | 'OUTSTANDING_BALANCE'; rideId?: number; amount?: number };

/**
 * Delete my account (required by Apple and Google, and the person's right under Law 151/2020).
 * Explains what is deleted and what is kept, says what must be done first, and asks for the password.
 */
export default function DeleteAccountScreen() {
  const { user, signOut } = useSession();
  const { data, error, loading, reload } = useLoader(() => api.get<{ blockers: Blocker[] }>('/me/deletion'));
  const [password, setPassword] = useState('');
  if (!user) return null;
  const blockers = data?.blockers ?? [];

  const remove = async () => {
    const ok = await confirm(t('Delete your account?'), t('This cannot be undone. You will be signed out on every phone.'), t('Delete account'), true);
    if (!ok) return;
    try {
      await api.post('/me/delete', { password });
    } catch (e) {
      notifyUser(t('Account not deleted'), errorMessage(e));
      return;
    }
    await signOut();
    router.replace('/welcome');
    notifyUser(t('Your account was deleted'), t('Thank you for riding with Splitt. You can sign up again at any time.'));
  };

  const points = [
    t('Your name, phone number, email, national ID and ID photos are deleted.'),
    t('Bookings still waiting for a partner are cancelled. Weekly partners and repeating bookings stop.'),
    t('Records of past rides and payments are kept without your details, as the law requires (Privacy Policy, section 8).'),
    t('You can sign up again later with the same phone number.'),
  ];

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Card>
        <SectionTitle>{t('What happens')}</SectionTitle>
        {points.map((p) => (
          <View key={p} style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
            <Text style={{ color: colors.primary, fontWeight: '800' }}>•</Text>
            <Text style={{ flex: 1, color: colors.text, fontSize: 14, lineHeight: 20 }}>{p}</Text>
          </View>
        ))}
      </Card>

      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {blockers.map((b) => (
        <Banner key={b.code} tone="warn" title={t('Before you can delete your account')}
          action={b.code === 'HAS_UPCOMING_RIDE'
            ? <Button small title={t('Open ride #{id}', { id: b.rideId! })} onPress={() => router.push(`/${user.role}/ride/${b.rideId}` as never)} />
            : <Button small title={t('Help & support')} onPress={() => router.push({ pathname: '/help' })} />}>
          {b.code === 'HAS_UPCOMING_RIDE' ? t('You have an upcoming ride (#{id}). Cancel it or finish it first.', { id: b.rideId! })
            : b.code === 'WALLET_NOT_EMPTY' ? t('Your wallet still has {amount}. Ask Splitt support to pay it out first.', { amount: egp(b.amount!) })
            : t('You owe {amount}. Please settle it first.', { amount: egp(b.amount!) })}
        </Banner>
      ))}

      {data && blockers.length === 0 ? (
        <Card>
          <SectionTitle>{t('Confirm with your password')}</SectionTitle>
          <Field label={t('Password')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" />
          <Button variant="danger" title={t('Delete my account')} disabled={!password} onPress={remove} />
          <Muted style={{ marginTop: 8 }}>{t('This cannot be undone.')}</Muted>
        </Card>
      ) : null}
    </Screen>
  );
}
