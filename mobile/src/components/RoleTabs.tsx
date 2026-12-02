import { Redirect, Stack } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import React from 'react';
import { colors, TabIcon } from './ui';
import type { IconName } from './Icon';
import { locale, t } from '../lib/i18n';
import { LegalUpdateScreen } from './legal';
import { useSession } from '../lib/session';
import type { Role } from '../lib/types';

export interface TabDef { name: string; title: string; icon: IconName; badge?: 'unread' }

/**
 * Redirects away from a role's section when signed out or signed in with another role.
 * While the session is restoring, the navigator stays mounted so deep links keep their route.
 */
function useRoleRedirect(role: Role) {
  const { status, user } = useSession();
  if (status === 'signedOut') return <Redirect href="/welcome" />;
  if (user && user.role !== role) return <Redirect href={`/${user.role}`} />;
  return null;
}

const headerOptions = {
  headerStyle: { backgroundColor: colors.bg },
  headerShadowVisible: false,
  headerTitleAlign: 'left' as const,
  headerTitleStyle: { fontWeight: '800' as const, color: colors.text, fontSize: 20 },
};

/** Role section: a stack holding the tab bar plus detail screens (e.g. ride details). */
export function RoleStack({ role }: { role: Role }) {
  const { user } = useSession();
  const redirect = useRoleRedirect(role);
  if (redirect) return redirect;
  if (user && user.pendingLegal?.length) return <LegalUpdateScreen user={user} />;
  return (
    <Stack screenOptions={{ ...headerOptions, headerTintColor: colors.primary, contentStyle: { backgroundColor: colors.bg } }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="ride/[id]" options={{ title: t('Ride details') }} />
      {role === 'passenger' ? <Stack.Screen name="wallet" options={{ title: t('Wallet') }} /> : null}
      {role === 'driver' ? <Stack.Screen name="vehicle" options={{ title: t('Licence and car') }} /> : null}
    </Stack>
  );
}

/** Bottom tab bar for one role. Pass `guard` when the tabs are the role's top-level layout. */
export function RoleTabs({ role, tabs, guard }: { role: Role; tabs: TabDef[]; guard?: boolean }) {
  const { unread } = useSession();
  const redirect = useRoleRedirect(role);
  if (guard && redirect) return redirect;
  return (
    <Tabs
      screenOptions={{
        ...headerOptions,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.faint,
        tabBarStyle: { backgroundColor: colors.card, borderTopWidth: 0, height: 66, paddingTop: 6, paddingBottom: 8, boxShadow: '0 -4px 20px rgba(13, 40, 80, 0.07)' },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '700' },
        tabBarBadgeStyle: { backgroundColor: colors.accent, color: '#fff', fontWeight: '800', fontSize: 11 },
        sceneStyle: { backgroundColor: colors.bg },
        animation: 'fade',
      }}
    >
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: t(tab.title),
            tabBarIcon: ({ color, focused }) => <TabIcon name={tab.icon} color={color} focused={focused} />,
            tabBarBadge: tab.badge === 'unread' && unread > 0 ? unread.toLocaleString(locale()) : undefined,
          }}
        />
      ))}
    </Tabs>
  );
}
