import React from 'react';
import { View } from 'react-native';
import { egp, num } from '../lib/format';
import { t } from '../lib/i18n';
import type { DropoffInfo, Fare } from '../lib/types';
import { InfoRow, Muted } from './ui';

/** What the viewing passenger pays: half of the shared fare plus their own extras. */
export const myShareOf = (fare: Fare) => fare.myShare ?? fare.perPassenger;

/**
 * Two drop-offs (destinations up to 3 km apart): the order, and why the second passenger pays a
 * little more. Renders nothing when both passengers go to the same place.
 */
export function DropoffNote({ info, fare }: { info: DropoffInfo | null | undefined; fare: Fare }) {
  if (!info) return null;
  const extra = fare.myExtra ?? 0;
  return (
    <View style={{ marginTop: 4 }}>
      <InfoRow label={t('Drop-offs')} value={`1. ${info.first.name}  ·  2. ${info.second.name}`} />
      <Muted>
        {info.youAreDroppedFirst
          ? t('You are dropped off first. You pay exactly half.')
          : extra > 0
            ? t('You are dropped off second, {km} km further. The first {free} km are free; you pay {extra} extra.', {
              km: num(info.secondLegKm), free: num(info.freeKm), extra: egp(extra) })
            : t('You are dropped off second, within {free} km: no extra charge.', { free: num(info.freeKm) })}
      </Muted>
    </View>
  );
}

/** Destination line for a ride: both drop-offs in order when there are two. */
export const rideDestinationLabel = (r: { destination: { name: string }; dropoffs?: { destination: { name: string } }[] }) =>
  r.dropoffs && r.dropoffs.length > 1 ? r.dropoffs.map((d) => d.destination.name).join(' → ') : r.destination.name;

/** What a passenger pays to travel alone: the whole shared fare plus their own extras. */
export const soloFareOf = (fare: Fare) => (fare.sharedTotal ?? fare.total) + (fare.myExtra ?? 0);
