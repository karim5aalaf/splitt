import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Badge, Banner, Button, Card, Chips, colors, confirm, Empty, ErrorState, Field, InfoRow, Loading, Muted, notifyUser, Row, Screen } from '../../components/ui';
import { api, errorMessage, openAdminFile, openDocument } from '../../lib/api';
import { cairoDateTime, DOC_LABELS, egp, genderLabel, longDate, reputationText } from '../../lib/format';
import { t, listSep } from '../../lib/i18n';
import { useLoader } from '../../lib/session';
import type { DriverChange, Profile } from '../../lib/types';

type Filter = 'pending' | 'updates' | 'approved' | 'rejected' | 'strikes';

interface Strike {
  id: number; userId: number; name: string; role: 'driver' | 'passenger'; userActive: boolean; rideId: number | null;
  reason: 'driver_no_show' | 'late_withdraw' | 'passenger_no_show'; consequence: 'warning' | 'fine' | 'suspended';
  fine: number; createdAt: string; waivedAt: string | null; waiveNote: string | null;
}
const REASONS: Record<Strike['reason'], string> = {
  driver_no_show: 'Driver did not come', late_withdraw: 'Driver withdrew within 2 hours', passenger_no_show: 'Passenger did not come',
};
const CONSEQUENCES: Record<Strike['consequence'], string> = { warning: 'Warning', fine: 'Fine', suspended: 'Suspended' };

/** Strikes in the last 90 days: waive one (genuine emergency) or reactivate a suspended account. */
function Strikes() {
  const { data, error, loading, reload } = useLoader(() => api.get<Strike[]>('/admin/strikes'));
  const [note, setNote] = useState('');
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data && loading) return <Loading />;
  if (!data?.length) return <Empty icon="shield" title={t('No strikes in the last 90 days')} />;
  return (
    <>
      <Muted>{t('1st strike: warning · 2nd: charged (a driver pays a fine, a passenger pays their half of the fare) · 3rd: account suspended until you review it. Waive a strike for a genuine emergency; the charge is refunded.')}</Muted>
      <Field label={t('Note for a waiver (optional)')} value={note} onChangeText={setNote} />
      {data.map((s) => (
        <Card key={s.id}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text, flex: 1 }}>{s.name}</Text>
            <Badge label={s.waivedAt ? t('Waived') : s.consequence === 'fine' && s.reason === 'passenger_no_show' ? t('Charged') : t(CONSEQUENCES[s.consequence])} tone={s.waivedAt ? 'neutral' : s.consequence === 'warning' ? 'warn' : 'bad'} />
          </Row>
          <Muted>{t(REASONS[s.reason])}{s.rideId ? ` · ${t('Ride #{id}', { id: s.rideId })}` : ''} · {cairoDateTime(s.createdAt)}</Muted>
          {s.fine ? <InfoRow label={s.reason === 'passenger_no_show' ? t('No-show fee') : t('Fine')} value={egp(s.fine)} /> : null}
          {s.waiveNote ? <Muted>{t('Note: {n}', { n: s.waiveNote })}</Muted> : null}
          <Row style={{ marginTop: 6 }}>
            {!s.waivedAt ? <Button small variant="secondary" title={t('Waive')} onPress={async () => {
              const ok = await confirm(t('Waive this strike?'), s.fine
                ? t('It will no longer count against {name}, and {amount} is refunded to their wallet.', { name: s.name, amount: egp(s.fine) })
                : t('It will no longer count against {name}.', { name: s.name }), t('Waive'));
              if (!ok) return;
              try { await api.post(`/admin/strikes/${s.id}/waive`, { note: note.trim() || undefined }); setNote(''); reload(); } catch (e) { notifyUser(t('Could not save'), errorMessage(e)); }
            }} /> : null}
            {/* One button per person: on their newest strike. */}
            {!s.userActive && data.find((x) => x.userId === s.userId)?.id === s.id ? <Button small title={t('Reactivate account')} onPress={async () => {
              try { await api.post(`/admin/users/${s.userId}/active`, { active: true }); reload(); } catch (e) { notifyUser(t('Could not save'), errorMessage(e)); }
            }} /> : null}
          </Row>
        </Card>
      ))}
    </>
  );
}

