import React, { useState } from 'react';
import { Text } from 'react-native';
import { api } from '../lib/api';
import { egp, genderLabel, num, prettyDate, prettyTime, reputationText, REQUEST_STATUS } from '../lib/format';
import { t } from '../lib/i18n';
import type { FeedItem, JoinRequest } from '../lib/types';
import { DropoffNote, myShareOf, shareText } from './dropoff';
import { PairPickupNote } from './pickup';
import { Badge, Button, Card, colors, confirm, InfoRow, Muted, notifyUser, Row } from './ui';

/** A ride request another passenger posted, with the checkpoint + share this pair would get. */
export function FeedCard({ item, myRequestId, onSent }: { item: FeedItem; myRequestId?: number; onSent?: () => void }) {
  const [sent, setSent] = useState(item.myJoinRequest);
  const p = item.pairPreview;

  const ask = async () => {
    // The card shows a quick estimate; before asking, get the exact meeting point, pickup and fare
    // from real road routes, so what the passenger agrees to is what the ride will be.
    const exact = await api.get<{ checkpoint: { name: string }; pickupTime: string; fare: FeedItem['pairPreview']['fare'] }>(
      '/passenger/join-requests/preview', { targetRequestId: item.id, myRequestId });
    const ok = await confirm(
      t('Ask to share this ride?'),
      t('Meeting point: {cp}\nPickup: {date} at {pickup}\nArrive by: {time}\nYour share: {share}\n\n{name} must accept before the ride is confirmed.', {
        cp: exact.checkpoint.name, date: prettyDate(item.travelDate), pickup: prettyTime(exact.pickupTime), time: prettyTime(item.arrivalTime),
        share: shareText(exact.fare), name: item.passenger.displayName,
      }),
      t('Send request'),
    );
    if (!ok) return;
    const jr = await api.post<JoinRequest>('/passenger/join-requests', { targetRequestId: item.id, myRequestId });
    setSent({ id: jr.id, status: jr.status });
    notifyUser(t('Request sent'), t('{name} will get your request. We will let you know when they reply.', { name: item.passenger.displayName }));
    onSent?.();
  };

  const st = sent ? REQUEST_STATUS[sent.status] : null;
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <Row>
          <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text }}>{item.passenger.displayName}</Text>
          <Muted>· {genderLabel(item.passenger.gender)}</Muted>
        </Row>
        {item.passenger.verified ? <Badge label={t('ID verified')} tone="good" /> : null}
      </Row>
      <Muted>{reputationText(item.passenger.reputation)}</Muted>
      <Text style={{ fontSize: 17, fontWeight: '700', color: colors.text, marginTop: 8 }}>{item.destination.name}</Text>
      <Muted>{prettyDate(item.travelDate)} · {t('Arrive by {time}', { time: prettyTime(item.arrivalTime) })} · {t('from {area}', { area: item.area.name })}</Muted>
      <Muted>{t('Pickup around {time}', { time: prettyTime(p.pickupTime) })}</Muted>
      <Row style={{ marginTop: 4, flexWrap: 'wrap' }}>
        {item.womenOnly ? <Badge label={t('Women only')} tone="info" /> : null}
        {p.minutesFromMyTime ? <Badge label={t('{n} min from your time', { n: num(p.minutesFromMyTime) })} tone="warn" /> : null}
      </Row>
      <InfoRow label={t('Meeting point')} value={p.checkpoint.name} />
      <InfoRow label={p.fare.myExtra ? t('Your share') : t('Your share (50%)')} value={egp(myShareOf(p.fare))} strong />
      <DropoffNote info={p.dropoff} fare={p.fare} />
      <PairPickupNote pickup={p.pickup} />
      {(p.fare.extras ?? 0) - (p.fare.myExtra ?? 0) > 0
        ? <InfoRow label={t("Your partner's extra (they pay it)")} value={`+ ${egp((p.fare.extras ?? 0) - (p.fare.myExtra ?? 0))}`} /> : null}
      <InfoRow label={t('Total ride fare')} value={egp(p.fare.total)} />
      {st ? (
        <Badge label={t(st.label)} tone={st.tone} />
      ) : (
        <Button small title={t('Ask to join')} onPress={ask} style={{ marginTop: 8 }} />
      )}
    </Card>
  );
}
