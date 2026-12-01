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
import { IdDocuments } from '../components/shared-screens';

// Same rules as the server (backend/src/lib/nationalId.js), so mistakes show on the right step, not at the end.
const GOVERNORATES = new Set(['01', '02', '03', '04', '11', '12', '13', '14', '15', '16', '17', '18', '19', '21', '22', '23',
  '24', '25', '26', '27', '28', '29', '31', '32', '33', '34', '35', '88']);
const MINIMUM_AGE = 18;

/** DOB + gender are encoded in the Egyptian national ID. null = not 14 digits yet. */
function checkNationalId(id: string): { dob: string; gender: Gender } | { error: string } | null {
  if (!/^\d{14}$/.test(id)) return null;
  if (id[0] !== '2' && id[0] !== '3') return { error: t('An ID number starts with 2 or 3.') };
  const year = (id[0] === '2' ? 1900 : 2000) + Number(id.slice(1, 3));
  const month = Number(id.slice(3, 5));
  const day = Number(id.slice(5, 7));
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return { error: t('This ID number contains an impossible birth date. Check the digits.') };
  }
  if (!GOVERNORATES.has(id.slice(7, 9))) return { error: t('This ID number has an unknown governorate code. Check the digits.') };
  return { dob: d.toISOString().slice(0, 10), gender: Number(id[12]) % 2 === 1 ? 'male' : 'female' };
}

