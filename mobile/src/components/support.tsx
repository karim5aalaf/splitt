import React, { useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { errorMessage } from '../lib/api';
import { timeAgo } from '../lib/format';
import { t } from '../lib/i18n';
import type { SupportCategory, SupportContacts, SupportTicket } from '../lib/types';
import { Badge, Button, Card, colors, Field, Muted, notifyUser, Row } from './ui';

export const SUPPORT_TOPICS: Record<SupportCategory, string> = {
  ride: 'A ride',
  lost_item: 'Lost item',
  payment: 'Payment or wallet',
  safety: 'Safety',
  account: 'My account',
  other: 'Something else',
};

export const TICKET_STATUS: Record<SupportTicket['status'], { label: string; tone: 'warn' | 'good' | 'neutral' }> = {
  open: { label: 'Waiting for an answer', tone: 'warn' },
  answered: { label: 'Answered', tone: 'good' },
  closed: { label: 'Solved', tone: 'neutral' },
};

/** Call / WhatsApp / email buttons for the contacts the company has set. */
export function ContactButtons({ contacts }: { contacts: SupportContacts }) {
  const open = (url: string) => Linking.openURL(url).catch(() => notifyUser(t('Could not open'), url));
  return (
    <View style={{ gap: 8 }}>
      {contacts.whatsapp ? <Button variant="secondary" title={t('WhatsApp')} onPress={() => open(`https://wa.me/${contacts.whatsapp}`)} /> : null}
      {contacts.phone ? <Button variant="secondary" title={t('Call {phone}', { phone: contacts.phone })} onPress={() => open(`tel:${contacts.phone}`)} /> : null}
      {contacts.email ? <Button variant="ghost" title={contacts.email} onPress={() => open(`mailto:${contacts.email}`)} /> : null}
    </View>
  );
}

/** One conversation: the person's messages and the team's answers, with a reply box. */
export function Conversation({ ticket, onSend, onClose, teamView = false }: {
  ticket: SupportTicket; onSend: (text: string) => Promise<void>; onClose?: () => Promise<void>; teamView?: boolean;
}) {
  const [text, setText] = useState('');
  const status = TICKET_STATUS[ticket.status];
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 15, fontWeight: '800', color: colors.text }}>{t(SUPPORT_TOPICS[ticket.category])}</Text>
          <Muted>
            {ticket.rideId ? `${t('Ride #{id}', { id: ticket.rideId })} · ` : ''}{timeAgo(ticket.createdAt)}
            {teamView && ticket.user ? ` · ${ticket.user.name} · ${ticket.user.phone}` : ''}
          </Muted>
        </View>
        <Badge label={t(status.label)} tone={status.tone} />
      </Row>
      <View style={{ gap: 8, marginTop: 12 }}>
        {ticket.messages.map((m) => {
          const mine = teamView ? m.fromTeam : !m.fromTeam;
          return (
            <View key={m.id} style={{
              alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '88%', borderRadius: 14, paddingVertical: 8, paddingHorizontal: 12,
              backgroundColor: mine ? colors.primarySoft : '#EEF3F8',
            }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: mine ? colors.primaryDark : colors.muted, marginBottom: 2 }}>
                {m.fromTeam ? t('Splitt support') : teamView ? (ticket.user?.name ?? '') : t('You')}
              </Text>
              <Text style={{ fontSize: 14, color: colors.text }}>{m.body}</Text>
              <Text style={{ fontSize: 11, color: colors.faint, marginTop: 3 }}>{timeAgo(m.createdAt)}</Text>
            </View>
          );
        })}
      </View>
      <View style={{ marginTop: 12 }}>
        <Field label={teamView ? t('Answer') : ticket.status === 'closed' ? t('Write again') : t('Add a message')} value={text} onChangeText={setText} multiline
          style={{ minHeight: 64, textAlignVertical: 'top' }} />
        <Row style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button small title={t('Send')} disabled={text.trim().length < 5}
            onPress={async () => { try { await onSend(text.trim()); setText(''); } catch (e) { notifyUser(t('Could not send'), errorMessage(e)); } }} />
          {onClose && ticket.status !== 'closed' ? (
            <Button small variant="ghost" title={teamView ? t('Close') : t('Mark as solved')} onPress={async () => { try { await onClose(); } catch (e) { notifyUser(t('Something went wrong'), errorMessage(e)); } }} />
          ) : null}
        </Row>
      </View>
    </Card>
  );
}
