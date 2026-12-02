import React, { useState } from 'react';
import { Image, View } from 'react-native';
import { LicenseNotice, pickPhoto, type PickedPhoto } from '../../components/shared-screens';
import { Badge, Banner, Button, Card, Chips, confirm, Field, InfoRow, Muted, notifyUser, Row, Screen, SectionTitle } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { longDate } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useLoader, useSession } from '../../lib/session';
import type { DriverChange } from '../../lib/types';

type Kind = 'license' | 'vehicle';
type Changes = { license: DriverChange | null; vehicle: DriverChange | null };

/** Photo of the new document: take or choose one, see it, change it. */
function PhotoPicker({ label, photo, onChange }: { label: string; photo: PickedPhoto | null; onChange: (p: PickedPhoto) => void }) {
  return (
    <View style={{ marginBottom: 16 }}>
      {photo ? <Image source={{ uri: photo.preview }} style={{ width: '100%', height: 180, borderRadius: 12, marginBottom: 8 }} resizeMode="cover" accessibilityLabel={label} /> : null}
      <Button variant={photo ? 'ghost' : 'secondary'} title={photo ? t('Change photo') : label}
        onPress={async () => { const p = await pickPhoto('document'); if (p) onChange(p); }} />
    </View>
  );
}

/** Where a request stands: waiting (can be withdrawn) or not approved (with the admin's note). */
function RequestStatus({ change, onWithdraw }: { change: DriverChange | null; onWithdraw: () => Promise<void> }) {
  if (!change || change.status === 'approved') return null;
  if (change.status === 'pending') {
    const d = change.details;
    return (
      <Banner tone="info" title={t('Waiting for review')} action={<Button small variant="ghost" title={t('Withdraw')} onPress={onWithdraw} />}>
        {change.kind === 'license'
          ? t('Licence {n}, valid until {d}. You keep driving with your current details until it is approved.', { n: d.licenseNumber, d: longDate(d.licenseExpiry) })
          : t('{car}, plate {plate}. You keep driving with your current car until it is approved.', { car: `${d.vehicleColor} ${d.vehicleMake} ${d.vehicleModel} ${d.vehicleYear}`, plate: d.plateNumber })}
      </Banner>
    );
  }
  return <Banner tone="bad" title={t('Not approved')}>{`${change.note ?? ''} ${t('You can send it again below.')}`.trim()}</Banner>;
}

