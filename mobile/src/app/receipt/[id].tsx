import { Stack, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { Platform, Share, StyleSheet, Text, View } from 'react-native';
import { LogoMark } from '../../components/Logo';
import { Button, Card, colors, ErrorState, InfoRow, Loading, Muted, notifyUser, Row, Screen } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { cairoDateTime, egp, num, prettyDate, prettyTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useLoader } from '../../lib/session';
import type { Receipt } from '../../lib/types';

/** Each receipt line in the person's language. */
function lineLabel(l: Receipt['lines'][number]) {
  switch (l.key) {
    case 'half_fare': return t('Half of the shared fare');
    case 'full_fare': return t('Full fare (travelling alone)');
    case 'home_pickup': return t('Home pickup charge');
    case 'extra_dropoff': return t('Your extra drop-off distance');
    case 'late_fee': return t('Late fee (to the driver)');
    case 'service_fee': return t('Splitt service fee');
    case 'passenger_paid': return l.method === 'wallet' ? t('{name} paid in the app', { name: l.name ?? '' }) : t('{name} paid in cash', { name: l.name ?? '' });
    case 'no_show_fee': return t('No-show fee from {name}', { name: l.name ?? '' });
    case 'bonus': return t('Splitt bonus');
    case 'splitt_fee': return t('Splitt fixed fee');
    case 'late_comp_paid': return t('Paid to passengers: you were late');
    default: return l.key;
  }
}
const amount = (n: number) => (n < 0 ? `− ${egp(-n)}` : egp(n));

/** The same receipt as plain text, to send by WhatsApp, email or save in notes. */
function asText(r: Receipt) {
  const rows = [
    `Splitt · ${r.kind === 'driver' ? t('Trip statement') : t('Receipt')} ${r.number}`,
    `${t('Ride #{id}', { id: r.rideId })} · ${prettyDate(r.travelDate)}`,
    r.kind === 'passenger' ? `${r.pickup?.name ?? t('Home pickup')} → ${r.destination}` : '',
    `${t('Driver')}: ${r.driver.name} · ${r.driver.vehicle} · ${r.driver.plateNumber}`,
    '',
    ...r.lines.map((l) => `${lineLabel(l)}: ${amount(l.amount)}`),
    `${r.kind === 'driver' ? t('You keep') : t('Total paid')}: ${amount(r.total)}`,
    r.kind === 'passenger' ? `${t('Paid with')}: ${r.paymentMethod === 'wallet' ? t('Splitt wallet') : t('Cash to the driver')}` : '',
  ];
  return rows.filter((x, i) => x !== '' || i === 4).join('\n');
}

/** Receipt of a completed trip (passenger) or the trip statement (driver), to keep or share. */
export default function ReceiptScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: r, error, reload } = useLoader(() => api.get<Receipt>(`/rides/${id}/receipt`), [id]);
  if (error) return <Screen><ErrorState message={error} onRetry={reload} /></Screen>;
  if (!r) return <Screen><Loading /></Screen>;
  const driver = r.kind === 'driver';

  const share = async () => {
    if (Platform.OS === 'web') {
      window.print();
      return;
    }
    try { await Share.share({ message: asText(r) }); } catch (e) { notifyUser(t('Something went wrong'), errorMessage(e)); }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: driver ? t('Trip statement') : t('Receipt') }} />
      <Card style={st.paper}>
        <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>
            <Text style={st.kicker}>{driver ? t('Trip statement') : t('Receipt')}</Text>
            <Text style={st.number}>{r.number}</Text>
            <Muted>{r.completedAt ? cairoDateTime(r.completedAt) : prettyDate(r.travelDate)}</Muted>
          </View>
          <LogoMark size={44} />
        </Row>
        <View style={st.rule} />
        <InfoRow label={t('Ride')} value={t('Ride #{id}', { id: r.rideId })} />
        {!driver && r.passengerName ? <InfoRow label={t('Passenger')} value={r.passengerName} /> : null}
        {!driver && r.pickup ? <InfoRow label={t('From')} value={`${r.pickup.kind === 'home' ? t('Home pickup') : r.pickup.name ?? ''} · ${prettyTime(r.pickup.time)}`} /> : null}
        {!driver && r.destination ? <InfoRow label={t('To')} value={r.destination} /> : null}
        {driver && r.pickupTime ? <InfoRow label={t('First pickup')} value={`${prettyDate(r.travelDate)} · ${prettyTime(r.pickupTime)}`} /> : null}
        <InfoRow label={t('Driver')} value={r.driver.name} />
        <InfoRow label={t('Car')} value={`${r.driver.vehicle} · ${r.driver.plateNumber}`} />
        {r.distanceKm ? <InfoRow label={t('Distance')} value={t('{n} km', { n: num(r.distanceKm) })} /> : null}
        <View style={st.rule} />
        {r.lines.map((l, i) => <InfoRow key={`${l.key}-${i}`} label={lineLabel(l)} value={amount(l.amount)} />)}
        <View style={st.rule} />
        <Row style={{ justifyContent: 'space-between' }}>
          <Text style={st.totalLabel}>{driver ? t('You keep') : t('Total paid')}</Text>
          <Text style={st.total}>{amount(r.total)}</Text>
        </Row>
        {!driver ? <InfoRow label={t('Paid with')} value={r.paymentMethod === 'wallet' ? t('Splitt wallet') : t('Cash to the driver')} /> : null}
        {!driver && r.lateCompensation ? <Muted style={{ marginTop: 6 }}>{t('Also paid into your wallet because the driver was late: {amount}.', { amount: egp(r.lateCompensation) })}</Muted> : null}
        {driver && r.cashCollected ? <InfoRow label={t('Collected in cash')} value={egp(r.cashCollected)} /> : null}
        {driver && r.feeStatus === 'due' ? <Muted style={{ marginTop: 6 }}>{t('The Splitt fee is still due; pay it in cash to Splitt.')}</Muted> : null}
      </Card>
      <Button title={Platform.OS === 'web' ? t('Print or save as PDF') : t('Share receipt')} onPress={share} />
    </Screen>
  );
}

const st = StyleSheet.create({
  paper: { paddingVertical: 20 },
  kicker: { fontSize: 12.5, fontWeight: '800', color: colors.primary, textTransform: 'uppercase', letterSpacing: 0.6 },
  number: { fontSize: 18, fontWeight: '800', color: colors.text, marginVertical: 2 },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: 12 },
  totalLabel: { fontSize: 16, fontWeight: '800', color: colors.text },
  total: { fontSize: 22, fontWeight: '800', color: colors.primary },
});
