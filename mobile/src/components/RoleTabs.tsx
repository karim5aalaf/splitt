import { Redirect, Stack } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import React from 'react';
import { colors, TabGlyph } from './ui';
import { t } from '../lib/i18n';
import { LegalUpdateScreen } from './legal';
import { useSession } from '../lib/session';
import type { Role } from '../lib/types';

export interface TabDef { name: string; title: string; glyph: string; badge?: 'unread' }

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
  headerTitleStyle: { fontWeight: '800' as const, color: colors.text },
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
        tabBarInactiveTintColor: '#7A8984',
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: t(tab.title),
            tabBarIcon: ({ color }) => <TabGlyph glyph={tab.glyph} color={color} />,
            tabBarBadge: tab.badge === 'unread' && unread > 0 ? unread : undefined,
          }}
        />
      ))}
    </Tabs>
  );
}
