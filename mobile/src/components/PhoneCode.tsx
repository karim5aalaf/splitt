import React, { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { num } from '../lib/format';
import { getLang, t } from '../lib/i18n';
import { Banner, Button, Field } from './ui';

type Purpose = 'register' | 'reset';

/** Sends SMS codes and tracks the "resend in N seconds" countdown. */
export function useCodeSender() {
  const [cooldown, setCooldown] = useState(0);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const h = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(h);
  }, [cooldown]);

  const send = useCallback(async (phone: string, purpose: Purpose) => {
    setError(null);
    setSending(true);
    try {
      const r = await api.post<{ resendInSeconds: number; devCode?: string }>('/auth/phone-code', { phone, purpose, lang: getLang() });
      setCooldown(r.resendInSeconds);
      setDevCode(r.devCode ?? null);
      setSent(true);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setSending(false);
    }
  }, []);

  const reset = useCallback(() => { setSent(false); setDevCode(null); setError(null); setCooldown(0); }, []);
  return { send, sending, sent, cooldown, devCode, error, setError, reset };
}

/** 6-digit code input that phones can fill from the SMS automatically. */
export function CodeField({ value, onChange, onSubmit }: { value: string; onChange: (v: string) => void; onSubmit?: () => void }) {
  return (
    <Field label={t('Code from the SMS')} placeholder="123456" keyboardType="number-pad" maxLength={6}
      textContentType="oneTimeCode" autoComplete="sms-otp" value={value}
      onChangeText={(v) => onChange(v.replace(/\D/g, ''))} onSubmitEditing={onSubmit} />
  );
}

/** "Resend code" with a countdown. */
export function ResendButton({ cooldown, sending, onPress }: { cooldown: number; sending: boolean; onPress: () => void }) {
  return (
    <Button small variant="ghost" disabled={cooldown > 0 || sending} onPress={onPress}
      title={cooldown > 0 ? t('Resend code in {n} s', { n: num(cooldown) }) : t('Resend code')} />
  );
}

/** Development servers send no real SMS: the code is shown here instead. */
export function DevCodeNote({ code }: { code: string | null }) {
  if (!code) return null;
  return <Banner tone="info" title={t('Test mode')}>{t('No real SMS is sent on this test server. Your code is {code}.', { code })}</Banner>;
}
