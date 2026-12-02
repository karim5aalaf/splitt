import * as Location from 'expo-location';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { api } from '../lib/api';
import { num, timeAgo } from '../lib/format';
import { t } from '../lib/i18n';
import type { Ride } from '../lib/types';
import { MiniMap } from './MiniMap';
import { Card, colors, Muted, SectionTitle } from './ui';

const ON_THE_WAY = ['driver_assigned', 'driver_arrived', 'in_progress'];
const EVERY_MS = 20_000;

/**
 * Driver's phone: while the trip screen is open, send the car's position every 20 seconds, from an
 * hour before pickup until every passenger is in the car. Only the waiting passengers see it.
 * Returns what to tell the driver ('on', 'denied' when location is not allowed, or 'off').
 */
export function useShareDriverLocation(ride: Ride | null, mine: boolean) {
  const [state, setState] = useState<'off' | 'on' | 'denied'>('off');
  const active = !!ride && mine && ON_THE_WAY.includes(ride.status) && ride.seating.some((s) => s.boardStatus === 'pending');
  const from = ride?.shareLocationFrom ? Date.parse(ride.shareLocationFrom) : Number.POSITIVE_INFINITY;
  const rideId = ride?.id;

  useFocusEffect(useCallback(() => {
    if (!active || !rideId) { setState('off'); return undefined; }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped) return;
      if (Date.now() >= from) {
        try {
          let perm = await Location.getForegroundPermissionsAsync();
          if (!perm.granted && perm.canAskAgain) perm = await Location.requestForegroundPermissionsAsync();
          if (!perm.granted) { if (!stopped) setState('denied'); return; }
          const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
          const r = await api.post<{ shared: boolean }>(`/driver/rides/${rideId}/location`, { lat: pos.coords.latitude, lng: pos.coords.longitude });
          if (!stopped) setState(r.shared ? 'on' : 'off');
        } catch { /* no signal or offline: try again on the next tick */ }
      }
      if (!stopped) timer = setTimeout(tick, EVERY_MS);
    };
    void tick();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [active, rideId, from]));
  return state;
}

/** One line under the driver's next step: passengers can see the car coming (or why they cannot). */
export function LocationSharingNote({ state }: { state: 'off' | 'on' | 'denied' }) {
  if (state === 'off') return null;
  return (
    <Muted style={{ marginTop: 8, color: state === 'denied' ? colors.warn : colors.muted }}>
      {state === 'on'
        ? t('Your passengers can see where you are while this screen is open.')
        : t('Allow location for Splitt so your passengers can see you are on the way.')}
    </Muted>
  );
}

/** Passenger waiting to be picked up: where the driver is, how far from the pickup, and when it was updated. */
export function DriverOnTheWay({ ride }: { ride: Ride }) {
  const loc = ride.driverLocation;
  const me = ride.seating.find((s) => s.isMe);
  if (!loc || !me) return null;
  const stop = ride.pickups.find((p) => p.passengerIds.includes(me.passengerId));
  const near = loc.distanceKm != null && loc.distanceKm < 0.2;
  return (
    <Card>
      <SectionTitle>{t('Where your driver is')}</SectionTitle>
      <Text style={{ fontSize: 17, fontWeight: '800', color: colors.text }}>
        {near ? t('Your driver is almost at your pickup') : loc.distanceKm != null
          ? t('About {n} km from your pickup', { n: num(Math.max(0.1, Math.round(loc.distanceKm * 10) / 10)) })
          : t('Your driver is on the way')}
      </Text>
      <Muted>{t('Updated {when}', { when: timeAgo(loc.at) })} · {t('straight-line distance')}</Muted>
      {stop?.lat != null && stop.lng != null ? (
        <View>
          <MiniMap lat={stop.lat} lng={stop.lng} label={stop.name ?? t('Your pickup')} to={{ lat: loc.lat, lng: loc.lng }} toKind="driver" zoom={15} />
          <Muted style={{ fontSize: 12 }}>{t('Red: your pickup · Blue: your driver')}</Muted>
        </View>
      ) : (
        <Text accessibilityRole="link" style={{ color: colors.primary, fontWeight: '700', marginTop: 8 }}
          onPress={() => Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`)}>
          {t('See on the map')}
        </Text>
      )}
    </Card>
  );
}

/** Passenger ride screen: refresh quietly every 20 seconds while the driver is on the way to them. */
export function useDriverPositionRefresh(ride: Ride | null, refresh: () => void) {
  const me = ride?.seating.find((s) => s.isMe);
  const waiting = !!ride && !!me && me.boardStatus === 'pending' && ON_THE_WAY.includes(ride.status)
    && (!!ride.driverLocation || Date.now() >= Date.parse(ride.departureAt) - 90 * 60_000);
  useFocusEffect(useCallback(() => {
    if (!waiting) return undefined;
    const h = setInterval(refresh, EVERY_MS);
    return () => clearInterval(h);
  }, [waiting, refresh]));
}