function UserCard({ u, onChanged }: { u: Profile; onChanged: () => void }) {
  const [note, setNote] = useState('');
  const decide = async (status: 'approved' | 'rejected') => {
    if (status === 'rejected' && !note.trim()) return notifyUser(t('Reason required'), t('Tell the user why so they can fix it.'));
    try {
      await api.post(`/admin/users/${u.id}/verification`, { status, note: note.trim() || undefined });
      onChanged();
    } catch (e) { notifyUser(t('Could not save'), errorMessage(e)); }
  };
  const docsMissing = u.missingDocuments.length > 0;
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text, flex: 1 }}>{u.fullName}</Text>
        <Badge label={u.role === 'driver' ? t('Driver') : t('Passenger')} tone="info" />
      </Row>
      <Row style={{ marginTop: 4 }}>
        <Badge label={u.verificationStatus === 'approved' ? t('Verified') : u.verificationStatus === 'rejected' ? t('Rejected') : t('Pending review')}
          tone={u.verificationStatus === 'approved' ? 'good' : u.verificationStatus === 'rejected' ? 'bad' : 'warn'} />
        {u.isActive === false ? <Badge label={t('Suspended')} tone="bad" /> : null}
        <Muted style={{ fontSize: 12 }}>{t('Account #{id}', { id: u.id })}</Muted>
      </Row>
      {u.reputation ? <Muted>{reputationText(u.reputation)}</Muted> : null}
      <InfoRow label={t('Phone')} value={u.phone} />
      <InfoRow label={t('National ID')} value={u.nationalId ?? u.nationalIdMasked} />
      <InfoRow label={t('Gender / DOB')} value={`${genderLabel(u.gender)} · ${u.dateOfBirth}`} />
      {u.homeArea ? <InfoRow label={t('Home area')} value={u.homeArea.name} /> : null}
      {u.driver ? (
        <>
          <InfoRow label={t('License')} value={t('{n} (exp. {d})', { n: u.driver.licenseNumber, d: u.driver.licenseExpiry })} />
          <InfoRow label={t('Vehicle')} value={`${u.driver.vehicle.color} ${u.driver.vehicle.make} ${u.driver.vehicle.model} ${u.driver.vehicle.year} · ${u.driver.vehicle.plateNumber}`} />
          <InfoRow label={t('Seats')} value={t('{f} front · {r} rear', { f: u.driver.vehicle.frontPassengerSeats, r: u.driver.vehicle.rearSeats })} />
          <InfoRow label={t('Service areas')} value={u.driver.serviceAreas.map((a) => a.name).join(listSep())} />
        </>
      ) : null}
      <View style={{ marginTop: 8 }}>
        {u.documents.length === 0 ? <Muted>{t('No documents uploaded yet.')}</Muted> : null}
        {u.documents.map((d) => (
          <Row key={d.type} style={{ justifyContent: 'space-between' }}>
            <Muted>{t(DOC_LABELS[d.type] ?? d.type)}</Muted>
            <Button small variant="ghost" title={t('View')} onPress={async () => {
              try {
                if (!(await openDocument(u.id, d.type))) notifyUser(t('Open on web'), t('Document preview is available in the web admin.'));
              } catch (e) { notifyUser(t('Could not open'), errorMessage(e)); }
            }} />
          </Row>
        ))}
        {u.missingDocuments.length ? <Muted style={{ color: colors.warn }}>{t('Missing: {docs}', { docs: u.missingDocuments.map((d) => t(DOC_LABELS[d])).join(listSep()) })}</Muted> : null}
      </View>
      {u.walletBalance < 0 ? (
        <Row style={{ justifyContent: 'space-between', marginTop: 8 }}>
          <Muted style={{ color: colors.danger, flex: 1 }}>{t('Owes {amount} (e.g. no-show charge)', { amount: egp(-u.walletBalance) })}</Muted>
          <Button small variant="secondary" title={t('Cash received')} onPress={async () => {
            if (!(await confirm(t('Cash received'), t('Confirm that {name} paid {amount} in cash to Splitt.', { name: u.fullName, amount: egp(-u.walletBalance) })))) return;
            try { await api.post(`/admin/users/${u.id}/settle-debt`); onChanged(); } catch (e) { notifyUser(t('Could not save'), errorMessage(e)); }
          }} />
        </Row>
      ) : null}
      {u.verificationNote ? <Muted>{t('Note: {n}', { n: u.verificationNote })}</Muted> : null}
      <Field label={t('Note to user (required to reject)')} value={note} onChangeText={setNote} />
      <Row>
        {u.verificationStatus !== 'rejected' ? <Button style={{ flex: 1 }} small variant="danger" title={t('Reject')} onPress={() => decide('rejected')} /> : null}
        {u.verificationStatus !== 'approved' ? <Button style={{ flex: 1 }} small title={t('Approve')} disabled={docsMissing} onPress={() => decide('approved')} /> : null}
      </Row>
      {u.verificationStatus !== 'approved' && docsMissing ? <Muted>{t('You can approve once every required document is uploaded.')}</Muted> : null}
      <Button small variant="ghost" style={{ marginTop: 6, alignSelf: 'flex-start' }}
        title={u.isActive === false ? t('Reactivate account') : t('Suspend account')}
        onPress={async () => {
          const suspend = u.isActive !== false;
          const ok = await confirm(suspend ? t('Suspend {name}?', { name: u.fullName }) : t('Reactivate {name}?', { name: u.fullName }),
            suspend ? t('They are signed out and cannot sign in, book or drive until you reactivate the account.') : t('They can sign in and use Splitt again.'),
            suspend ? t('Suspend account') : t('Reactivate account'), suspend);
          if (!ok) return;
          try { await api.post(`/admin/users/${u.id}/active`, { active: !suspend }); onChanged(); } catch (e) { notifyUser(t('Could not save'), errorMessage(e)); }
        }} />
    </Card>
  );
}

