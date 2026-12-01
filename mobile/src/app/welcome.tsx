import { Redirect, router } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { IconName } from '../components/Icon';
import { LogoMark } from '../components/Logo';
import { FadeIn } from '../components/motion';
import { LanguagePicker } from '../components/shared-screens';
import { Button, Card, colors, Gap, IconBubble, Muted, Screen } from '../components/ui';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';

const STEPS: { icon: IconName; text: string }[] = [
  { icon: 'calendar', text: 'Book 12 hours to 7 days ahead' },
  { icon: 'users', text: 'Match with a passenger going to the same place' },
  { icon: 'pin', text: 'Meet at a point near you, or get picked up at home' },
  { icon: 'cash', text: 'Each of you pays exactly half' },
];

export default function Welcome() {
  const { status } = useSession();
  if (status === 'signedIn') return <Redirect href="/" />;
  return (
    <Screen>
      <View style={{ alignItems: 'center', paddingTop: 8 }}><LanguagePicker /></View>
      <FadeIn style={st.hero}>
        <LogoMark size={84} />
        <Text style={st.logo}>Splitt</Text>
        <Text style={st.ar}>سبليت</Text>
        <Text style={st.tag}>{t('Share the ride. Pay half.')}</Text>
        <Muted style={{ textAlign: 'center', marginTop: 8, maxWidth: 360 }}>
          {t('Two passengers, one destination, one fixed meeting point. Book ahead and split the fare 50/50.')}
        </Muted>
      </FadeIn>
      <Card style={{ paddingVertical: 8 }}>
        {STEPS.map((step, i) => (
          <FadeIn key={step.icon} delay={120 + i * 70}>
            <View style={[st.step, i > 0 && st.stepLine]}>
              <IconBubble name={step.icon} size={38} tint={i === 3 ? '#B45309' : colors.primary} bg={i === 3 ? colors.accentSoft : colors.primarySoft} />
              <Text style={st.stepText}>{t(step.text)}</Text>
            </View>
          </FadeIn>
        ))}
      </Card>
      <FadeIn delay={420}>
        <Gap h={6} />
        <Button icon="user" title={t("I'm a passenger")} onPress={() => router.push({ pathname: '/register', params: { role: 'passenger' } })} />
        <Gap h={10} />
        <Button icon="car" variant="secondary" title={t("I'm a driver")} onPress={() => router.push({ pathname: '/register', params: { role: 'driver' } })} />
        <Gap h={6} />
        <Button variant="ghost" title={t('I already have an account — Sign in')} onPress={() => router.push('/login')} />
      </FadeIn>
    </Screen>
  );
}

const st = StyleSheet.create({
  hero: { alignItems: 'center', paddingTop: 12, paddingBottom: 26 },
  logo: { fontSize: 42, fontWeight: '900', color: colors.text, letterSpacing: -1.2, marginTop: 16 },
  ar: { fontSize: 20, color: colors.accent, fontWeight: '800', marginTop: -4 },
  tag: { fontSize: 20, fontWeight: '800', color: colors.primary, marginTop: 14, textAlign: 'center' },
  step: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11 },
  stepLine: { borderTopWidth: 1, borderTopColor: colors.line },
  stepText: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text, lineHeight: 21 },
});
