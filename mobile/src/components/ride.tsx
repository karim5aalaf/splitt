import { router } from 'expo-router';
import * as Location from 'expo-location';
import React, { useState } from 'react';
import { Image, Linking, Platform, Share, StyleSheet, Text, View } from 'react-native';
import { api, assetUrl, errorMessage } from '../lib/api';
import { cairoDateTime, cairoTime, egp, genderLabel, num, prettyDate, prettyTime, reputationText, RIDE_STATUS, seatLabel } from '../lib/format';
import { t } from '../lib/i18n';
import type { Fare, Ride } from '../lib/types';
import { MiniMap, openInMaps } from './MiniMap';
import { Badge, Button, Card, colors, confirm, Field, H2, InfoRow, Muted, notifyUser, Row, SectionTitle, Stars } from './ui';

/** Same numbers on both sides: the passenger view shows the share, the driver view shows the net. */
export function FareBox({ fare, mode, paymentMethod, myShare, homeFare = 0, lateFee = 0, lateComp = 0, soloRide = false }: {
  fare: Fare; mode: 'passenger' | 'driver'; paymentMethod?: string; myShare?: number; homeFare?: number; lateFee?: number; lateComp?: number;
  /** Driver view: one passenger did not come and the other pays the whole fare. */
  soloRide?: boolean;
}) {
  const share = (myShare ?? fare.myShare ?? fare.perPassenger) - lateFee;
  const myExtra = fare.myExtra ?? 0;
  // Travelling alone after a no-show: the whole shared fare plus your own extras.
  const solo = share - myExtra >= (fare.sharedTotal ?? fare.total);
  const dropoffExtra = Math.max(0, myExtra - homeFare);
  const extras = fare.extras ?? 0;
  const partnerExtras = mode === 'passenger' ? Math.max(0, extras - myExtra) : 0;
  return (
    <Card>
      <SectionTitle>{mode === 'passenger' ? t('Your fare') : t('Earnings')}</SectionTitle>
      {mode === 'passenger' ? (
        <>
          <View style={st.bigRow}>
            <Text style={st.big}>{egp(share + lateFee)}</Text>
            <Muted>{solo ? t('full fare — travelling alone') : myExtra ? t('half the fare + your extra') : t('your 50% share')}</Muted>
          </View>
          {myExtra && !solo ? (
            <>
              <InfoRow label={t('Half of the shared fare')} value={egp(fare.perPassenger)} />
              {homeFare ? <InfoRow label={t('Home pickup charge')} value={egp(homeFare)} /> : null}
              {dropoffExtra ? <InfoRow label={t('Your extra drop-off distance')} value={egp(dropoffExtra)} /> : null}
            </>
          ) : null}
          {lateFee ? <InfoRow label={t('Late fee (to the driver)')} value={egp(lateFee)} /> : null}
          {lateComp ? <InfoRow label={t('Paid to you: driver was late')} value={`+ ${egp(lateComp)}`} /> : null}
          {partnerExtras && !solo ? (
            <>
              {/* Your partner's second drop-off or home pickup is added to the total, but only they pay it. */}
              <InfoRow label={t('Shared fare, split 50/50')} value={egp(fare.sharedTotal ?? fare.total - extras)} />
              <InfoRow label={t("Your partner's extra (they pay it)")} value={`+ ${egp(partnerExtras)}`} />
            </>
          ) : null}
          <InfoRow label={t('Total ride fare')} value={egp(fare.total)} />
          <InfoRow label={t('Split between')} value={solo ? t('Only you (your partner did not come)') : t('2 passengers')} />
          <InfoRow label={t('Service fee for you')} value={egp(fare.passengerServiceFee)} />
          {paymentMethod ? (
            <InfoRow label={t('Payment')} value={paymentMethod === 'wallet' ? t('Paid from your wallet') : t('Cash to the driver')} strong />
          ) : null}
        </>
      ) : (
        <>
          <View style={st.bigRow}>
            <Text style={st.big}>{egp(fare.driverNet)}</Text>
            <Muted>{t('you keep')}</Muted>
          </View>
          <InfoRow label={soloRide ? t('Total fare (one passenger pays all)') : t('Total fare (2 × 50%)')} value={egp(fare.sharedTotal ?? fare.total)} />
          {extras ? <InfoRow label={t("Passengers' extras")} value={`+ ${egp(extras)}`} /> : null}
          <InfoRow label={t('Splitt fixed fee')} value={`− ${egp(fare.platformFee)}`} />
        </>
      )}
    </Card>
  );
}

