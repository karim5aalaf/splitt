import * as Location from 'expo-location';
import React, { useState } from 'react';
import { Image, Text, View } from 'react-native';
import { api, assetUrl, errorMessage } from '../lib/api';
import { cairoTime, egp, num, prettyTime } from '../lib/format';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';
import type { PairPickup, Ride } from '../lib/types';
import { MiniMap, openInMaps } from './MiniMap';
import { Badge, Button, Card, colors, confirm, H2, InfoRow, Muted, notifyUser, Row, SectionTitle } from './ui';

/** One line about the pickup in a possible pair (feed card, join request). */
export function PairPickupNote({ pickup }: { pickup?: PairPickup | null }) {
  if (!pickup) return null;
  if (pickup.mode === 'home') {
    return <InfoRow label={t('Your pickup')} value={t('At your home · +{fare}', { fare: egp(pickup.homeFare) })} />;
  }
  if (pickup.partnerAtHome) {
    return <Muted>{t('You are picked up first at the meeting point, then the driver collects your partner from home.')}</Muted>;
  }
  return null;
}

/** What a passenger sees about their own pickup, with switching home ↔ meeting point until 1 hour before. */
export function MyPickupCard({ ride, onChanged }: { ride: Ride; onChanged: () => void }) {
  const { user } = useSession();
  const [busy, setBusy] = useState(false);
  const [spots, setSpots] = useState<{ id: number; name: string; landmark: string | null; distanceKm: number; allowed: boolean; current: boolean }[] | null>(null);
  const me = ride.mySeat;
  if (!me) return null;
  const myStop = ride.pickups.find((p) => p.passengerIds.includes(ride.seating.find((s) => s.isMe)!.passengerId));
  const cp = ride.checkpoint;
  const atHome = me.pickupMode === 'home';
  const place = atHome
    ? { name: me.homeAddress || t('Your home'), lat: myStop?.lat ?? null, lng: myStop?.lng ?? null }
    : { name: myStop?.name ?? cp.name, lat: myStop?.lat ?? cp.lat ?? null, lng: myStop?.lng ?? cp.lng ?? null };
  const twoStops = ride.pickups.length > 1;
  const change = ride.pickupChange;

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api.post(`/passenger/rides/${ride.id}/pickup`, body);
      setSpots(null);
      onChanged();
    } catch (e) {
      notifyUser(t("Couldn't change the pickup"), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const goHome = async () => {
    let home = user?.savedHome ?? null;
    if (!home) {
      try {
        const perm = await Location.requestForegroundPermissionsAsync();
        if (perm.status !== 'granted') { notifyUser(t('Set your home location'), t('Allow location, or book with home pickup once so we remember your home.')); return; }
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
        home = { lat: pos.coords.latitude, lng: pos.coords.longitude, address: null };
      } catch (e) {
        notifyUser(t('Set your home location'), errorMessage(e));
        return;
      }
    }
    const ok = await confirm(t('Pick me up at home?'),
      t('The driver comes to {place}. You pay the extra distance (at least EGP 5); we show the exact amount right after.', { place: home.address || t('your current location') }),
      t('Switch to home'));
    if (ok) await send({ mode: 'home', lat: home.lat, lng: home.lng, address: home.address ?? undefined });
  };

  const loadSpots = async () => {
    try { setSpots(await api.get(`/passenger/rides/${ride.id}/spots`)); } catch (e) { notifyUser(t('Something went wrong'), errorMessage(e)); }
  };

  return (
    <Card>
      <SectionTitle>{t('Your pickup')}</SectionTitle>
      <Row style={{ justifyContent: 'space-between' }}>
        <View style={{ flex: 1 }}><H2>{atHome ? t('At your home') : place.name}</H2></View>
        <Badge label={atHome ? t('Home') : me.pickupMode === 'spot' ? t('Your meeting point') : t('Meeting point')} tone={atHome ? 'info' : 'neutral'} />
      </Row>
      {atHome ? <Muted>{place.name}</Muted> : !atHome && me.pickupMode === 'checkpoint' && cp.landmark ? <Muted>{cp.landmark}</Muted> : null}
      {!atHome && me.pickupMode === 'checkpoint' && cp.photoUrl ? (
        <Image source={{ uri: assetUrl(cp.photoUrl) }} style={{ width: '100%', height: 150, borderRadius: 12, marginTop: 8 }} resizeMode="cover" accessibilityLabel={cp.name} />
      ) : null}
      {place.lat != null && place.lng != null ? <MiniMap lat={place.lat} lng={place.lng} label={place.name} /> : null}
      <InfoRow label={atHome ? t('Be ready by') : t('Be there by')} value={cairoTime(ride.passengerArriveBy)} strong />
      <InfoRow label={t('Pickup time')} value={prettyTime(ride.pickupTime)} strong />
      <InfoRow label={t('Arrive by')} value={prettyTime(ride.arrivalTime)} />
      {atHome ? <InfoRow label={t('Home pickup charge')} value={egp(me.homeFare)} /> : null}
      {twoStops ? (
        <Muted style={{ marginTop: 4 }}>
          {me.pickupOrder === 1
            ? t('You are picked up first, then the driver collects your partner.')
            : t('The driver collects your partner first, then you.')}
        </Muted>
      ) : null}
      {!atHome && place.lat != null && place.lng != null ? (
        <Button small variant="secondary" style={{ marginTop: 8 }} title={t('Directions in Google Maps')} onPress={() => openInMaps(place.lat!, place.lng!, place.name)} />
      ) : null}

      {change?.allowed ? (
        <View style={{ marginTop: 10, gap: 8 }}>
          {atHome
            ? <Button small variant="secondary" disabled={busy} title={t('Go to the meeting point instead (free)')} onPress={() => send({ mode: 'checkpoint' })} />
            : <Button small variant="secondary" disabled={busy} title={t('Pick me up at home instead')} onPress={goHome} />}
          {!atHome && change.partnerAtHome ? (
            spots ? (
              <View style={{ gap: 6 }}>
                <Muted>{t('Wait at another meeting point near you (free). Only places that keep the trip short are allowed.')}</Muted>
                {spots.map((s) => (
                  <Button key={s.id} small variant={s.current ? 'primary' : 'ghost'} disabled={busy || !s.allowed || s.current}
                    title={s.current ? `${s.name} · ${t('current')}` : `${s.name} · ${num(s.distanceKm)} km${s.allowed ? '' : ` · ${t('too far from the way')}`}`}
                    onPress={() => send(s.id === cp.id ? { mode: 'checkpoint' } : { mode: 'spot', checkpointId: s.id })} />
                ))}
              </View>
            ) : <Button small variant="ghost" disabled={busy} title={t('Choose another meeting point')} onPress={loadSpots} />
          ) : null}
          <Muted>{t('You can change this until {time}.', { time: cairoTime(change.until) })}</Muted>
        </View>
      ) : null}
    </Card>
  );
}

/** The driver's pickups in order: meeting points and homes (a home is shown once the ride is theirs). */
export function PickupStopsCard({ ride }: { ride: Ride }) {
  const nameOf = (pid: number) => (ride.seating.find((s) => s.passengerId === pid)?.name ?? '').split(' ')[0];
  return (
    <Card>
      <SectionTitle>{ride.pickups.length > 1 ? t('Pickups ({n} stops)', { n: num(ride.pickups.length) }) : t('Pickup')}</SectionTitle>
      {ride.pickups.map((p) => {
        const who = p.passengerIds.map(nameOf).join(', ');
        const title = p.kind === 'home' ? t("{name}'s home", { name: who }) : p.name ?? ride.checkpoint.name;
        return (
          <View key={p.order} style={{ paddingVertical: 8, borderTopWidth: p.order > 1 ? 1 : 0, borderTopColor: colors.line }}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Text style={{ flex: 1, fontSize: 16, fontWeight: '800', color: colors.text }}>{`${num(p.order)}. ${title}`}</Text>
              <Badge label={cairoTime(p.at)} tone="info" />
            </Row>
            {p.kind === 'home'
              ? <Muted>{p.lat != null ? (p.name ?? t('Home pickup')) : t('Home address is shown after you accept the ride.')}</Muted>
              : <Muted>{t('Meeting point')} · {who}</Muted>}
            {p.lat != null && p.lng != null ? (
              <Button small variant="secondary" style={{ marginTop: 6 }} title={t('Directions in Google Maps')} onPress={() => openInMaps(p.lat!, p.lng!, title)} />
            ) : null}
          </View>
        );
      })}
      <InfoRow label={t('Driver arrival required by')} value={cairoTime(ride.checkpointArrivalAt)} strong />
      <InfoRow label={t('Arrive by')} value={prettyTime(ride.arrivalTime)} />
    </Card>
  );
}