function ageOn(dob: string, today = new Date()) {
  const [y, m, d] = dob.split('-').map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age -= 1;
  return age;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const nameOk = (s: string) => s.trim().length >= 5 && s.trim().split(/\s+/).length >= 2;

const STEPS = ['Account type', 'Personal details', 'Identity', 'Trip details', 'Terms'];

/** Which step to send the user back to when the server refuses a field or a rule. */
const STEP_OF_FIELD: Record<string, number> = {
  fullName: 1, phone: 1, email: 1, password: 1, nationalId: 2, gender: 2, dateOfBirth: 2,
  homeAreaId: 3, licenseNumber: 3, licenseExpiry: 3, vehicleMake: 3, vehicleModel: 3, vehicleYear: 3, vehicleColor: 3,
  plateNumber: 3, frontPassengerSeats: 3, rearSeats: 3, serviceAreaIds: 3, acceptTerms: 4, acceptDriverAgreement: 4,
};
const STEP_OF_CODE: Record<string, number> = {
  PHONE_TAKEN: 1, EMAIL_TAKEN: 1, PHONE_NOT_VERIFIED: 1, INVALID_NATIONAL_ID: 2, NATIONAL_ID_MISMATCH: 2,
  NATIONAL_ID_TAKEN: 2, UNDERAGE: 2, INVALID_AREA: 3, LICENSE_EXPIRED: 3,
};
/** Plain-language messages for fields the server rejected (instead of technical validation text). */
const FIELD_MESSAGE: Record<string, string> = {
  fullName: 'Enter at least your first and last name, as on your ID.',
  email: 'Enter a full email address like name@example.com, or leave it empty.',
  password: 'Password must be at least 8 characters.',
  dateOfBirth: 'Use the date format YYYY-MM-DD.',
  licenseExpiry: 'Use the date format YYYY-MM-DD.',
};

export default function Register() {
  const params = useLocalSearchParams<{ role?: Role }>();
  const { meta, signIn, user } = useSession();
  const [created, setCreated] = useState(false);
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
  const idCheck = useMemo(() => checkNationalId(f.nationalId), [f.nationalId]);
  const decoded = idCheck && 'dob' in idCheck ? idCheck : null;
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

  // Inline problems, shown under the field as soon as something is typed.
  const errs = {
    fullName: f.fullName && !nameOk(f.fullName) ? t('Enter at least your first and last name, as on your ID.') : undefined,
    email: f.email.trim() && !EMAIL_RE.test(f.email.trim()) ? t('Enter a full email address like name@example.com, or leave it empty.') : undefined,
    password: f.password && f.password.length < 8 ? t('Password must be at least 8 characters.') : undefined,
    nationalId: idCheck && 'error' in idCheck ? idCheck.error
      : decoded && ageOn(decoded.dob) < MINIMUM_AGE ? t('You must be at least 18 years old to use Splitt.') : undefined,
    gender: decoded && f.gender && f.gender !== decoded.gender ? t("Doesn't match your ID number.") : undefined,
    dateOfBirth: decoded && f.dateOfBirth && f.dateOfBirth !== decoded.dob
      ? t("Doesn't match your ID number.") : f.dateOfBirth && !/^\d{4}-\d{2}-\d{2}$/.test(f.dateOfBirth) ? t('Use the date format YYYY-MM-DD.') : undefined,
  };

  const stepValid = [
    true,
    nameOk(f.fullName) && phoneOk && phoneConfirmed && f.password.length >= 8 && !errs.email,
    !!decoded && !errs.nationalId && !!f.gender && !errs.gender && /^\d{4}-\d{2}-\d{2}$/.test(f.dateOfBirth) && !errs.dateOfBirth,
    f.role === 'passenger'
      ? !!f.homeAreaId
      : !!(f.licenseNumber && /^\d{4}-\d{2}-\d{2}$/.test(f.licenseExpiry) && f.vehicleMake && f.vehicleModel && /^\d{4}$/.test(f.vehicleYear) && f.vehicleColor && f.plateNumber && f.serviceAreaIds.length),
    f.acceptTerms && (f.role === 'passenger' || f.acceptDriverAgreement),
  ];
  // What still blocks "Continue" on this step, so the button is never greyed out without a reason.
  const blocker = [
    null,
    !phoneConfirmed && phoneOk ? t('Confirm your mobile number with the SMS code to continue.')
      : errs.email ? t('Fix the email address, or leave it empty, to continue.')
      : t('Fill in your full name, mobile number and a password of at least 8 characters to continue.'),
    t('Enter a valid ID number, with gender and date of birth matching it, to continue.'),
    f.role === 'passenger' ? t('Choose your home area to continue.') : t('Fill in your license, vehicle and at least one service area to continue.'),
    t('Accept the terms to create your account.'),
  ][step];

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
      setCreated(true); // next: the "Upload your ID" step
    } catch (e) {
      // Show the reason, in plain words, on the step where it can be fixed.
      const field = e instanceof ApiError ? e.field : null;
      setError(e instanceof ApiError && e.code === 'VALIDATION_ERROR' && field && FIELD_MESSAGE[field] ? t(FIELD_MESSAGE[field]) : errorMessage(e));
      if (e instanceof ApiError) {
        const target = STEP_OF_CODE[e.code] ?? (field ? STEP_OF_FIELD[field] : undefined);
        if (target !== undefined) setStep(target);
        // The phone confirmation is valid for 30 minutes; after that, confirm again.
        if (e.code === 'PHONE_NOT_VERIFIED') { setVerified(null); sms.reset(); }
      }
    }
  };

  // Account created: last step is the ID upload, so nobody has to hunt for it on the profile.
  if (created && user) {
    const done = user.missingDocuments.length === 0;
    return (
      <Screen>
        <Muted>{t('Account created')}</Muted>
        <H1>{t('Upload your ID')}</H1>
        <View style={{ flexDirection: 'row', gap: 4, marginBottom: 18 }}>
          {STEPS.map((_, i) => <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.primary }} />)}
        </View>
        <Muted style={{ marginBottom: 12 }}>{t('Last step: add photos of your documents so an admin can verify you. You can book rides once you are approved.')}</Muted>
        <Card><IdDocuments user={user} /></Card>
        {done ? <Banner tone="good" title={t('All documents uploaded')}>{t('An admin will review them soon. We will notify you.')}</Banner> : null}
        <Button title={done ? t('Done') : t('Continue')} disabled={!done} onPress={() => router.replace(`/${user.role}` as never)} />
        {!done ? <Button variant="ghost" title={t('Do it later')} onPress={() => router.replace(`/${user.role}/profile` as never)} /> : null}
      </Screen>
    );
  }

  return (
    <Screen>
      <Muted>{t('Step {n} of {total}', { n: num(step + 1), total: num(STEPS.length) })}</Muted>
      <H1>{t(STEPS[step])}</H1>
      <View style={{ flexDirection: 'row', gap: 4, marginBottom: 18 }}>
        {STEPS.map((_, i) => <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i <= step ? colors.primary : colors.border }} />)}
      </View>
      {step === 0 && (
        <Chips label={t('I want to register as')} value={f.role} onChange={(v) => set('role', v)}
          options={[{ value: 'passenger', label: t('Passenger'), sub: t('Share rides, pay half') }, { value: 'driver', label: t('Driver'), sub: t('Drive 2 passengers per trip') }]} />
      )}

      {step === 1 && (
        <>
          <Field label={t('Full name (as on your national ID)')} value={f.fullName} onChangeText={(v) => set('fullName', v)} autoComplete="name" error={errs.fullName} />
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
          <Field label={t('Email (optional)')} keyboardType="email-address" autoCapitalize="none" value={f.email} onChangeText={(v) => set('email', v)} error={errs.email} />
          <Field label={t('Password')} hint={t('At least 8 characters')} secureTextEntry value={f.password} onChangeText={(v) => set('password', v)} error={errs.password} />
        </>
      )}

      {step === 2 && (
        <>
          <Field label={t('National ID number')} placeholder={t('14 digits')} keyboardType="number-pad" maxLength={14} value={f.nationalId}
            onChangeText={(v) => {
              const id = v.replace(/\D/g, '');
              set('nationalId', id);
              const d = checkNationalId(id);
              if (d && 'dob' in d) setF((p) => ({ ...p, nationalId: id, gender: d.gender, dateOfBirth: d.dob }));
            }}
            hint={decoded ? t('Date of birth and gender were filled in from your ID.') : t('We check that your details match your ID.')}
            error={errs.nationalId} />
          <Chips label={t('Gender')} value={f.gender} onChange={(v) => set('gender', v)}
            options={[{ value: 'male', label: genderLabel('male') }, { value: 'female', label: genderLabel('female') }]} />
          {errs.gender ? <Muted style={{ color: colors.danger, marginTop: -10, marginBottom: 12, fontSize: 12 }}>{errs.gender}</Muted> : null}
          <Field label={t('Date of birth')} placeholder="YYYY-MM-DD" value={f.dateOfBirth} onChangeText={(v) => set('dateOfBirth', v)} error={errs.dateOfBirth} />
          <Muted>{t("Right after you create your account, you'll add photos of the front and back of your ID. An admin reviews every account.")}</Muted>
        </>
      )}

      {step === 3 && f.role === 'passenger' && (
        <>
          <Chips label={t('Where do you usually travel from?')} value={f.homeAreaId} onChange={(v) => set('homeAreaId', v)}
            options={areas.map((a) => ({ value: a.id, label: a.name }))} />
          <Muted>{t("You'll meet your ride partner at a public meeting point in your area, or be picked up at home. You choose for each booking.")}</Muted>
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
              'Rides are booked 12 hours to 7 days ahead. You meet at a public meeting point, or are picked up at home for a small extra charge.',
              'The shared fare is split 50/50 with no passenger service fee; you only add your own extras (home pickup, a farther drop-off). Drivers pay Splitt a fixed EGP 5 per completed ride.',
              'If your partner does not come, you choose: travel alone and pay the full shared fare, or cancel at no cost.',
              'Be on time: 5 minutes of waiting are free, then EGP 2.50 per minute. A first no-show is a warning; from the second you pay your share, and a third suspends the account.',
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
      {/* Errors sit right above the buttons, where the user is looking when they tap. */}
      {error ? <Banner tone="bad" title={t('Could not create account')}>{error}</Banner> : null}
      {!stepValid[step] && blocker ? <Muted style={{ textAlign: 'center', marginBottom: 10 }}>{blocker}</Muted> : null}
      <Row>
        {step > 0 ? <Button style={{ flex: 1 }} variant="secondary" title={t('Back')} onPress={() => setStep(step - 1)} /> : null}
        {step < STEPS.length - 1
          ? <Button style={{ flex: 2 }} title={t('Continue')} disabled={!stepValid[step]} onPress={() => { setError(null); setStep(step + 1); }} />
          : <Button style={{ flex: 2 }} title={t('Create account')} disabled={!stepValid.every(Boolean)} onPress={submit} />}
      </Row>
    </Screen>
  );
}