/** Top-down car diagram showing who sits where (front passenger seat + rear bench). */
export function SeatMap({ seating: all }: { seating: Ride['seating'] }) {
  // Someone marked as a no-show is not in the car.
  const absent = all.filter((x) => x.boardStatus === 'no_show');
  const seating = all.filter((x) => x.boardStatus !== 'no_show');
  const front = seating.filter((x) => x.seat === 'front');
  const rear = seating.filter((x) => x.seat === 'rear');
  const Seat = ({ p, label }: { p?: Ride['seating'][number]; label: string }) => (
    <View style={[st.seat, p && st.seatTaken, p?.isMe && st.seatMe]}>
      <Text style={[st.seatName, !p && { color: colors.muted }]} numberOfLines={1}>{p ? (p.isMe ? t('You') : p.name.split(' ')[0]) : label}</Text>
      {p ? <Text style={st.seatSub}>{genderLabel(p.gender)}</Text> : null}
    </View>
  );
  return (
    <Card>
      <SectionTitle>{t('Seating')}</SectionTitle>
      <View style={st.car}>
        <Row style={{ justifyContent: 'space-between' }}>
          <Seat p={front[0]} label={t('Front')} />
          <View style={[st.seat, st.driverSeat]}><Text style={st.seatName}>{t('Driver')}</Text></View>
        </Row>
        <Row style={{ justifyContent: 'space-between', marginTop: 10 }}>
          <Seat p={rear[0]} label={t('Rear')} />
          <Seat p={rear[1]} label={t('Rear')} />
        </Row>
      </View>
      <Muted style={{ marginTop: 8 }}>
        {absent.length ? absent.map((p) => (p.isMe ? t('You did not come.') : t('{name} did not come.', { name: p.name.split(' ')[0] }))).join(' ')
          : front.length === 0 ? t('Both passengers sit in the rear.') : rear.some((r) => r.gender === 'female') && front[0]?.gender === 'male'
          ? t('Female passenger sits in the rear, male passenger in front.') : t('One passenger in front, one in the rear.')}
      </Muted>
    </Card>
  );
}

export function CheckpointCard({ ride, viewer }: { ride: Ride; viewer: 'passenger' | 'driver' }) {
  const c = ride.checkpoint;
  return (
    <Card>
      <SectionTitle>{t('Meeting point')}</SectionTitle>
      <H2>{c.name}</H2>
      {c.landmark ? <Muted>{c.landmark}</Muted> : null}
      {c.area ? <Muted>{c.area.name}</Muted> : null}
      {c.photoUrl ? <Image source={{ uri: assetUrl(c.photoUrl) }} style={st.photo} resizeMode="cover" accessibilityLabel={c.name} /> : null}
      {c.lat != null && c.lng != null ? <MiniMap lat={c.lat} lng={c.lng} label={c.name} /> : null}
      {viewer === 'passenger' ? (
        <InfoRow label={t('Be there by')} value={cairoTime(ride.passengerArriveBy)} strong />
      ) : (
        <InfoRow label={t('Driver arrival required by')} value={cairoTime(ride.checkpointArrivalAt)} strong />
      )}
      <InfoRow label={t('Pickup time')} value={prettyTime(ride.pickupTime)} strong />
      <InfoRow label={t('Arrive by')} value={prettyTime(ride.arrivalTime)} />
      {c.lat != null && c.lng != null ? (
        <Button small variant="secondary" style={{ marginTop: 8 }} title={t('Directions in Google Maps')} onPress={() => openInMaps(c.lat!, c.lng!, c.name)} />
      ) : null}
    </Card>
  );
}

export const REASON_LABELS: Record<string, string> = {
  partner_no_show: 'a passenger did not come',
  all_no_show: 'neither passenger came',
  driver_no_show: 'the driver did not come',
  no_driver: 'no driver accepted this ride',
  passenger_cancelled: 'a passenger cancelled',
  // Older rides stored the reason as text.
  'Passenger cancelled': 'a passenger cancelled',
  'Passenger cancelled their booking': 'a passenger cancelled',
};