/** A driver's renewed licence or new car: compare with what is on the account, open the photo, approve or reject. */
function DriverUpdates({ onChanged }: { onChanged: () => void }) {
  const { data, error, loading, reload } = useLoader(() => api.get<DriverChange[]>('/admin/driver-changes'));
  const [notes, setNotes] = useState<Record<number, string>>({});
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data && loading) return <Loading />;
  if (!data?.length) return <Empty icon="check" title={t('All caught up')} body={t('No licence or car updates to check.')} />;
  const decide = async (c: DriverChange, approve: boolean) => {
    try {
      await api.post(`/admin/driver-changes/${c.id}/decide`, { approve, note: notes[c.id]?.trim() || undefined });
      notifyUser(approve ? t('Approved') : t('Rejected'), approve ? t("The driver's details are updated.") : t('The driver was told why.'));
      await reload(); onChanged();
    } catch (e) { notifyUser(t('Something went wrong'), errorMessage(e)); }
  };
  return (
    <>
      {data.map((c) => {
        const d = c.details; const cur = c.current ?? {};
        return (
          <Card key={c.id}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text, flex: 1 }}>{c.driver?.name}</Text>
              <Badge label={c.kind === 'license' ? t('Renewed licence') : t('New car')} tone="info" />
            </Row>
            <Muted style={{ marginBottom: 6 }}>{c.driver?.phone} · {cairoDateTime(c.createdAt)}</Muted>
            {c.kind === 'license' ? (
              <>
                <InfoRow label={t('License number')} value={`${cur.licenseNumber} → ${d.licenseNumber}`} />
                <InfoRow label={t('Valid until')} value={`${cur.licenseExpiry ? longDate(cur.licenseExpiry) : '—'} → ${longDate(d.licenseExpiry)}`} strong />
              </>
            ) : (
              <>
                <InfoRow label={t('Vehicle')} value={`${cur.vehicleColor} ${cur.vehicleMake} ${cur.vehicleModel} ${cur.vehicleYear} → ${d.vehicleColor} ${d.vehicleMake} ${d.vehicleModel} ${d.vehicleYear}`} />
                <InfoRow label={t('Plate')} value={`${cur.plateNumber} → ${d.plateNumber}`} strong />
              </>
            )}
            <Button small variant="secondary" title={c.kind === 'license' ? t('Open the new licence') : t('Open the vehicle licence')} style={{ marginVertical: 8 }}
              onPress={async () => { try { if (!(await openAdminFile(`/admin/driver-changes/${c.id}/document`))) notifyUser(t('Open on the web'), t('Documents can be opened in the web admin.')); } catch (e) { notifyUser(t('Something went wrong'), errorMessage(e)); } }} />
            <Field label={t('Note to driver (required to reject)')} value={notes[c.id] ?? ''} onChangeText={(v) => setNotes({ ...notes, [c.id]: v })} />
            <Row style={{ gap: 8 }}>
              <Button style={{ flex: 1 }} small title={t('Approve')} onPress={() => decide(c, true)} />
              <Button style={{ flex: 1 }} small variant="danger" title={t('Reject')} disabled={!notes[c.id]?.trim()} onPress={() => decide(c, false)} />
            </Row>
          </Card>
        );
      })}
    </>
  );
}

