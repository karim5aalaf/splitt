import { router } from 'expo-router';
import React, { useState } from 'react';
import { View } from 'react-native';
import { LogoMark } from '../components/Logo';
import { api, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';
import type { Profile } from '../lib/types';
import { CodeField, DevCodeNote } from '../components/PhoneCode';
import { Banner, Button, Field, Gap, H1, Muted, Screen } from '../components/ui';

type LoginReply = { token: string; user: Profile } | { twoFactorRequired: true; phoneHint: string; devCode?: string };

export default function Login() {
  const { signIn } = useSession();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Admin accounts confirm each sign-in with an SMS code.
  const [twoFactor, setTwoFactor] = useState<{ phoneHint: string; devCode: string | null } | null>(null);
  const [code, setCode] = useState('');

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const r = await api.post<LoginReply>('/auth/login', { phone: phone.trim(), password, ...(twoFactor ? { code } : {}) });
      if ('twoFactorRequired' in r) {
        setTwoFactor({ phoneHint: r.phoneHint, devCode: r.devCode ?? null });
        setCode('');
        return;
      }
      await signIn(r.token, r.user);
      router.replace('/');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <View style={{ paddingTop: 8, marginBottom: 14 }}><LogoMark size={52} /></View>
      <H1>{t('Welcome back')}</H1>
      <Muted>{t('Sign in with your mobile number.')}</Muted>
      <Gap h={22} />
      {error ? <Banner tone="bad" title={t('Sign-in failed')}>{error}</Banner> : null}
      {twoFactor ? (
        <>
          <Banner tone="info" title={t('One more step')}>{t('We sent a code to {phone}. Enter it to finish signing in.', { phone: twoFactor.phoneHint })}</Banner>
          <DevCodeNote code={twoFactor.devCode} />
          <CodeField value={code} onChange={setCode} onSubmit={submit} />
          <Button title={busy ? t('Checking…') : t('Confirm')} onPress={submit} disabled={code.length < 6 || busy} />
          <Gap h={8} />
          <Button variant="ghost" title={t('Back')} onPress={() => { setTwoFactor(null); setCode(''); setError(null); }} />
        </>
      ) : (
        <>
          <Field label={t('Mobile number')} placeholder="01012345678" keyboardType="phone-pad" autoComplete="tel" value={phone} onChangeText={setPhone} />
          <Field label={t('Password')} secureTextEntry autoComplete="password" value={password} onChangeText={setPassword} onSubmitEditing={submit} />
          <Button icon="arrow" title={busy ? t('Signing in…') : t('Sign in')} onPress={submit} disabled={!phone || !password || busy} />
          <Gap h={8} />
          <Button variant="ghost" title={t('Forgot password?')}
            onPress={() => router.push({ pathname: '/forgot-password', params: phone.trim() ? { phone: phone.trim() } : {} })} />
          <Button variant="ghost" title={t('New here? Create an account')} onPress={() => router.replace('/welcome')} />
        </>
      )}
    </Screen>
  );
}
