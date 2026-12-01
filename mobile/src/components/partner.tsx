import React, { useState } from 'react';
import { View } from 'react-native';
import { api, errorMessage } from '../lib/api';
import { prettyTime, WEEKDAYS } from '../lib/format';
import { listSep, t } from '../lib/i18n';
import { useLoader } from '../lib/session';
import type { Partnership, Ride } from '../lib/types';
import { Badge, Button, Card, Chips, confirm, Muted, notifyUser, Row, SectionTitle } from './ui';

const dayList = (days: number[]) => days.map((d) => t(WEEKDAYS[d])).join(listSep());

async function act(path: string, body?: unknown) {
  try { await api.post(path, body); return true; } catch (e) { notifyUser(t('Something went wrong'), errorMessage(e)); return false; }
}

/**
 * On a shared ride: invite the partner to ride together every week (chosen weekdays), see an
 * invitation they sent, or stop riding together.
 */
export function WeeklyPartnerCard({ ride }: { ride: Ride }) {
  const partnerSeat = ride.seating.find((s) => !s.isMe);
  const { data, reload } = useLoader(() => api.get<Partnership[]>('/passenger/partnerships'), [ride.id]);
  const [days, setDays] = useState<number[]>([]);
  // Only someone you actually rode with (neither of you was a no-show).
  // Only after a completed trip together, with nobody missing it (an existing partnership is still shown).
  const p0 = data?.find((x) => x.partner.id === partnerSeat?.passengerId);
  if (!partnerSeat || !data || ride.seating.some((s) => s.boardStatus === 'no_show')) return null;
  if (ride.status !== 'completed' && !p0) return null;
  const p = data.find((x) => x.partner.id === partnerSeat.passengerId);
  const name = partnerSeat.name.split(' ')[0];

  return (
    <Card>
      <SectionTitle>{t('Ride together every week')}</SectionTitle>
      {!p ? (
        <>
          <Muted>{t('Liked sharing with {name}? Invite them to ride together on the same days every week. Your trips are then booked automatically.', { name })}</Muted>
          <Chips value={days} multi onChange={(d: number) => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])}
            options={WEEKDAYS.map((w, i) => ({ value: i, label: t(w) }))} />
          <Button small disabled={days.length === 0} title={t('Invite {name}', { name })} onPress={async () => {
            if (await act(`/passenger/rides/${ride.id}/weekly-partner`, { weekdays: days })) { setDays([]); reload(); }
          }} />
        </>
      ) : p.status === 'active' ? (
        <>
          <Row style={{ justifyContent: 'space-between' }}>
            <Muted style={{ flex: 1 }}>{t('You ride with {name} every {days}.', { name, days: dayList(p.weekdays) })}</Muted>
            <Badge label={t('Weekly partner')} tone="good" />
          </Row>
          <Button small variant="ghost" title={t('Stop riding together')} onPress={async () => {
            if (!(await confirm(t('Stop riding with {name}?', { name }),
              t('{name} is told. Your repeating ride stays, but your trips are no longer booked together. Trips already booked stay as they are.', { name }),
              t('Stop'), true))) return;
            if (await act(`/passenger/partnerships/${p.id}/end`)) reload();
          }} />
        </>
      ) : p.direction === 'outgoing' ? (
        <>
          <Muted>{t('Invitation sent to {name} for every {days}. Waiting for their answer.', { name, days: dayList(p.weekdays) })}</Muted>
          <Button small variant="ghost" title={t('Withdraw invitation')} onPress={async () => { if (await act(`/passenger/partnerships/${p.id}/end`)) reload(); }} />
        </>
      ) : (
        <PartnerInvite p={p} onDone={reload} />
      )}
    </Card>
  );
}

/** An invitation received: accept (trips booked automatically every week) or decline. */
export function PartnerInvite({ p, onDone }: { p: Partnership; onDone: () => void }) {
  return (
    <View style={{ gap: 6 }}>
      <Muted>
        {t('{name} invites you to ride together every {days}', { name: p.partner.name, days: dayList(p.weekdays) })}
        {p.destination ? ` · ${p.destination.name}` : ''}{p.arrivalTime ? ` · ${t('Arrive by {time}', { time: prettyTime(p.arrivalTime) })}` : ''}
      </Muted>
      <Row>
        <Button style={{ flex: 1 }} small variant="ghost" title={t('Decline')} onPress={async () => { if (await act(`/passenger/partnerships/${p.id}/decline`)) onDone(); }} />
        <Button style={{ flex: 2 }} small title={t('Accept: ride every week')} onPress={async () => {
          if (!(await act(`/passenger/partnerships/${p.id}/accept`))) return;
          notifyUser(t('You ride with {name} every week', { name: p.partner.name }),
            t('A repeating ride for every {days} is now in My trips. Your trips together are booked automatically 2 days before.', { days: dayList(p.weekdays) }));
          onDone();
        }} />
      </Row>
    </View>
  );
}

/** Requests tab: weekly invitations waiting for an answer. */
export function PartnerInvites() {
  const { data, reload } = useLoader(() => api.get<Partnership[]>('/passenger/partnerships'));
  const incoming = data?.filter((p) => p.status === 'proposed' && p.direction === 'incoming') ?? [];
  if (!incoming.length) return null;
  return (
    <>
      <SectionTitle>{t('Weekly invitations')}</SectionTitle>
      {incoming.map((p) => <Card key={p.id}><PartnerInvite p={p} onDone={reload} /></Card>)}
    </>
  );
}
