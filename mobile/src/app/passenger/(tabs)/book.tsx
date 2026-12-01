import * as Location from 'expo-location';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon, type IconName } from '../../../components/Icon';
import { FeedCard } from '../../../components/FeedCard';
import { MiniMap } from '../../../components/MiniMap';
import { PlaceSearch, type PickedDestination, type PickedPickup } from '../../../components/PlaceSearch';
import { DebtBanner, PendingApproval } from '../../../components/shared-screens';
import { Badge, Banner, Button, Card, Chips, colors, Field, Gap, H1, IconBubble, InfoRow, Loading, Muted, Row, Screen, SectionTitle, Toggle } from '../../../components/ui';
import { api, errorMessage } from '../../../lib/api';
import { egp, num, prettyDate, prettyTime, WEEKDAYS } from '../../../lib/format';
import { t, listSep } from '../../../lib/i18n';
import { useSession } from '../../../lib/session';
import type { FeedItem, OwnRequest, Recurring } from '../../../lib/types';

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const MINUTES = ['00', '30']; // arrival times are 30-minute slots
const weekdayOf = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();

/** Where the passenger starts: a searched place, their GPS position, or just an area. */
type From = { kind: 'place' | 'gps' | 'area'; name: string; area: { id: number; name: string }; lat?: number; lng?: number };

