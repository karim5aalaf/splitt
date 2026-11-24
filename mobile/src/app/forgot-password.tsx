import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';
import type { Profile } from '../lib/types';
import { CodeField, DevCodeNote, ResendButton, useCodeSender } from '../components/PhoneCode';
import { Banner, Button, Field, Gap, H1, Muted, Screen } from '../components/ui';

const validPhone = (p: string) => /^01[0125]\d{8}$/.test(p);

/** "Forgot password": SMS code to the account's number, then a new password. */
export default function ForgotPassword() {
  const params = useLocalSearchParams<{ phone?: string }>();
  const { signIn } = useSession();
  const [phone, setPhone] = useState(typeof params.phone === 'string' ? params.phone : '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sms = useCodeSender();

  const save = async () => {
    setError(null);
    if (password !== confirm) return setError(t('The two passwords do not match.'));
    setBusy(true);
    try {
      const r = await api.post<{ token: string; user: Profile }>('/auth/reset-password', { phone: phone.trim(), code, newPassword: password });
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
      <H1>{t('Reset your password')}</H1>
      <Muted>{t('We will send a code by SMS to the mobile number of your account.')}</Muted>
      <Gap />
      {error || sms.error ? <Banner tone="bad" title={t('Could not reset the password')}>{error ?? sms.error}</Banner> : null}
      <Field label={t('Mobile number')} placeholder="01012345678" keyboardType="phone-pad" autoComplete="tel" value={phone}
        editable={!sms.sent} onChangeText={setPhone} />
      {!sms.sent ? (
        <Button title={sms.sending ? t('Sending…') : t('Send code')} disabled={!validPhone(phone.trim()) || sms.sending}
          onPress={() => void sms.send(phone.trim(), 'reset')} />
      ) : (
        <>
          <Muted style={{ marginBottom: 8 }}>{t('If this number has a Splitt account, a code is on its way. It is valid for 10 minutes.')}</Muted>
          <DevCodeNote code={sms.devCode} />
          <CodeField value={code} onChange={setCode} />
          <Field label={t('New password')} hint={t('At least 8 characters')} secureTextEntry autoComplete="new-password" value={password} onChangeText={setPassword} />
          <Field label={t('Repeat the new password')} secureTextEntry autoComplete="new-password" value={confirm} onChangeText={setConfirm} onSubmitEditing={save} />
          <Button title={busy ? t('Saving…') : t('Save new password')} disabled={code.length < 6 || password.length < 8 || !confirm || busy} onPress={save} />
          <ResendButton cooldown={sms.cooldown} sending={sms.sending} onPress={() => void sms.send(phone.trim(), 'reset')} />
          <Button small variant="ghost" title={t('Use another number')} onPress={() => { sms.reset(); setCode(''); }} />
        </>
      )}
      <Gap />
      <Muted>{t('After the reset you are signed out on your other phones.')}</Muted>
    </Screen>
  );
}
