import React, { useEffect, useState } from 'react';
import { CodeField, DevCodeNote, ResendButton } from '../components/PhoneCode';
import { Button, Card, Field, InfoRow, Muted, notifyUser, Screen, SectionTitle } from '../components/ui';
import { api, ApiError, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';
import type { Profile } from '../lib/types';

/** New password: the current one first. Other phones are signed out, this one stays signed in. */
function PasswordCard() {
  const { signIn } = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const tooShort = next.length > 0 && next.length < 8;
  const mismatch = again.length > 0 && again !== next;

  const save = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ token: string; user: Profile }>('/me/password', { currentPassword: current, newPassword: next });
      await signIn(r.token, r.user);
      setCurrent(''); setNext(''); setAgain('');
      notifyUser(t('Password changed'), t('Use your new password next time you sign in. Your other phones were signed out.'));
    } catch (e) {
      notifyUser(t('Password not changed'), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <SectionTitle>{t('Change password')}</SectionTitle>
      <Field label={t('Current password')} value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" />
      <Field label={t('New password')} value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password"
        hint={t('At least 8 characters.')} error={tooShort ? t('At least 8 characters.') : undefined} />
      <Field label={t('New password again')} value={again} onChangeText={setAgain} secureTextEntry autoComplete="new-password"
        error={mismatch ? t('The two passwords are not the same.') : undefined} />
      <Button title={t('Save new password')} disabled={busy || !current || next.length < 8 || again !== next} onPress={save} />
    </Card>
  );
}

/** New phone number: password, then the code sent by SMS to the new number. */
function PhoneCard() {
  const { user, refreshUser } = useSession();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (cooldown <= 0) return;
    const h = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(h);
  }, [cooldown]);
  if (!user) return null;
  const valid = /^01[0125]\d{8}$/.test(phone.trim());

  const sendCode = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ resendInSeconds: number; devCode?: string }>('/me/phone/code', { phone: phone.trim(), password });
      setSent(true); setCooldown(r.resendInSeconds); setDevCode(r.devCode ?? null);
    } catch (e) {
      notifyUser(t('Code not sent'), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmCode = async () => {
    setBusy(true);
    try {
      await api.post<Profile>('/me/phone', { phone: phone.trim(), password, code });
      await refreshUser();
      setPhone(''); setPassword(''); setCode(''); setSent(false); setDevCode(null);
      notifyUser(t('Phone number changed'), t('Sign in with your new number from now on.'));
    } catch (e) {
      // A wrong code can be typed again; anything else starts over.
      if (!(e instanceof ApiError && e.code === 'CODE_INVALID')) setSent(false);
      notifyUser(t('Phone number not changed'), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <SectionTitle>{t('Change phone number')}</SectionTitle>
      <InfoRow label={t('Now')} value={user.phone} />
      <Field label={t('New phone number')} placeholder="01012345678" keyboardType="phone-pad" maxLength={11} value={phone} editable={!sent}
        onChangeText={(v) => setPhone(v.replace(/[^\d]/g, ''))} error={phone.length === 11 && !valid ? t('Enter an Egyptian mobile number like 01012345678.') : undefined} />
      <Field label={t('Your password')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" editable={!sent} />
      {!sent ? (
        <>
          <Button title={t('Send code to the new number')} disabled={busy || !valid || !password} onPress={sendCode} />
          <Muted style={{ marginTop: 8 }}>{t('We send a code by SMS to the new number to make sure it is yours.')}</Muted>
        </>
      ) : (
        <>
          <DevCodeNote code={devCode} />
          <CodeField value={code} onChange={setCode} onSubmit={code.length >= 4 ? confirmCode : undefined} />
          <Button title={t('Confirm new number')} disabled={busy || code.length < 4} onPress={confirmCode} />
          <ResendButton cooldown={cooldown} sending={busy} onPress={sendCode} />
          <Button small variant="ghost" title={t('Use another number')} onPress={() => { setSent(false); setCode(''); setDevCode(null); }} />
        </>
      )}
    </Card>
  );
}

/** Profile → Phone & password. */
export default function SecurityScreen() {
  return (
    <Screen>
      <PasswordCard />
      <PhoneCard />
    </Screen>
  );
}
