import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { useServerSettings } from '../components/shared-screens';
import { ContactButtons, Conversation, SUPPORT_TOPICS } from '../components/support';
import { Banner, Button, Card, Chips, Empty, ErrorState, Field, Loading, Muted, notifyUser, Screen, SectionTitle } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { useLoader, useSession } from '../lib/session';
import type { SupportCategory, SupportContacts, SupportTicket } from '../lib/types';

export default function HelpScreen() {
  const params = useLocalSearchParams<{ rideId?: string }>();
  const rideId = params.rideId ? Number(params.rideId) : null;
  const settings = useServerSettings();
  const { user } = useSession();
  const { data, error, loading, reload } = useLoader(() => api.get<{ contacts: SupportContacts; tickets: SupportTicket[] }>('/support'));
  const [topic, setTopic] = useState<SupportCategory | null>(rideId ? 'ride' : null);
  const [message, setMessage] = useState('');
  const contacts = data?.contacts ?? settings?.support ?? null;
  const hasContacts = !!(contacts && (contacts.phone || contacts.whatsapp || contacts.email));

  const send = async () => {
    try {
      await api.post('/support', { category: topic, rideId, message: message.trim() });
      setMessage('');
      setTopic(null);
      await reload();
      notifyUser(t('Message sent'), t('The Splitt team will answer here. You will get an alert when they do.'));
    } catch (e) {
      notifyUser(t('Could not send'), errorMessage(e));
    }
  };

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Banner tone="bad" icon="alert" title={t('In danger during a ride?')}>
        {t('Use SOS on the ride screen, or call the police on 122.')}
      </Banner>

      {hasContacts ? (
        <Card>
          <SectionTitle>{t('Contact us')}</SectionTitle>
          <ContactButtons contacts={contacts!} />
        </Card>
      ) : null}

      {!user ? (
        <Card>
          <SectionTitle>{t('Send us a message')}</SectionTitle>
          <Muted style={{ marginBottom: 10 }}>{t('Sign in to write to the Splitt team and follow their answers.')}</Muted>
          <Button title={t('Sign in')} onPress={() => router.push('/login')} />
        </Card>
      ) : <>
      <Card>
        <SectionTitle>{t('Send us a message')}</SectionTitle>
        {rideId ? <Muted style={{ marginBottom: 10 }}>{t('About ride #{id}', { id: rideId })}</Muted> : null}
        <Chips label={t('What is it about?')} value={topic} onChange={setTopic}
          options={(Object.keys(SUPPORT_TOPICS) as SupportCategory[]).map((k) => ({ value: k, label: t(SUPPORT_TOPICS[k]) }))} />
        <Field label={t('Your message')} value={message} onChangeText={setMessage} multiline
          placeholder={topic === 'lost_item' ? t('What did you lose, and where did you sit?') : t('Tell us what happened')}
          style={{ minHeight: 96, textAlignVertical: 'top' }} />
        <Button title={t('Send')} icon="arrow" disabled={!topic || message.trim().length < 5} onPress={send} />
      </Card>

      <SectionTitle>{t('Your messages')}</SectionTitle>
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && data.tickets.length === 0 ? <Empty icon="bell" title={t('No messages yet')} body={t('Answers from the Splitt team appear here.')} /> : null}
      {data?.tickets.map((tk) => (
        <Conversation key={tk.id} ticket={tk}
          onSend={async (text) => { await api.post(`/support/${tk.id}/messages`, { message: text }); await reload(); }}
          onClose={async () => { await api.post(`/support/${tk.id}/close`); await reload(); }} />
      ))}
      </>}
    </Screen>
  );
}
