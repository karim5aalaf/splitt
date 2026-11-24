import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { api, ApiError, errorMessage } from '../lib/api';
import { CodeField, DevCodeNote, ResendButton, useCodeSender } from '../components/PhoneCode';
import { genderLabel, num } from '../lib/format';
import { getLang, t } from '../lib/i18n';
import { useSession } from '../lib/session';
import type { Gender, Profile, Role } from '../lib/types';
import { Badge, Banner, Button, Card, Chips, colors, Field, Gap, H1, InfoRow, Muted, Row, Screen, SectionTitle } from '../components/ui';
import { Checkbox, LegalLinks } from '../components/legal';

/** Client-side preview of what the server validates: DOB + gender are encoded in the Egyptian national ID. */
function decodeNationalId(id: string): { dob: string; gender: Gender } | null {
  if (!/^[23]\d{13}$/.test(id)) return null;
  const year = (id[0] === '2' ? 1900 : 2000) + Number(id.slice(1, 3));
  const dob = `${year}-${id.slice(3, 5)}-${id.slice(5, 7)}`;
  return { dob, gender: Number(id[12]) % 2 === 1 ? 'male' : 'female' };
}

const STEPS = ['Account type', 'Personal details', 'Identity', 'Trip details', 'Terms'];

export default function Register() {
  const params = useLocalSearchParams<{ role?: Role }>();
  const { meta, signIn } = useSession();
  const [step, setStep] = useState(params.role ? 1 : 0);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({
    role: (params.role === 'driver' ? 'driver' : 'passenger') as 'passenger' | 'driver',
    fullName: '', phone: '', email: '', password: '',
    nationalId: '', gender: null as Gender | null, dateOfBirth: '',
    homeAreaId: null as number | null,
    licenseNumber: '', licenseExpiry: '', vehicleMake: '', vehicleModel: '', vehicleYear: '', vehicleColor: '', plateNumber: '',
    frontPassengerSeats: 1, rearSeats: 3, serviceAreaIds: [] as number[],
    acceptTerms: false,
    acceptDriverAgreement: false,
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));
  const decoded = useMemo(() => decodeNationalId(f.nationalId), [f.nationalId]);
  const areas = meta?.areas ?? [];

  // Phone ownership: an SMS code proves the number before the account is created.
  const [needsSms, setNeedsSms] = useState(true);
  useEffect(() => {
    api.get<{ phoneVerificationRequired: boolean }>('/auth/settings').then((s) => setNeedsSms(s.phoneVerificationRequired)).catch(() => {});
  }, []);
  const sms = useCodeSender();
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState<{ phone: string; token: string } | null>(null);
  const phoneOk = /^01[0125]\d{8}$/.test(f.phone);
  const phoneConfirmed = !needsSms || verified?.phone === f.phone;
  const confirmCode = async () => {
    setVerifying(true);
    sms.setError(null);
    try {
      const r = await api.post<{ verificationToken: string }>('/auth/phone-code/verify', { phone: f.phone, code });
      setVerified({ phone: f.phone, token: r.verificationToken });
      setCode('');
    } catch (e) {
      sms.setError(errorMessage(e));
    } finally {
      setVerifying(false);
    }
  };

  const stepValid = [
    true,
    f.fullName.trim().split(/\s+/).length >= 2 && phoneOk && phoneConfirmed && f.password.length >= 8,
    /^\d{14}$/.test(f.nationalId) && !!f.gender && /^\d{4}-\d{2}-\d{2}$/.test(f.dateOfBirth),
    f.role === 'passenger'
      ? !!f.homeAreaId
      : !!(f.licenseNumber && /^\d{4}-\d{2}-\d{2}$/.test(f.licenseExpiry) && f.vehicleMake && f.vehicleModel && /^\d{4}$/.test(f.vehicleYear) && f.vehicleColor && f.plateNumber && f.serviceAreaIds.length),
    f.acceptTerms && (f.role === 'passenger' || f.acceptDriverAgreement),
  ];

  const submit = async () => {
    setError(null);
    const common = {
      role: f.role, fullName: f.fullName.trim(), phone: f.phone.trim(), email: f.email.trim() || undefined, password: f.password,
      gender: f.gender, dateOfBirth: f.dateOfBirth, nationalId: f.nationalId, acceptTerms: f.acceptTerms, language: getLang(),
    };
    const body = f.role === 'passenger'
      ? { ...common, homeAreaId: f.homeAreaId }
      : { ...common, licenseNumber: f.licenseNumber, licenseExpiry: f.licenseExpiry, vehicleMake: f.vehicleMake, vehicleModel: f.vehicleModel,
          vehicleYear: Number(f.vehicleYear), vehicleColor: f.vehicleColor, plateNumber: f.plateNumber,
          frontPassengerSeats: f.frontPassengerSeats, rearSeats: f.rearSeats, serviceAreaIds: f.serviceAreaIds,
          acceptDriverAgreement: f.acceptDriverAgreement };
    try {
      const r = await api.post<{ token: string; user: Profile }>('/auth/register', { ...body, phoneVerificationToken: verified?.token });
      await signIn(r.token, r.user);
      router.replace(`/${r.user.role}/profile` as never);
    } catch (e) {
      setError(errorMessage(e));
      // The phone confirmation is valid for 30 minutes; after that, confirm again.
      if (e instanceof ApiError && e.code === 'PHONE_NOT_VERIFIED') { setVerified(null); sms.reset(); setStep(1); }
    }
  };

  return (
    <Screen>
      <Muted>{t('Step {n} of {total}', { n: num(step + 1), total: num(STEPS.length) })}</Muted>
      <H1>{t(STEPS[step])}</H1>
      <View style={{ flexDirection: 'row', gap: 4, marginBottom: 18 }}>
        {STEPS.map((_, i) => <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i <= step ? colors.primary : colors.border }} />)}
      </View>
      {error ? <Banner tone="bad" title={t('Could not create account')}>{error}</Banner> : null}

      {step === 0 && (
        <Chips label={t('I want to register as')} value={f.role} onChange={(v) => set('role', v)}
          options={[{ value: 'passenger', label: t('Passenger'), sub: t('Share rides, pay half') }, { value: 'driver', label: t('Driver'), sub: t('Drive 2 passengers per trip') }]} />
      )}

      {step === 1 && (
        <>
          <Field label={t('Full name (as on your national ID)')} value={f.fullName} onChangeText={(v) => set('fullName', v)} autoComplete="name" />
          <Field label={t('Mobile number')} placeholder="01012345678" keyboardType="phone-pad" value={f.phone}
            onChangeText={(v) => { set('phone', v.trim()); if (sms.sent) { sms.reset(); setCode(''); } }} />
          {needsSms ? (
            phoneConfirmed ? (
              <View style={{ marginTop: -6, marginBottom: 12 }}><Badge tone="good" label={t('✓ Phone number confirmed')} /></View>
            ) : (
              <Card>
                <Muted style={{ marginBottom: 8 }}>{t('We send a code by SMS to confirm this number is yours.')}</Muted>
                {sms.error ? <Banner tone="bad" title={t('Phone not confirmed')}>{sms.error}</Banner> : null}
                {!sms.sent ? (
                  <Button small title={sms.sending ? t('Sending…') : t('Send code')} disabled={!phoneOk || sms.sending}
                    onPress={() => void sms.send(f.phone, 'register')} />
                ) : (
                  <>
                    <DevCodeNote code={sms.devCode} />
                    <CodeField value={code} onChange={setCode} onSubmit={confirmCode} />
                    <Row>
                      <Button small style={{ flex: 1 }} title={verifying ? t('Checking…') : t('Confirm number')} disabled={code.length < 6 || verifying} onPress={confirmCode} />
                      <ResendButton cooldown={sms.cooldown} sending={sms.sending} onPress={() => void sms.send(f.phone, 'register')} />
                    </Row>
                  </>
                )}
              </Card>
            )
          ) : null}
          <Field label={t('Email (optional)')} keyboardType="email-address" autoCapitalize="none" value={f.email} onChangeText={(v) => set('email', v)} />
          <Field label={t('Password')} hint={t('At least 8 characters')} secureTextEntry value={f.password} onChangeText={(v) => set('password', v)} />
        </>
      )}

      {step === 2 && (
        <>
          <Field label={t('National ID number')} placeholder={t('14 digits')} keyboardType="number-pad" maxLength={14} value={f.nationalId}
            onChangeText={(v) => {
              const id = v.replace(/\D/g, '');
              set('nationalId', id);
              const d = decodeNationalId(id);
              if (d) setF((p) => ({ ...p, nationalId: id, gender: d.gender, dateOfBirth: d.dob }));
            }}
            hint={decoded ? t('Date of birth and gender were filled in from your ID.') : t('We check that your details match your ID.')} />
          <Chips label={t('Gender')} value={f.gender} onChange={(v) => set('gender', v)}
            options={[{ value: 'male', label: genderLabel('male') }, { value: 'female', label: genderLabel('female') }]} />
          <Field label={t('Date of birth')} placeholder="YYYY-MM-DD" value={f.dateOfBirth} onChangeText={(v) => set('dateOfBirth', v)} />
          <Muted>{t("After you sign up, you'll upload photos of the front and back of your ID from your profile. An admin reviews every account.")}</Muted>
        </>
      )}

      {step === 3 && f.role === 'passenger' && (
        <>
          <Chips label={t('Where do you usually travel from?')} value={f.homeAreaId} onChange={(v) => set('homeAreaId', v)}
            options={areas.map((a) => ({ value: a.id, label: a.name }))} />
          <Muted>{t("You'll meet your ride partner at a fixed checkpoint in your area. You can change the area for each booking.")}</Muted>
        </>
      )}

      {step === 3 && f.role === 'driver' && (
        <>
          <SectionTitle>{t('Driving license')}</SectionTitle>
          <Field label={t('License number')} value={f.licenseNumber} onChangeText={(v) => set('licenseNumber', v)} />
          <Field label={t('License expiry')} placeholder="YYYY-MM-DD" value={f.licenseExpiry} onChangeText={(v) => set('licenseExpiry', v)} />
          <SectionTitle>{t('Vehicle')}</SectionTitle>
          <Row style={{ alignItems: 'flex-start' }}>
            <View style={{ flex: 1 }}><Field label={t('Make')} placeholder="Toyota" value={f.vehicleMake} onChangeText={(v) => set('vehicleMake', v)} /></View>
            <View style={{ flex: 1 }}><Field label={t('Model')} placeholder="Corolla" value={f.vehicleModel} onChangeText={(v) => set('vehicleModel', v)} /></View>
          </Row>
          <Row style={{ alignItems: 'flex-start' }}>
            <View style={{ flex: 1 }}><Field label={t('Year')} keyboardType="number-pad" maxLength={4} value={f.vehicleYear} onChangeText={(v) => set('vehicleYear', v)} /></View>
            <View style={{ flex: 1 }}><Field label={t('Color')} value={f.vehicleColor} onChangeText={(v) => set('vehicleColor', v)} /></View>
          </Row>
          <Field label={t('Plate number')} value={f.plateNumber} onChangeText={(v) => set('plateNumber', v)} />
          <Chips label={t('Front passenger seats')} value={f.frontPassengerSeats} onChange={(v) => set('frontPassengerSeats', v)}
            options={[0, 1, 2].map((n) => ({ value: n, label: num(n) }))} />
          <Chips label={t('Rear passenger seats')} value={f.rearSeats} onChange={(v) => set('rearSeats', v)}
            options={[1, 2, 3, 4].map((n) => ({ value: n, label: num(n) }))} />
          <Chips multi label={t('Service areas (where you can pick up)')} value={f.serviceAreaIds}
            onChange={(v) => set('serviceAreaIds', f.serviceAreaIds.includes(v) ? f.serviceAreaIds.filter((x) => x !== v) : [...f.serviceAreaIds, v])}
            options={areas.map((a) => ({ value: a.id, label: a.name }))} />
        </>
      )}

      {step === 4 && (
        <>
          <Card>
            <SectionTitle>{t('Summary')}</SectionTitle>
            <InfoRow label={t('Account')} value={f.role === 'driver' ? t('Driver') : t('Passenger')} />
            <InfoRow label={t('Name')} value={f.fullName} />
            <InfoRow label={t('Mobile')} value={f.phone} />
            <InfoRow label={t('Gender')} value={f.gender ? genderLabel(f.gender) : ''} />
            {f.role === 'passenger'
              ? <InfoRow label={t('Home area')} value={areas.find((a) => a.id === f.homeAreaId)?.name ?? ''} />
              : <InfoRow label={t('Vehicle')} value={`${f.vehicleColor} ${f.vehicleMake} ${f.vehicleModel}`} />}
          </Card>
          <Card>
            <SectionTitle>{t('Key points')}</SectionTitle>
            {[
              'Rides are booked the day before and start from fixed checkpoints.',
              'Fares are split 50/50 between the two passengers with no passenger service fee. Drivers pay Splitt a fixed EGP 5 per completed ride.',
              'If your partner does not come, you choose: travel alone and pay the full fare, or cancel at no cost.',
              'A first no-show is a warning. From the second no-show, half of the fare is charged.',
              'Your ID is verified, and phone numbers are shared only inside a confirmed ride.',
            ].map((p) => <Text key={p} style={{ fontSize: 14, color: colors.text, lineHeight: 20, marginBottom: 6 }}>• {t(p)}</Text>)}
            <LegalLinks role={f.role} />
          </Card>
          <Checkbox checked={f.acceptTerms} onChange={(v) => set('acceptTerms', v)}>
            <Text style={{ fontSize: 15, color: colors.text }}>{t('I have read and accept the Terms of Use and the Privacy Policy')}</Text>
          </Checkbox>
          {f.role === 'driver' ? (
            <Checkbox checked={f.acceptDriverAgreement} onChange={(v) => set('acceptDriverAgreement', v)}>
              <Text style={{ fontSize: 15, color: colors.text }}>{t('I have read and accept the Driver Partner Agreement')}</Text>
            </Checkbox>
          ) : null}
        </>
      )}

      <Gap />
      <Row>
        {step > 0 ? <Button style={{ flex: 1 }} variant="secondary" title={t('Back')} onPress={() => setStep(step - 1)} /> : null}
        {step < STEPS.length - 1
          ? <Button style={{ flex: 2 }} title={t('Continue')} disabled={!stepValid[step]} onPress={() => setStep(step + 1)} />
          : <Button style={{ flex: 2 }} title={t('Create account')} disabled={!stepValid.every(Boolean)} onPress={submit} />}
      </Row>
    </Screen>
  );
}
