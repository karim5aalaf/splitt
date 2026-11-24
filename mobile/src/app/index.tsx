import { Redirect } from 'expo-router';
import React from 'react';
import { Loading, Screen } from '../components/ui';
import { useSession } from '../lib/session';

/** Entry point: sends each role to its own experience. */
export default function Index() {
  const { status, user } = useSession();
  if (status === 'loading') return <Screen><Loading /></Screen>;
  if (status === 'signedOut' || !user) return <Redirect href="/welcome" />;
  return <Redirect href={`/${user.role}`} />;
}