/** Search box: waits until typing pauses, so each letter doesn't start a new search. */
function useDebounced(value: string, ms = 350) {
  const [v, setV] = useState(value);
  useEffect(() => { const h = setTimeout(() => setV(value), ms); return () => clearTimeout(h); }, [value, ms]);
  return v;
}

export default function AdminPeople() {
  const [filter, setFilter] = useState<Filter>('pending');
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim());
  const searching = q.length >= 2;
  const { data, error, loading, reload } = useLoader(
    () => (searching ? api.get<Profile[]>('/admin/users', { q })
      : filter === 'strikes' || filter === 'updates' ? Promise.resolve([] as Profile[]) : api.get<Profile[]>('/admin/users', { status: filter })), [filter, q]);
  const label = { pending: t('Pending'), updates: t('Licence & car'), approved: t('Approved'), rejected: t('Rejected'), strikes: t('Strikes') };
  const updates = useLoader(() => api.get<DriverChange[]>('/admin/driver-changes'));
  const waiting = updates.data?.length ?? 0;
  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Field label={t('Find a person')} placeholder={t('Name, phone, national ID or account number')} value={query} onChangeText={setQuery}
        autoCorrect={false} autoCapitalize="none" returnKeyType="search" />
      {searching ? (
        <>
          <Row style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <Muted>{data ? (data.length === 50 ? t('First 50 results. Type more to narrow it down.') : data.length === 1 ? t('1 person found') : t('{n} people found', { n: data.length })) : ' '}</Muted>
            <Button small variant="ghost" title={t('Clear')} onPress={() => setQuery('')} />
          </Row>
          {error ? <ErrorState message={error} onRetry={reload} /> : null}
          {data && data.length === 0 ? <Empty icon="users" title={t('Nobody found')} body={t('Check the spelling, or search by phone number.')} /> : null}
          {data?.map((u) => <UserCard key={u.id} u={u} onChanged={reload} />)}
        </>
      ) : null}
      {searching ? null : <>
      <Chips value={filter} onChange={setFilter} options={(['pending', 'updates', 'approved', 'rejected', 'strikes'] as const).map((v) => ({ value: v, label: v === 'updates' && waiting ? `${label[v]} (${waiting})` : label[v] }))} />
      {filter === 'pending' && waiting ? (
        <Banner tone="info" title={t('Licence and car updates to check: {n}', { n: waiting })}
          action={<Button small title={t('Review')} onPress={() => setFilter('updates')} />} />
      ) : null}
      {filter === 'strikes' ? <Strikes /> : filter === 'updates' ? <DriverUpdates onChanged={updates.reload} /> : (
        <>
          {error ? <ErrorState message={error} onRetry={reload} /> : null}
          {!data && loading ? <Loading /> : null}
          {data && data.length === 0 ? (filter === 'pending'
            ? <Empty icon="check" title={t('All caught up')} body={t('Nobody is waiting for approval.')} />
            : <Empty icon="users" title={t('No accounts here')} />) : null}
          {data?.map((u) => <UserCard key={u.id} u={u} onChanged={reload} />)}
          {data?.length === 200 ? <Muted>{t('Showing the newest 200. Use the search above to find anyone else.')}</Muted> : null}
        </>
      )}
      </>}
    </Screen>
  );
}
