import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useRef } from 'react';
import { Animated } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { DialogHost } from '../components/dialog';
import { EASE_OUT, motionOff, native } from '../components/motion';
import { colors } from '../components/ui';
import { setLanguageAnimator, t } from '../lib/i18n';
import { PushTapHandler, pushSupported } from '../lib/push';
import { SessionProvider, useSession } from '../lib/session';

/**
 * Language changes fade the app out, switch language and direction while hidden, then fade back in.
 * The navigator remounts on the new language (key={lang}) behind the fade, and each screen's own
 * entrance animation (Screen → FadeIn) adds a gentle lift as it reappears.
 */
function useLanguageFade() {
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    setLanguageAnimator((apply) => {
      if (motionOff()) return apply();
      Animated.timing(v, { toValue: 0, duration: 160, easing: EASE_OUT, useNativeDriver: native }).start(() => {
        apply();
        // Let the new language render one frame before revealing it.
        requestAnimationFrame(() => Animated.timing(v, { toValue: 1, duration: 340, easing: EASE_OUT, useNativeDriver: native }).start());
      });
    });
    return () => setLanguageAnimator(null);
  }, [v]);
  // Opacity only: a transform here would leave the browser compositing a stale, shifted layer
  // when the page direction flips between left-to-right and right-to-left.
  return { opacity: v };
}

function RootStack() {
  // Remounting on language change re-renders every screen with the new language.
  const { lang, user } = useSession();
  const fade = useLanguageFade();
  return (
    <Animated.View style={[{ flex: 1, backgroundColor: colors.bg }, fade]}>
      {pushSupported ? <PushTapHandler role={user?.role ?? null} /> : null}
      <Stack
        key={lang}
        screenOptions={{
          headerShadowVisible: false,
          headerStyle: { backgroundColor: colors.bg },
          headerTintColor: colors.primary,
          headerTitleStyle: { fontWeight: '800', color: colors.text },
          contentStyle: { backgroundColor: colors.bg },
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="welcome" options={{ headerShown: false, animation: 'fade' }} />
        <Stack.Screen name="login" options={{ title: t('Sign in') }} />
        <Stack.Screen name="register" options={{ title: t('Create account') }} />
        <Stack.Screen name="forgot-password" options={{ title: t('Reset password') }} />
        <Stack.Screen name="terms" options={{ title: t('Terms and Conditions') }} />
        <Stack.Screen name="legal/[doc]" options={{ title: t('Legal') }} />
        <Stack.Screen name="share/[token]" options={{ title: t('Shared trip') }} />
        <Stack.Screen name="help" options={{ title: t('Help & support') }} />
        <Stack.Screen name="delete-account" options={{ title: t('Delete account') }} />
        <Stack.Screen name="passenger" options={{ headerShown: false, animation: 'fade' }} />
        <Stack.Screen name="driver" options={{ headerShown: false, animation: 'fade' }} />
        <Stack.Screen name="admin" options={{ headerShown: false, animation: 'fade' }} />
      </Stack>
    </Animated.View>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider style={{ backgroundColor: colors.bg }}>
      <SessionProvider>
        <StatusBar style="dark" />
        <RootStack />
        <DialogHost />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
