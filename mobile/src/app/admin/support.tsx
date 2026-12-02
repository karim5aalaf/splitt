import React, { useState } from 'react';
import { Conversation } from '../../components/support';
import { Chips, Empty, ErrorState, Loading, Muted, Screen } from '../../components/ui';
import { api } from '../../lib/api';
import { t } from '../../lib/i18n';
import { useLoader } from '../../lib/session';
import type { SupportTicket } from '../../lib/types';

/** Messages people sent to Help & support: answer them in the app, close them when solved. */
export default function AdminSupport() {
  const [filter, setFilter] = useState<'open' | 'closed'>('open');
  const { data, error, loading, reload } = useLoader(() => api.get<SupportTicket[]>('/admin/support', { status: filter }), [filter]);
  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Chips value={filter} onChange={setFilter} options={[{ value: 'open' as const, label: t('To answer') }, { value: 'closed' as const, label: t('Solved') }]} />
      <Muted style={{ marginBottom: 10 }}>{t('Waiting messages come first. The person gets an alert when you answer.')}</Muted>
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && data.length === 0 ? <Empty icon="check" title={t('All caught up')} body={filter === 'open' ? t('No messages waiting.') : t('No solved messages yet.')} /> : null}
      {data?.map((tk) => (
        <Conversation key={tk.id} ticket={tk} teamView
          onSend={async (text) => { await api.post(`/admin/support/${tk.id}/reply`, { message: text }); await reload(); }}
          onClose={async () => { await api.post(`/admin/support/${tk.id}/reply`, { close: true }); await reload(); }} />
      ))}
    </Screen>
  );
}