export function RideHeader({ ride }: { ride: Ride }) {
  // With two pickups, "Driver has arrived" is only true for the passenger at that stop; the other is still waiting.
  const myStop = ride.mySeat ? ride.pickups?.find((p) => p.order === ride.mySeat!.pickupOrder) : null;
  const missed = ride.seating.find((x) => x.isMe)?.boardStatus === 'no_show';
  const s = missed ? { label: 'You missed this ride', tone: 'bad' as const }
    : ride.status === 'driver_arrived' && myStop && !myStop.arrivedAt
      ? { label: 'Driver on the way', tone: 'info' as const } : RIDE_STATUS[ride.status];
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <Row>
          <Badge label={t(s.label)} tone={s.tone} />
          {ride.womenOnly ? <Badge label={t('Women only')} tone="info" /> : null}
          {ride.wayBack ? <Badge label={t('Way back')} tone="info" /> : null}
        </Row>
        <Muted>{t('Ride #{id}', { id: ride.id })}</Muted>
      </Row>
      <Text style={st.dest}>{ride.dropoffs?.length > 1 ? ride.dropoffs.map((d) => d.destination.name).join(' → ') : ride.destination.name}</Text>
      <Muted>{prettyDate(ride.travelDate)} · {t('Pickup {p} · arrive {a}', { p: prettyTime(ride.pickupTime), a: prettyTime(ride.arrivalTime) })}</Muted>
      <Muted>{t('2 passengers · ~{km} km · ~{min} min', { km: num(ride.distanceKm), min: num(ride.estDurationMin) })}</Muted>
      {ride.dropoffs?.length > 1 ? (
        <View style={{ marginTop: 8 }}>
          {ride.dropoffs.map((d) => (
            <InfoRow key={d.order} label={t('Drop-off {n}', { n: num(d.order) })}
              value={`${d.destination.name} · ${d.passengerIds.map((pid) => {
                const p = ride.seating.find((x) => x.passengerId === pid);
                return p?.isMe ? t('You') : (p?.name ?? '').split(' ')[0];
              }).join(', ')}`} />
          ))}
        </View>
      ) : null}
      {/* "You cancelled" is explained in the banner below the header. */}
      {ride.cancelledBy === 'me' && !ride.statusReason?.endsWith('no_show') ? null
        : ride.statusReason ?<Muted style={{ marginTop: 6 }}>{t('Reason: {r}', { r: t(REASON_LABELS[ride.statusReason] ?? ride.statusReason.replace(/_/g, ' ')) })}</Muted> : null}
    </Card>
  );
}

export function PeopleCard({ ride, viewer }: { ride: Ride; viewer: 'passenger' | 'driver' }) {
  return (
    <Card>
      <SectionTitle>{viewer === 'passenger' ? t('Driver & partner') : t('Passengers')}</SectionTitle>
      {viewer === 'passenger' && (
        ride.driver ? (
          <View style={{ marginBottom: 10 }}>
            <Text style={st.person}>{ride.driver.name}</Text>
            <Muted>{reputationText(ride.driver.reputation)}</Muted>
            <Muted>{ride.driver.vehicle.color} {ride.driver.vehicle.make} {ride.driver.vehicle.model} ({ride.driver.vehicle.year})</Muted>
            <Muted>{t('Plate: {p}', { p: ride.driver.vehicle.plateNumber })}</Muted>
            {ride.driver.phone ? <Button small variant="ghost" title={t('Call {phone}', { phone: ride.driver.phone })} onPress={() => Linking.openURL(`tel:${ride.driver!.phone}`)} /> : null}
          </View>
        ) : ['cancelled', 'expired'].includes(ride.status) ? null
          : <Muted style={{ marginBottom: 10 }}>{t("No driver yet — we'll notify you as soon as one accepts.")}</Muted>
      )}
      {ride.seating.filter((p) => !p.isMe).map((p) => (
        <View key={p.passengerId} style={{ marginBottom: 8 }}>
          <Text style={st.person}>{p.name}</Text>
          {p.boardStatus === 'no_show' ? (
            <>
              <Muted>{genderLabel(p.gender)} · {t('Did not come')}</Muted>
              {viewer === 'driver' && p.noShowFee > 0 ? <Muted>{t('No-show fee {fee}, paid to you', { fee: egp(p.noShowFee) })}</Muted> : null}
            </>
          ) : ['cancelled', 'expired'].includes(ride.status) ? (
            <Muted>{genderLabel(p.gender)} · {seatLabel(p.seat)}</Muted>
          ) : (
            <>
              <Muted>{genderLabel(p.gender)} · {seatLabel(p.seat)} · {t('pays {amount}', { amount: egp(p.fareShare) })}</Muted>
              {viewer === 'driver' ? <Muted>{p.paymentMethod === 'wallet' ? t('Pays in app') : t('Pays cash')}</Muted> : null}
            </>
          )}
          <Muted>{reputationText(p.reputation)}</Muted>
          {p.phone ? <Button small variant="ghost" title={t('Call {phone}', { phone: p.phone })} onPress={() => Linking.openURL(`tel:${p.phone}`)} /> : null}
        </View>
      ))}
      {!ride.seating.some((p) => p.phone) && ride.status === 'awaiting_driver' ? (
        <Muted>{t('Phone numbers are shared once a driver confirms the ride.')}</Muted>
      ) : null}
    </Card>
  );
}

