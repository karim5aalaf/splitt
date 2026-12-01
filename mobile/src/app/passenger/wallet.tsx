import React, { useState } from 'react';
import { Text } from 'react-native';
import { Banner, Button, Card, Chips, colors, ErrorState, Field, InfoRow, Loading, Muted, notifyUser, Row, Screen, SectionTitle } from '../../components/ui';
import { api } from '../../lib/api';
import { cairoDateTime, egp } from '../../lib/format';
import { t } from '../../lib/i18n';
import { useLoader, useSession } from '../../lib/session';
import type { Wallet } from '../../lib/types';

const AMOUNTS = [50, 100, 200, 500];

export default function WalletScreen() {
  const { refreshUser } = useSession();
  const { data: w, error, loading, reload } = useLoader(() => api.get<Wallet>('/wallet'));
  const [amount, setAmount] = useState('100');
  if (error) return <Screen><ErrorState message={error} onRetry={reload} /></Screen>;
  if (!w) return <Screen><Loading /></Screen>;

  const setMethod = async (m: 'cash' | 'wallet') => {
    await api.patch('/me', { paymentMethod: m });
    await Promise.all([reload(), refreshUser()]);
  };

  const topUp = async () => {
    const r = await api.post<{ status: string; checkoutUrl: string | null }>('/wallet/topups', { amount: Number(amount) });
    if (r.status === 'succeeded') notifyUser(t('Wallet topped up'), t('{amount} was added to your wallet.', { amount: egp(Number(amount)) }));
    await Promise.all([reload(), refreshUser()]);
  };

  return (
    <Screen refreshing={loading} onRefresh={reload}>
      <Card>
        <Muted>{t('Wallet balance')}</Muted>
        <Text style={{ fontSize: 34, fontWeight: '800', color: w.balance < 0 ? colors.danger : colors.primary }}>{egp(w.balance)}</Text>
        {w.balance < 0 ? <Muted style={{ color: colors.danger }}>{t('You owe this amount. Top up to settle it before your next booking.')}</Muted> : null}
      </Card>

      {w.provider === 'disabled' ? (
        // Cash-only launch: no wallet, no online top-ups.
        <Card>
          <SectionTitle>{t('How do you pay for rides?')}</SectionTitle>
          <Muted>{t('You pay your 50% share to the driver in cash at the end of the trip. Online payments are coming soon.')}</Muted>
          {w.balance < 0 ? <Muted style={{ marginTop: 6, color: colors.danger }}>{t('To settle what you owe, contact Splitt support and pay in cash.')}</Muted> : null}
        </Card>
      ) : (
        <>
          <Card>
            <SectionTitle>{t('How do you want to pay for rides?')}</SectionTitle>
            <Chips value={w.paymentMethod} onChange={setMethod}
              options={[{ value: 'cash', label: t('Cash to driver') }, { value: 'wallet', label: t('Splitt wallet') }]} />
            <Muted>
              {w.paymentMethod === 'wallet'
                ? t('Your 50% share is reserved when you are matched, refunded if the ride is cancelled, and paid when the trip ends.')
                : t('You pay your 50% share to the driver in cash at the end of the trip.')}
            </Muted>
          </Card>

          <Card>
            <SectionTitle>{t('Top up')}</SectionTitle>
            {w.sandbox ? <Banner tone="warn" title={t('Test mode')}>{t('Payments are simulated — no real card is charged. A real payment gateway (e.g. Paymob or Fawry) plugs in here for launch.')}</Banner> : null}
            <Chips value={Number(amount)} onChange={(n) => setAmount(String(n))} options={AMOUNTS.map((a) => ({ value: a, label: egp(a) }))} />
            <Field label={t('Amount (EGP)')} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
            <Button title={t('Top up {amount}', { amount: egp(Number(amount) || 0) })} disabled={!(Number(amount) > 0)} onPress={topUp} />
          </Card>
        </>
      )}

      <SectionTitle>{t('Activity')}</SectionTitle>
      {w.transactions.length === 0 ? <Muted>{t('No wallet activity yet.')}</Muted> : null}
      {w.transactions.map((x) => (
        <Card key={x.id}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Text style={{ fontWeight: '700', color: colors.text, flex: 1 }}>{t(x.label)}</Text>
            {x.paidFromReservation != null
              ? <Text style={{ fontWeight: '800', color: colors.muted }}>{egp(x.paidFromReservation)}</Text>
              : <Text style={{ fontWeight: '800', color: x.amount < 0 ? colors.danger : colors.good }}>{x.amount > 0 ? '+' : ''}{egp(x.amount)}</Text>}
          </Row>
          {x.paidFromReservation != null ? <Muted>{t('Paid from the amount reserved when you were matched; your balance does not change.')}</Muted> : null}
          <InfoRow label={cairoDateTime(x.createdAt)} value={x.rideId ? t('Ride #{id}', { id: x.rideId }) : ''} />
        </Card>
      ))}
    </Screen>
  );
}
