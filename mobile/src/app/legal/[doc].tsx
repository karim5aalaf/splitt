import { Stack, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { Body, Card, ErrorState, H1, H2, Loading, Muted, Screen } from '../../components/ui';
import { api } from '../../lib/api';
import { getLang, ltr, t } from '../../lib/i18n';
import { useLoader } from '../../lib/session';
import type { LegalDocument } from '../../lib/types';

/** Terms of Use, Privacy Policy or Driver Partner Agreement, in the app's language. */
export default function LegalDocumentScreen() {
  const { doc } = useLocalSearchParams<{ doc: string }>();
  const { data, error, reload } = useLoader(() => api.get<LegalDocument>(`/legal/${doc}`, { lang: getLang() }), [doc], { requireAuth: false });
  return (
    <Screen>
      <Stack.Screen options={{ title: data?.title ?? t('Legal') }} />
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data ? <Loading /> : (
        <>
          <H1>{data.title}</H1>
          <Muted style={{ marginBottom: 12 }}>{t('Version {v}', { v: ltr(data.version) })}</Muted>
          {data.sections.map((s) => (
            <Card key={s.title}>
              <H2>{s.title}</H2>
              <Body>{s.body}</Body>
            </Card>
          ))}
        </>
      )}
    </Screen>
  );
}