const EVENT_LABELS: Record<string, string> = {
  passengers_matched: 'Passengers matched',
  pickup_changed: 'Pickup changed',
  driver_accepted: 'Driver accepted',
  driver_declined: 'A driver declined',
  driver_withdrew: 'Driver withdrew',
  trip_arrive: 'Driver arrived at the meeting point',
  driver_arrived_stop: 'Driver arrived at a pickup',
  dropped_off: 'Passenger dropped off',
  passenger_boarded: 'Passenger boarded',
  passenger_no_show: 'Passenger did not show up',
  trip_start: 'Trip started',
  trip_complete: 'Trip completed',
  cancelled_by_passenger: 'Cancelled by a passenger',
  cancelled_no_show: 'Cancelled — passenger did not come',
  driver_no_show: 'Cancelled — driver did not arrive',
  solo_accepted: 'Passenger agreed to pay the full fare',
  expired_no_driver: 'Expired — no driver',
};
export const eventLabel = (e: string) => t(EVENT_LABELS[e] ?? e);

export function Timeline({ ride }: { ride: Ride }) {
  if (ride.timeline.length === 0) return null;
  return (
    <Card>
      <SectionTitle>{t('Timeline')}</SectionTitle>
      {ride.timeline.map((e, i) => (
        <Row key={i} style={{ paddingVertical: 4, alignItems: 'flex-start' }}>
          <View style={st.dot} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, color: colors.text }}>{eventLabel(e.event)}</Text>
            <Muted>{cairoDateTime(e.at)}</Muted>
          </View>
        </Row>
      ))}
    </Card>
  );
}

/** After a completed ride: rate each other person once. */
export function RatePeople({ ride, meId, onDone }: { ride: Ride; meId: number; onDone: () => void }) {
  const people = [
    ...(ride.driver && ride.driver.id !== meId ? [{ id: ride.driver.id, name: ride.driver.name, role: t('Driver') }] : []),
    ...ride.seating.filter((p) => p.passengerId !== meId && p.boardStatus !== 'no_show').map((p) => ({ id: p.passengerId, name: p.name, role: t('Passenger') })),
  ];
  const [stars, setStars] = useState<Record<number, number>>({});
  const [comment, setComment] = useState('');
  if (ride.status !== 'completed' || people.length === 0) return null;
  const rated = new Map(ride.myRatings.map((r) => [r.rateeId, r.stars]));
  const pending = people.filter((p) => !rated.has(p.id));
  return (
    <Card>
      <SectionTitle>{t('Rate your trip')}</SectionTitle>
      {people.map((p) => (
        <Row key={p.id} style={{ justifyContent: 'space-between', paddingVertical: 6 }}>
          <View style={{ flex: 1 }}>
            <Text style={st.person}>{p.name}</Text>
            <Muted>{p.role}</Muted>
          </View>
          <Stars value={rated.get(p.id) ?? stars[p.id] ?? 0} onChange={rated.has(p.id) ? undefined : (n) => setStars({ ...stars, [p.id]: n })} />
        </Row>
      ))}
      {pending.length ? (
        <>
          <Field label={t('Comment (optional)')} value={comment} onChangeText={setComment} />
          <Button small title={t('Submit ratings')} disabled={pending.some((p) => !stars[p.id])} onPress={async () => {
            for (const p of pending) await api.post(`/rides/${ride.id}/ratings`, { rateeId: p.id, stars: stars[p.id], comment: comment || undefined });
            notifyUser(t('Thank you!'), t('Your ratings help keep Splitt safe.'));
            onDone();
          }} />
        </>
      ) : <Muted>{t('Thanks — you rated everyone on this trip.')}</Muted>}
    </Card>
  );
}

async function approximateLocation(): Promise<{ lat?: number; lng?: number }> {
  try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') return {};
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { lat: pos.coords.latitude, lng: pos.coords.longitude };
  } catch {
    return {};
  }
}