export default function Book() {
  const { user, meta, refreshMeta, refreshUser } = useSession();
  const [phase, setPhase] = useState<'form' | 'review' | 'done'>('form');
  const [date, setDate] = useState<string | null>(null);
  const [hour, setHour] = useState<number | null>(null);
  const [minute, setMinute] = useState('00');
  const [dest, setDest] = useState<PickedDestination | null>(null);
  const [from, setFrom] = useState<From | null>(null);
  const [showAreas, setShowAreas] = useState(false);
  const [locating, setLocating] = useState(false);
  const [gpsNote, setGpsNote] = useState<string | null>(null);
  const [flex, setFlex] = useState(0);
  const [womenOnly, setWomenOnly] = useState(false);
  // Pickup: the free meeting point, or home (exact position, seen only by the ride's driver).
  const [pickupMode, setPickupMode] = useState<'checkpoint' | 'home'>('checkpoint');
  const [useSavedHome, setUseSavedHome] = useState(true);
  const [homeNote, setHomeNote] = useState('');
  // Round trip: also book the way back (same day), from the destination to the meeting point near home.
  const [withReturn, setWithReturn] = useState(false);
  const [backHour, setBackHour] = useState<number | null>(null);
  const [backMinute, setBackMinute] = useState('00');
  const [repeat, setRepeat] = useState(false);
  const [days, setDays] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    request: OwnRequest | null; suggestedMatches: FeedItem[]; recurring?: Recurring; returnRequest?: OwnRequest | null; returnMatches?: FeedItem[];
  } | null>(null);

  useFocusEffect(useCallback(() => { void refreshMeta(); }, [refreshMeta]));

  if (!user) return null;
  if (!meta) return <Screen><Loading /></Screen>;
  if (user.verificationStatus !== 'approved') return <Screen><PendingApproval user={user} /></Screen>;
  if (user.walletBalance < 0) return <Screen><DebtBanner user={user} /></Screen>;

  // Until the passenger says otherwise, they travel from their home area.
  const home = user.homeArea ? meta.areas.find((a) => a.id === user.homeArea!.id) : undefined;
  const start: From | null = from ?? (home ? { kind: 'area', name: home.name, area: { id: home.id, name: home.name } } : null);
  const startArea = start ? meta.areas.find((a) => a.id === start.area.id) : undefined;
  const startPoint = start?.lat != null && start.lng != null ? { lat: start.lat, lng: start.lng }
    : startArea?.lat != null && startArea.lng != null ? { lat: startArea.lat, lng: startArea.lng } : null;

  const travelDate = date && meta.bookableDates.includes(date) ? date : meta.bookableDates[0];
  const time = hour == null ? null : `${String(hour).padStart(2, '0')}:${minute}`;
  /** True when this arrival slot is less than 12 hours away (the server gives the first allowed slot per date). */
  const tooSoon = (d: string, hhmm: string) => {
    const first = meta.earliestSlotByDate?.[d];
    return !first || hhmm < first;
  };
  const tomorrow = new Date(Date.parse(`${meta.today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const dayHint = (d: string, _i: number) => (d === meta.today ? t('Today') : d === tomorrow ? t('Tomorrow') : undefined);
  // Home pickup needs an exact position: the saved home, or the location chosen under "Where from?".
  const saved = user.savedHome ?? null;
  const homeSpot = pickupMode !== 'home' ? null
    : saved && useSavedHome ? { lat: saved.lat, lng: saved.lng, label: saved.address || t('Your saved home') }
      : start?.lat != null && start.lng != null ? { lat: start.lat, lng: start.lng, label: start.name } : null;
  const homeOk = pickupMode === 'checkpoint' || !!homeSpot;
  const backTime = withReturn && backHour != null ? `${String(backHour).padStart(2, '0')}:${backMinute}` : null;
  const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
  const backOk = !withReturn || (!!backTime && !!time && toMin(backTime) >= toMin(time) + 60);
  const ready = !!(travelDate && time && dest && start) && (!repeat || days.length > 0) && homeOk && backOk;
  const popular = meta.destinations.slice(0, 6);

  const locateMe = async () => {
    setGpsNote(null);
    setLocating(true);
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') { setGpsNote(t('Location permission was not given. Search for your street or area instead.')); return; }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const lat = Math.round(pos.coords.latitude * 100000) / 100000;
      const lng = Math.round(pos.coords.longitude * 100000) / 100000;
      const r = await api.get<{ area: { id: number; name: string }; distanceKm: number }>('/areas/nearest', { lat, lng });
      setFrom({ kind: 'gps', name: t('My current location'), area: r.area, lat, lng });
    } catch (e) {
      setGpsNote(errorMessage(e));
    } finally {
      setLocating(false);
    }
  };

  const pickFrom = (p: PickedPickup) => { setFrom({ kind: 'place', name: p.name, area: p.area, lat: p.lat, lng: p.lng }); setGpsNote(null); };

  const reset = () => {
    setPhase('form'); setResult(null); setHour(null); setDest(null); setError(null); setRepeat(false); setDays([]);
    setWithReturn(false); setBackHour(null);
  };

  const submit = async () => {
    if (!dest || !start) return;
    setError(null);
    setBusy(true);
    const exact = homeSpot ? { lat: homeSpot.lat, lng: homeSpot.lng } : start.lat != null ? { lat: start.lat, lng: start.lng } : {};
    // The driver gets the place and the directions together, e.g. "Al Markazy Axis · Building 12, gate 2".
    const place = saved && useSavedHome ? saved.address : homeSpot?.label;
    const note = homeNote.trim();
    const homeAddress = (place && note && !place.includes(note) ? `${place} · ${note}` : place || note || '').slice(0, 200) || undefined;
    const pickup = pickupMode === 'home' ? { pickupMode: 'home', homeAddress } : {};
    try {
      if (repeat) {
        const recurring = await api.post<Recurring>('/passenger/recurring', {
          destinationId: dest.id, areaId: start.area.id, arrivalTime: time, flexMinutes: flex, womenOnly, weekdays: days,
          ...(backTime ? { returnArrivalTime: backTime } : {}), ...(pickupMode === 'home' ? { ...pickup, ...exact } : {}),
        });
        const mine = await api.get<OwnRequest[]>('/passenger/requests');
        const posted = mine.find((r) => r.recurringId === recurring.id && r.status === 'open') ?? null;
        const suggestedMatches = posted ? await api.get<FeedItem[]>(`/passenger/requests/${posted.id}/matches`) : [];
        setResult({ request: posted, suggestedMatches, recurring });
      } else {
        const r = await api.post<{ request: OwnRequest; suggestedMatches: FeedItem[]; returnRequest: OwnRequest | null; returnMatches: FeedItem[] }>('/passenger/requests', {
          travelDate, arrivalTime: time, destinationId: dest.id, areaId: start.area.id, flexMinutes: flex, womenOnly, ...exact, ...pickup,
          ...(backTime ? { returnArrivalTime: backTime } : {}),
        });
        void refreshUser(); // remembers the saved home
        setResult(r);
      }
      setPhase('done');
    } catch (e) {
      setError(errorMessage(e));
      setPhase('form');
    } finally {
      setBusy(false);
    }
  };

  if (phase === 'done' && result) {
    const r = result.request;
    const cp = r?.proposedCheckpoint;
    return (
      <Screen>
        {result.recurring ? (
          <Banner tone="good" title={t('Repeating ride saved')}>
            {t('Every {days}, arriving at {time}. We post each trip automatically 2 days before.', {
              days: result.recurring.weekdays.map((d) => t(WEEKDAYS[d])).join(listSep()), time: prettyTime(result.recurring.arrivalTime) })}
          </Banner>
        ) : null}
        {r ? (
          <>
            <Banner tone="good" title={t('Your ride request is live')}>
              {t('Passengers near {area} going to {dest} can now ask to join you. You will get a notification for every request.', { area: r.area.name, dest: r.destination.name })}
            </Banner>
            <Card>
              <InfoRow label={t('Date')} value={prettyDate(r.travelDate)} />
              <InfoRow label={t('Arrive by')} value={prettyTime(r.arrivalTime)} />
              {r.pickupTime ? <InfoRow label={t('Estimated pickup')} value={prettyTime(r.pickupTime)} strong /> : null}
              <InfoRow label={t('Destination')} value={r.destination.name} />
              {r.pickupMode === 'home' ? (
                <>
                  <InfoRow label={t('Pickup')} value={t('At your home')} />
                  {r.estimatedFare ? <InfoRow label={t('Estimated share')} value={t('{share} + home pickup charge', { share: egp(r.estimatedFare.perPassenger) })} strong /> : null}
                  <Muted style={{ marginTop: 6 }}>{t('The exact pickup time and home pickup charge are set when you match, and you will see them before you agree.')}</Muted>
                </>
              ) : (
                <>
                  <InfoRow label={t('Proposed meeting point')} value={cp?.name ?? '—'} />
                  {cp?.lat != null && cp.lng != null ? <MiniMap lat={cp.lat} lng={cp.lng} label={cp.name} height={150} /> : null}
                  {r.estimatedFare ? <InfoRow label={t('Estimated share')} value={t('{share} (total {total})', { share: egp(r.estimatedFare.perPassenger), total: egp(r.estimatedFare.total) })} strong /> : null}
                  <Muted style={{ marginTop: 6 }}>{t('The final meeting point and fare are set when you match, and you will see them before you agree.')}</Muted>
                </>
              )}
            </Card>
            <SectionTitle>{t('Passengers you can join right now')}</SectionTitle>
            {result.suggestedMatches.length === 0
              ? <Muted>{t('No matches yet. We will notify you when a compatible passenger books.')}</Muted>
              : result.suggestedMatches.map((m) => <FeedCard key={m.id} item={m} myRequestId={r.id} />)}
          </>
        ) : null}
        {result.returnRequest ? (
          <>
            <Card>
              <SectionTitle>{t('Your way back')}</SectionTitle>
              <InfoRow label={t('From')} value={result.request?.destination.name ?? ''} />
              <InfoRow label={t('To')} value={result.returnRequest.destination.name} />
              <InfoRow label={t('Back by')} value={prettyTime(result.returnRequest.arrivalTime)} strong />
              {result.returnRequest.pickupTime ? <InfoRow label={t('Estimated pickup')} value={prettyTime(result.returnRequest.pickupTime)} /> : null}
              {result.returnRequest.estimatedFare ? <InfoRow label={t('Estimated share')} value={t('{share} (total {total})', {
                share: egp(result.returnRequest.estimatedFare.perPassenger), total: egp(result.returnRequest.estimatedFare.total) })} strong /> : null}
              <Muted style={{ marginTop: 6 }}>{t('The way back is a separate ride, paid separately. It can be shared with a different passenger.')}</Muted>
            </Card>
            <SectionTitle>{t('Passengers coming back at the same time')}</SectionTitle>
            {result.returnMatches?.length
              ? result.returnMatches.map((m) => <FeedCard key={m.id} item={m} myRequestId={result.returnRequest!.id} />)
              : <Muted>{t('No matches yet. We will notify you when a compatible passenger books.')}</Muted>}
          </>
        ) : null}
        <Gap />
        <Button title={t('Go to my trips')} onPress={() => { reset(); router.push('/passenger'); }} />
        <Gap h={8} />
        <Button variant="ghost" title={t('Book another trip')} onPress={reset} />
      </Screen>
    );
  }

  if (phase === 'review' && ready) {
    return (
      <Screen>
        <H1>{t('Review your booking')}</H1>
        {startPoint ? <MiniMap lat={startPoint.lat} lng={startPoint.lng} label={start!.name} to={dest} height={190} /> : null}
        <Card>
          <InfoRow label={t('From')} value={start!.kind === 'area' ? start!.name : `${start!.name} · ${start!.area.name}`} />
          <InfoRow label={t('To')} value={dest!.name} />
          {repeat
            ? <InfoRow label={t('Repeats every')} value={days.map((d) => t(WEEKDAYS[d])).join(listSep())} />
            : <InfoRow label={t('Travel date')} value={prettyDate(travelDate)} />}
          <InfoRow label={t('Arrive by')} value={prettyTime(time!)} strong />
          {backTime ? <InfoRow label={t('Way back')} value={t('Back by {time}, to your meeting point', { time: prettyTime(backTime) })} /> : null}
          <InfoRow label={t('Flexibility')} value={flex ? t('±{n} min', { n: num(flex) }) : t('Exact time')} />
          {womenOnly ? <InfoRow label={t('Ride type')} value={t('Women only')} /> : null}
          <InfoRow label={t('Pickup')} value={pickupMode === 'home'
            ? t('At your home: {place}', { place: homeSpot?.label || homeNote.trim() })
            : t('A fixed public meeting point near you, on the way')} />
          {pickupMode === 'home' && homeNote.trim() ? <InfoRow label={t('Directions for the driver')} value={homeNote.trim()} /> : null}
          {pickupMode === 'home' ? <InfoRow label={t('Home pickup')} value={t('From {min}, exact amount when you match', { min: egp(meta.homePickup?.minimum ?? 5) })} /> : null}
          <InfoRow label={t('Pickup time')} value={t('Worked out for you, with a safety margin for traffic')} />
          <InfoRow label={t('You pay')} value={pickupMode === 'home' ? t('50% of the shared fare + your home pickup charge') : t('50% of the total fare')} strong />
          <InfoRow label={t('Payment')} value={user.paymentMethod === 'wallet' ? t('Splitt wallet') : t('Cash to the driver')} />
          <InfoRow label={t('Service fee')} value={t('None')} />
        </Card>
        <Muted>{pickupMode === 'home'
          ? t('Your driver comes to your door. Only your driver sees your address, never the other passenger.')
          : t('We choose the meeting point with live maps: a well-known place (mall, station, square) that you can both reach quickly and that is on the way to {dest}.', { dest: dest!.name })}</Muted>
        <Muted style={{ marginTop: 6 }}>{t('You can also share with someone going to a place up to 3 km from yours. If you are dropped off second, you pay a little extra for the extra distance; you always see it before you agree.')}</Muted>
        <Gap />
        {error ? <Banner tone="bad" title={t("Couldn't submit")}>{error}</Banner> : null}
        <Row>
          <Button style={{ flex: 1 }} variant="secondary" title={t('Edit')} onPress={() => setPhase('form')} disabled={busy} />
          <Button style={{ flex: 2 }} title={busy ? t('Finding your meeting point…') : repeat ? t('Save repeating ride') : t('Submit request')} onPress={submit} disabled={busy} />
        </Row>
      </Screen>
    );
  }

  return (
    <Screen>
      <H1>{t('Book a shared ride')}</H1>
      <Muted>{t('Book 12 hours to 7 days ahead. Choose where you are going and when you want to arrive.')}</Muted>
      <Gap />
      {error ? <Banner tone="bad" title={t("Couldn't submit")}>{error}</Banner> : null}

      {/* ---------- 1 · Where to? ---------- */}
      <Text style={st.step}>{t('Where to?')}</Text>
      {dest ? (
        <Selected icon="flag" title={dest.name} sub={dest.address} onChange={() => setDest(null)} />
      ) : (
        <>
          <PlaceSearch purpose="destination" placeholder={t('Search any university, office or place')} near={startPoint} onPick={setDest} />
          {popular.length ? (
            <>
              <Muted style={{ marginBottom: 6 }}>{t('Popular on Splitt')}</Muted>
              <View style={st.chips}>
                {popular.map((d) => (
                  <Pressable key={d.id} onPress={() => setDest(d)} accessibilityRole="button" accessibilityLabel={d.name} style={st.chip}>
                    <Text style={st.chipText} numberOfLines={1}>{d.name}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
        </>
      )}
      <Gap h={14} />

      {/* ---------- 2 · Where from? ---------- */}
      <Text style={st.step}>{t('Where from?')}</Text>
      {start && from ? (
        <Selected icon="pin" title={start.name} sub={start.kind === 'area' ? start.area.name : t('Area: {area}', { area: start.area.name })}
          onChange={() => { setFrom(null); setGpsNote(null); }} />
      ) : (
        <>
          <Pressable onPress={locateMe} disabled={locating} accessibilityRole="button" accessibilityLabel={t('Use my current location')} style={st.locate}>
            {locating ? <ActivityIndicator color={colors.primary} /> : <Icon name="pin" size={19} color={colors.primary} />}
            <Text style={st.locateText}>{t('Use my current location')}</Text>
          </Pressable>
          {gpsNote ? <Muted style={{ marginBottom: 8 }}>{gpsNote}</Muted> : null}
          <PlaceSearch purpose="pickup" placeholder={t('Or search your street, compound or landmark')} near={startPoint} onPick={pickFrom} />
          {start ? <Muted style={{ marginBottom: 6 }}>{t('Now: your home area, {area}.', { area: start.name })}</Muted> : null}
          <Pressable onPress={() => setShowAreas(!showAreas)} accessibilityRole="button" style={{ paddingVertical: 6 }}>
            <Text style={{ color: colors.primary, fontWeight: '600' }}>{showAreas ? t('Hide area list') : t('Or choose your area from a list')}</Text>
          </Pressable>
          {showAreas ? (
            <Chips value={start?.area.id ?? -1} onChange={(id) => {
              const a = meta.areas.find((x) => x.id === id)!;
              setFrom({ kind: 'area', name: a.name, area: { id: a.id, name: a.name } });
              setShowAreas(false);
            }} options={meta.areas.map((a) => ({ value: a.id, label: a.name }))} />
          ) : null}
        </>
      )}
      <Gap h={14} />

      {/* ---------- 3 · Pickup ---------- */}
      <Text style={st.step}>{t('How do you want to be picked up?')}</Text>
      <View style={st.pickRow}>
        <PickOption on={pickupMode === 'checkpoint'} icon="pin" title={t('Meeting point')} sub={t('Free · a public place near you')} onPress={() => setPickupMode('checkpoint')} />
        <PickOption on={pickupMode === 'home'} icon="home" title={t('At my home')}
          sub={t('From {min} · the driver comes to you', { min: egp(meta.homePickup?.minimum ?? 5) })} onPress={() => setPickupMode('home')} />
      </View>
      {pickupMode === 'home' ? (
        <View style={{ marginTop: 8 }}>
          {saved ? (
            <Chips value={useSavedHome ? 'saved' : 'here'} onChange={(v) => setUseSavedHome(v === 'saved')}
              options={[{ value: 'saved', label: t('My saved home') }, { value: 'here', label: t('The place above') }]} />
          ) : null}
          {homeSpot
            ? <Muted>{t('We pick you up at: {place}', { place: homeSpot.label })}</Muted>
            : <Banner tone="warn" title={t('Set your home location')}>{t('Use your current location or search your street under "Where from?".')}</Banner>}
          <Field label={t('Directions for the driver (optional)')} placeholder={t('Building, street, gate or floor')} value={homeNote} onChangeText={setHomeNote} maxLength={120} />
          <Muted>{t('You pay the extra distance the driver drives to your door (EGP {perKm}/km, rounded up to EGP 5, at least EGP 5). Only your driver sees your home, never the other passenger. You can switch until 1 hour before pickup.', { perKm: num(meta.homePickup?.perKm ?? 6) })}</Muted>
        </View>
      ) : null}
      <Gap h={14} />

      {/* ---------- 3 · When? ---------- */}
      <Text style={st.step}>{t('When?')}</Text>
      {!repeat ? (
        <Chips value={travelDate} onChange={(d) => { setDate(d); if (time && tooSoon(d, time)) setHour(null); }}
          options={meta.bookableDates.map((d, i) => ({ value: d, label: prettyDate(d), sub: dayHint(d, i) }))} />
      ) : null}
      <Toggle label={t('Repeat every week')} hint={t('For regular trips such as university or work. Each trip is posted automatically 2 days before.')}
        value={repeat} onChange={(v) => { setRepeat(v); if (v && days.length === 0) setDays([weekdayOf(travelDate)]); }} />
      {repeat ? (
        <Chips multi label={t('On these days')} value={days}
          onChange={(d) => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d])}
          options={WEEKDAYS.map((w, i) => ({ value: i, label: t(w) }))} />
      ) : null}

      <Text style={st.timeLabel}>{t('What time do you want to arrive?')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        {HOURS.map((h) => {
          // An hour is unavailable when even its :30 slot is less than 12 hours away (one-off bookings only).
          const off = !repeat && tooSoon(travelDate, `${String(h).padStart(2, '0')}:30`);
          const on = hour === h;
          return (
            <Pressable key={h} onPress={() => { setHour(h); if (!repeat && tooSoon(travelDate, `${String(h).padStart(2, '0')}:${minute}`)) setMinute('30'); }}
              disabled={off} accessibilityRole="button"
              accessibilityLabel={prettyTime(`${String(h).padStart(2, '0')}:00`)} accessibilityState={{ selected: on, disabled: off }}
              style={[st.hour, on && st.hourOn, off && { opacity: 0.3 }]}>
              <Text style={{ color: on ? '#fff' : colors.text, fontWeight: '700' }}>{num(h).padStart(2, num(0))}</Text>
            </Pressable>
          );
        })}
      </View>
      <Chips value={minute} onChange={(m) => { if (repeat || hour == null || !tooSoon(travelDate, `${String(hour).padStart(2, '0')}:${m}`)) setMinute(m); }}
        options={MINUTES.map((m) => ({ value: m, label: `:${num(Number(m)).padStart(2, num(0))}` }))} />
      {time ? <Badge tone="info" label={t('Arrive by {time}', { time: prettyTime(time) })} /> : null}
      <Muted style={{ marginTop: 6, marginBottom: 12 }}>
        {t('We work out your pickup time from this, with a safety margin for traffic. Rides must be booked at least {h} hours ahead.', { h: num(meta.bookingMinHoursAhead) })}
      </Muted>
      <Chips label={t('How flexible are you?')} value={flex} onChange={setFlex}
        options={[{ value: 0, label: t('Exact time') }, { value: 30, label: t('±30 min') }]} />
      {flex ? <Muted style={{ marginTop: -8, marginBottom: 12 }}>{t('You can share rides arriving up to {n} minutes before or after your time.', { n: num(flex) })}</Muted> : null}

      <Toggle label={t('Book the way back too')} hint={t('Same day, from your destination back to the meeting point near you.')} value={withReturn} onChange={setWithReturn} />
      {withReturn ? (
        <>
          <Text style={st.timeLabel}>{t('What time do you want to be back?')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
            {HOURS.map((h) => {
              const off = hour == null || h <= hour;
              const on = backHour === h;
              return (
                <Pressable key={h} onPress={() => setBackHour(h)} disabled={off} accessibilityRole="button"
                  accessibilityLabel={prettyTime(`${String(h).padStart(2, '0')}:00`)} accessibilityState={{ selected: on, disabled: off }}
                  style={[st.hour, on && st.hourOn, off && { opacity: 0.3 }]}>
                  <Text style={{ color: on ? '#fff' : colors.text, fontWeight: '700' }}>{num(h).padStart(2, num(0))}</Text>
                </Pressable>
              );
            })}
          </View>
          <Chips value={backMinute} onChange={setBackMinute} options={MINUTES.map((m) => ({ value: m, label: `:${num(Number(m)).padStart(2, num(0))}` }))} />
          {backTime ? <Badge tone="info" label={t('Back by {time}', { time: prettyTime(backTime) })} /> : <Muted>{hour == null ? t('Choose your arrival time first.') : t('At least 1 hour after you arrive.')}</Muted>}
          <Gap h={10} />
        </>
      ) : null}

      {user.gender === 'female' ? (
        <Toggle label={t('Women only')} hint={t('Only match me with another female passenger.')} value={womenOnly} onChange={setWomenOnly} />
      ) : null}

      {!ready ? <Muted style={{ marginBottom: 8 }}>{!dest ? t('Choose where you are going.') : !start ? t('Choose where you are coming from.') : !time ? t('Choose an arrival time.') : !backOk ? t('Choose when you want to be back.') : !homeOk ? t('Set your home location') : t('Choose at least one day.')}</Muted> : null}
      <Button title={t('Review booking')} disabled={!ready} onPress={() => setPhase('review')} />
    </Screen>
  );
}

/** A chosen place, shown as a compact row with a "Change" link. */
function PickOption({ on, icon, title, sub, onPress }: { on: boolean; icon: IconName; title: string; sub: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected: on }} style={[st.pick, on && st.pickOn]}>
      <Icon name={icon} size={22} color={on ? colors.primary : colors.muted} />
      <Text style={[st.pickTitle, on && { color: colors.primaryDark }]}>{title}</Text>
      <Text style={st.pickSub}>{sub}</Text>
    </Pressable>
  );
}

function Selected({ icon, title, sub, onChange }: { icon: IconName; title: string; sub?: string | null; onChange: () => void }) {
  return (
    <View style={st.selected}>
      <IconBubble name={icon} size={36} />
      <View style={{ flex: 1 }}>
        <Text style={st.selTitle} numberOfLines={2}>{title}</Text>
        {sub ? <Text style={st.selSub} numberOfLines={1}>{sub}</Text> : null}
      </View>
      <Pressable onPress={onChange} accessibilityRole="button" accessibilityLabel={t('Change {place}', { place: title })} hitSlop={8}>
        <Text style={st.change}>{t('Change')}</Text>
      </Pressable>
    </View>
  );
}

const st = StyleSheet.create({
  step: { fontSize: 18, fontWeight: '800', color: colors.text, marginBottom: 8 },
  timeLabel: { fontSize: 14, fontWeight: '700', color: colors.text, marginBottom: 7 },
  hour: { width: 52, paddingVertical: 8, borderRadius: 10, alignItems: 'center', borderWidth: 1.5, borderColor: colors.border, backgroundColor: '#fff' },
  hourOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderColor: colors.border, backgroundColor: '#fff', borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8, maxWidth: '100%' },
  chipText: { color: colors.text, fontWeight: '600' },
  locate: {
    flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.primarySoft,
    borderRadius: 12, paddingHorizontal: 12, minHeight: 50, marginBottom: 8,
  },
  locateIcon: { fontSize: 18, color: colors.primary, fontWeight: '700' },
  locateText: { color: colors.primaryDark, fontWeight: '700', fontSize: 15 },
  selected: {
    flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: colors.primarySoft,
    borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10,
  },
  selIcon: { fontSize: 16, color: colors.primary, fontWeight: '700' },
  selTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  selSub: { fontSize: 13, color: colors.muted, marginTop: 1 },
  change: { color: colors.primary, fontWeight: '700' },
  pickRow: { flexDirection: 'row', gap: 10 },
  pick: { flex: 1, borderWidth: 1.5, borderColor: colors.border, backgroundColor: '#fff', borderRadius: 14, padding: 12, gap: 4 },
  pickOn: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  pickTitle: { fontSize: 15, fontWeight: '800', color: colors.text },
  pickSub: { fontSize: 12.5, color: colors.muted, lineHeight: 17 },
});
