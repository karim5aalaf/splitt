import { Redirect, router } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { LanguagePicker } from '../components/shared-screens';
import { Button, Card, colors, Gap, Muted, Screen } from '../components/ui';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';

export default function Welcome() {
  const { status } = useSession();
  if (status === 'signedIn') return <Redirect href="/" />;
  return (
    <Screen>
      <View style={{ alignItems: 'center', paddingTop: 8 }}><LanguagePicker /></View>
      <View style={st.hero}>
        <Text style={st.logo}>Splitt</Text>
        <Text style={st.ar}>سبليت</Text>
        <Text style={st.tag}>{t('Share the ride. Pay half.')}</Text>
        <Muted style={{ textAlign: 'center', marginTop: 8 }}>
          {t('Two passengers, one destination, one fixed meeting point. Book the day before and split the fare 50/50.')}
        </Muted>
      </View>
      <Card>
        <Text style={st.step}>{t("1 · Book tomorrow's trip today")}</Text>
        <Text style={st.step}>{t('2 · Match with a passenger going to the same place')}</Text>
        <Text style={st.step}>{t('3 · Meet at a fixed checkpoint near you')}</Text>
        <Text style={st.step}>{t('4 · Each of you pays exactly half')}</Text>
      </Card>
      <Gap />
      <Button title={t("I'm a passenger")} onPress={() => router.push({ pathname: '/register', params: { role: 'passenger' } })} />
      <Gap h={10} />
      <Button variant="secondary" title={t("I'm a driver")} onPress={() => router.push({ pathname: '/register', params: { role: 'driver' } })} />
      <Gap h={10} />
      <Button variant="ghost" title={t('I already have an account — Sign in')} onPress={() => router.push('/login')} />
    </Screen>
  );
}

const st = StyleSheet.create({
  hero: { alignItems: 'center', paddingTop: 24, paddingBottom: 24 },
  logo: { fontSize: 44, fontWeight: '900', color: colors.primary, letterSpacing: -1 },
  ar: { fontSize: 22, color: colors.accent, fontWeight: '700', marginTop: -2 },
  tag: { fontSize: 18, fontWeight: '700', color: colors.text, marginTop: 14 },
  step: { fontSize: 15, color: colors.text, paddingVertical: 5 },
});