/** Lost item, a complaint, a payment question: opens Help & support about this ride. */
export function ReportProblem({ rideId }: { rideId: number }) {
  return <Button variant="ghost" icon="info" title={t('Report a problem with this ride')} style={{ marginTop: 8 }}
    onPress={() => router.push({ pathname: '/help', params: { rideId: String(rideId) } })} />;
}

/** Share-my-trip link (passengers) and SOS (everyone in an active ride). */
export function SafetyActions({ ride, viewer, onChanged }: { ride: Ride; viewer: 'passenger' | 'driver'; onChanged?: () => void }) {
  const active = ['driver_assigned', 'driver_arrived', 'in_progress'].includes(ride.status);
  const shareable = viewer === 'passenger' && !['cancelled', 'expired', 'completed'].includes(ride.status);
  if (!active && !shareable) return null;

  const share = async () => {
    const r = await api.post<{ url: string }>(`/passenger/rides/${ride.id}/share`);
    const message = t('Follow my Splitt trip to {dest}: {url}', { dest: ride.destination.name, url: r.url });
    if (Platform.OS === 'web') {
      try { await navigator.clipboard.writeText(r.url); } catch { /* clipboard blocked */ }
      notifyUser(t('Trip link copied'), r.url);
    } else {
      await Share.share({ message });
    }
    onChanged?.();
  };

  const stopSharing = async () => {
    if (!(await confirm(t('Stop sharing?'), t('The trip link will stop working for everyone who has it. You can share a new link at any time.'), t('Stop sharing')))) return;
    await api.post(`/passenger/rides/${ride.id}/share/revoke`);
    notifyUser(t('Sharing stopped'), t('The trip link no longer works.'));
    onChanged?.();
  };

  const sos = async () => {
    const ok = await confirm(t('Send SOS?'), t('Splitt safety will be alerted with your ride details and location. In danger, call the police on 122.'), t('Send SOS'), true);
    if (!ok) return;
    const loc = await approximateLocation();
    try {
      const r = await api.post<{ emergencyNumbers: { police: string; ambulance: string } }>(`/rides/${ride.id}/sos`, loc);
      const call = await confirm(t('Help is on the way'), t('Our safety team has been alerted. Call the police ({n}) now?', { n: r.emergencyNumbers.police }), t('Call {n}', { n: r.emergencyNumbers.police }));
      if (call) void Linking.openURL(`tel:${r.emergencyNumbers.police}`);
    } catch (e) {
      notifyUser(t('Could not send SOS'), `${errorMessage(e)}\n${t('Call the police on 122.')}`);
    }
  };

  return (
    <Card>
      <SectionTitle>{t('Safety')}</SectionTitle>
      <Row style={{ flexWrap: 'wrap' }}>
        {shareable ? <Button style={{ flex: 1 }} small variant="secondary" title={ride.tripShared ? t('Share link again') : t('Share trip')} onPress={share} /> : null}
        {shareable && ride.tripShared ? <Button style={{ flex: 1 }} small variant="ghost" title={t('Stop sharing')} onPress={stopSharing} /> : null}
        {active ? <Button style={{ flex: 1 }} small variant="danger" title={t('SOS')} onPress={sos} /> : null}
      </Row>
      {ride.tripShared ? <Muted style={{ marginTop: 6, color: colors.good }}>{t('Your trip link is live. Family can follow this ride.')}</Muted> : null}
      <Muted style={{ marginTop: 6 }}>{t('Share a live trip link with family. SOS alerts Splitt safety immediately.')}</Muted>
    </Card>
  );
}

const st = StyleSheet.create({
  bigRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginBottom: 6 },
  big: { fontSize: 30, fontWeight: '800', color: colors.primary },
  dest: { fontSize: 22, fontWeight: '800', color: colors.text, marginTop: 10, marginBottom: 2 },
  person: { fontSize: 16, fontWeight: '700', color: colors.text },
  car: { borderWidth: 2, borderColor: colors.border, borderRadius: 26, padding: 14, backgroundColor: '#FAFCFE' },
  seat: { flex: 1, maxWidth: '48%', borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 10, alignItems: 'center', backgroundColor: '#fff' },
  seatTaken: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  seatMe: { borderWidth: 2 },
  driverSeat: { backgroundColor: '#EEF3F8' },
  seatName: { fontSize: 14, fontWeight: '700', color: colors.text },
  seatSub: { fontSize: 11, color: colors.muted },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary, marginTop: 6 },
  photo: { width: '100%', height: 150, borderRadius: 12, marginTop: 8 },
});
