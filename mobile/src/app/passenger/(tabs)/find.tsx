import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { FeedCard } from '../../../components/FeedCard';
import { VerificationBanner } from '../../../components/shared-screens';
import { Banner, Button, Chips, Empty, ErrorState, Loading, Muted, Screen, Toggle } from '../../../components/ui';
import { api } from '../../../lib/api';
import { prettyDate } from '../../../lib/format';
import { t, listSep } from '../../../lib/i18n';
import { useLoader, useSession } from '../../../lib/session';
import type { FeedItem } from '../../../lib/types';

/** Stage 3: shared ride requests from compatible areas that this passenger can join. */
export default function FindRides() {
  const { user, meta } = useSession();
  const params = useLocalSearchParams<{ requestId?: string }>();
  const requestId = params.requestId ? Number(params.requestId) : undefined;
  const [destinationId, setDestinationId] = useState<number | null>(null);
  // Default to the home area — read at render time, since the profile may load after this screen mounts.
  const [pickedArea, setAreaId] = useState<number | null>(null);
  const areaId = pickedArea ?? user?.homeArea?.id ?? null;
  const [womenOnly, setWomenOnly] = useState(false);

  const enabled = user?.verificationStatus === 'approved';
  const { data, error, loading, reload } = useLoader(
    () => (enabled
      ? api.get<FeedItem[]>(requestId ? `/passenger/requests/${requestId}/matches` : '/passenger/available',
          requestId ? undefined : { destinationId, areaId, womenOnly: womenOnly || undefined })
      : Promise.resolve([] as FeedItem[])),
    [requestId, destinationId, areaId, womenOnly, enabled],
  );
  if (!user || !meta) return <Screen><Loading /></Screen>;
  if (!enabled) return <Screen><VerificationBanner user={user} /></Screen>;

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      {requestId ? (
        <Banner tone="info" title={t('Matches for your request')} action={<Button small variant="secondary" title={t('Browse all rides')} onPress={() => router.setParams({ requestId: '' })} />}>
          {t('Same destination and date, a departure time within your flexibility, and a checkpoint you share.')}
        </Banner>
      ) : (
        <>
          <Muted style={{ marginBottom: 10 }}>{t('Requests for {dates} that share a meeting checkpoint with your area.', { dates: meta.bookableDates.map(prettyDate).join(listSep()) })}</Muted>
          <Chips label={t('Your area')} value={areaId} onChange={setAreaId} options={meta.areas.map((a) => ({ value: a.id, label: a.name }))} />
          <Chips label={t('Destination')} value={destinationId ?? 0} onChange={(v) => setDestinationId(v === 0 ? null : v)}
            options={[{ value: 0, label: t('All') }, ...meta.destinations.map((d) => ({ value: d.id, label: d.name }))]} />
          {user.gender === 'female' ? <Toggle label={t('Women only')} hint={t('Show only female passengers.')} value={womenOnly} onChange={setWomenOnly} /> : null}
        </>
      )}
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {!data && loading ? <Loading /> : null}
      {data && data.length === 0 ? (
        <Empty icon="search" title={t('No rides to join yet')} body={t('Post your own request — others in your area will be able to join you.')}
          action={<Button title={t('Book a ride')} onPress={() => router.push('/passenger/book')} />} />
      ) : null}
      {data?.map((item) => <FeedCard key={item.id} item={item} myRequestId={requestId} onSent={reload} />)}
    </Screen>
  );
}
