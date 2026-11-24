import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { colors } from '../components/ui';
import { t } from '../lib/i18n';
import { PushTapHandler, pushSupported } from '../lib/push';
import { SessionProvider, useSession } from '../lib/session';

function RootStack() {
  // Remounting on language change re-renders every screen with the new language.
  const { lang, user } = useSession();
  return (
    <>
    {pushSupported ? <PushTapHandler role={user?.role ?? null} /> : null}
    <Stack
      key={lang}
      screenOptions={{
        headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.bg },
        headerTintColor: colors.primary,
        contentStyle: { backgroundColor: colors.bg },
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="welcome" options={{ headerShown: false }} />
      <Stack.Screen name="login" options={{ title: t('Sign in') }} />
      <Stack.Screen name="register" options={{ title: t('Create account') }} />
      <Stack.Screen name="forgot-password" options={{ title: t('Reset password') }} />
      <Stack.Screen name="terms" options={{ title: t('Terms and Conditions') }} />
      <Stack.Screen name="legal/[doc]" options={{ title: t('Legal') }} />
      <Stack.Screen name="share/[token]" options={{ title: t('Shared trip') }} />
      <Stack.Screen name="passenger" options={{ headerShown: false }} />
      <Stack.Screen name="driver" options={{ headerShown: false }} />
      <Stack.Screen name="admin" options={{ headerShown: false }} />
    </Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <StatusBar style="dark" />
        <RootStack />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