/** A driver renews their licence or changes car; an admin checks the new document first. */
export default function DriverVehicleScreen() {
  const { user, refreshUser } = useSession();
  const { data, reload, loading } = useLoader(() => api.get<Changes>('/driver/changes'));
  const [kind, setKind] = useState<Kind>('license');
  const d = user?.driver;
  const [lic, setLic] = useState({ licenseNumber: d?.licenseNumber ?? '', licenseExpiry: '' });
  const [car, setCar] = useState({ vehicleMake: '', vehicleModel: '', vehicleYear: '', vehicleColor: '', plateNumber: '' });
  const [photo, setPhoto] = useState<PickedPhoto | null>(null);
  if (!user || !d) return null;

  const ready = kind === 'license'
    ? lic.licenseNumber.trim().length >= 5 && /^\d{4}-\d{2}-\d{2}$/.test(lic.licenseExpiry) && !!photo
    : !!(car.vehicleMake && car.vehicleModel && /^\d{4}$/.test(car.vehicleYear) && car.vehicleColor && car.plateNumber && photo);

  const send = async () => {
    const form = new FormData();
    for (const [k, v] of Object.entries(kind === 'license' ? lic : car)) form.append(k, v.trim());
    await photo!.append(form);
    try {
      await api.post(`/driver/changes/${kind}`, form);
    } catch (e) {
      notifyUser(t('Not sent'), errorMessage(e));
      return;
    }
    setPhoto(null);
    await Promise.all([reload(), refreshUser()]);
    notifyUser(t('Sent for review'), t('An admin will check it soon. You will get an alert when it is approved.'));
  };

  const withdraw = (id: number) => async () => {
    if (!(await confirm(t('Withdraw this update?'), t('Your current details stay as they are.'), t('Withdraw')))) return;
    try { await api.post(`/driver/changes/${id}/cancel`); await Promise.all([reload(), refreshUser()]); } catch (e) { notifyUser(t('Something went wrong'), errorMessage(e)); }
  };
  const current = data?.[kind] ?? null;

  return (
    <Screen refreshing={loading} onRefresh={async () => { await Promise.all([reload(), refreshUser()]); }}>
      <LicenseNotice user={user} />
      <Card>
        <SectionTitle>{t('Now on your account')}</SectionTitle>
        <InfoRow label={t('License')} value={d.licenseNumber} />
        <InfoRow label={t('Valid until')} value={longDate(d.licenseExpiry)} />
        <InfoRow label={t('Vehicle')} value={`${d.vehicle.color} ${d.vehicle.make} ${d.vehicle.model} ${d.vehicle.year}`} />
        <InfoRow label={t('Plate')} value={d.vehicle.plateNumber} />
      </Card>

      <Chips value={kind} onChange={(k) => { setKind(k); setPhoto(null); }}
        options={[{ value: 'license' as Kind, label: t('Renewed licence') }, { value: 'vehicle' as Kind, label: t('New car') }]} />
      <RequestStatus change={current} onWithdraw={current ? withdraw(current.id) : async () => {}} />

      <Card>
        {kind === 'license' ? (
          <>
            <SectionTitle>{t('Your renewed licence')}</SectionTitle>
            <Field label={t('License number')} value={lic.licenseNumber} onChangeText={(v) => setLic({ ...lic, licenseNumber: v })} />
            <Field label={t('Valid until')} placeholder="YYYY-MM-DD" hint={t('As written on the new licence.')} value={lic.licenseExpiry}
              onChangeText={(v) => setLic({ ...lic, licenseExpiry: v })} />
            <PhotoPicker label={t('Add a photo of the new licence')} photo={photo} onChange={setPhoto} />
          </>
        ) : (
          <>
            <SectionTitle>{t('Your new car')}</SectionTitle>
            <Row style={{ alignItems: 'flex-start' }}>
              <View style={{ flex: 1 }}><Field label={t('Make')} placeholder="Toyota" value={car.vehicleMake} onChangeText={(v) => setCar({ ...car, vehicleMake: v })} /></View>
              <View style={{ flex: 1 }}><Field label={t('Model')} placeholder="Corolla" value={car.vehicleModel} onChangeText={(v) => setCar({ ...car, vehicleModel: v })} /></View>
            </Row>
            <Row style={{ alignItems: 'flex-start' }}>
              <View style={{ flex: 1 }}><Field label={t('Year')} keyboardType="number-pad" maxLength={4} value={car.vehicleYear} onChangeText={(v) => setCar({ ...car, vehicleYear: v })} /></View>
              <View style={{ flex: 1 }}><Field label={t('Color')} value={car.vehicleColor} onChangeText={(v) => setCar({ ...car, vehicleColor: v })} /></View>
            </Row>
            <Field label={t('Plate number')} value={car.plateNumber} onChangeText={(v) => setCar({ ...car, plateNumber: v })} />
            <PhotoPicker label={t('Add a photo of the vehicle licence')} photo={photo} onChange={setPhoto} />
            <Muted style={{ marginBottom: 12 }}>{t('Seats stay {f} front · {r} rear. To change them, write to Help & support.', { f: d.vehicle.frontPassengerSeats, r: d.vehicle.rearSeats })}</Muted>
          </>
        )}
        {current?.status === 'pending' ? <Badge label={t('Sending again replaces the update waiting for review.')} tone="info" /> : null}
        <Button title={t('Send for review')} disabled={!ready} onPress={send} style={{ marginTop: 8 }} />
      </Card>
    </Screen>
  );
}
