import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { api, kv } from './api';
import type { Role } from './types';

/**
 * Push notifications (iOS / Android). They need:
 *  - a development or store build (Expo Go has no remote push since SDK 53),
 *  - an EAS project id (`npx eas-cli@latest init` adds it to app.json),
 *  - FCM credentials for Android and an APNs key for iOS (set up during `eas build`),
 *  - PUSH_ENABLED=true on the server.
 * Until then everything here quietly does nothing and the app keeps polling for notifications.
 */
const PUSH_TOKEN_KEY = 'splitt.pushToken';
export const pushSupported = Platform.OS === 'ios' || Platform.OS === 'android';

if (pushSupported) {
  // Show notifications while the app is open, too.
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldPlaySound: true, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }),
  });
}

/** Asks permission (once), gets this device's Expo push token and links it to the signed-in user. */
export async function registerForPush(): Promise<string | null> {
  if (!pushSupported) return null;
  try {
    if (Platform.OS === 'android') {
      // Android 13+ only shows the permission prompt once a channel exists.
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Splitt',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
      });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return null;
    const projectId = Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId;
    if (!projectId) {
      console.warn('Push notifications: no EAS project id yet (run `npx eas-cli@latest init`).');
      return null;
    }
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    await api.post('/me/push-token', { token });
    await kv.set(PUSH_TOKEN_KEY, token);
    return token;
  } catch (e) {
    console.warn('Push notifications not available:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** On sign-out: this phone stops receiving the account's notifications. */
export async function unregisterPush() {
  if (!pushSupported) return;
  const token = await kv.get(PUSH_TOKEN_KEY);
  if (!token) return;
  // Forget it locally first: if the session already expired, the call below fails with 401,
  // which signs out again — and must not loop.
  await kv.remove(PUSH_TOKEN_KEY);
  try { await api.post('/me/push-token/remove', { token }); } catch { /* signed out anyway */ }
}

type NotificationData = { type?: string; rideId?: number; requestId?: number; matchRequestId?: number };

/** Where a notification leads (shared by the notification list and push taps). */
export function routeForNotification(role: Role, data: NotificationData): Parameters<typeof router.push>[0] {
  if (data.rideId && role !== 'admin') return `/${role}/ride/${data.rideId}` as never;
  if (data.type === 'match_suggestion' && data.requestId) return { pathname: '/passenger/find', params: { requestId: String(data.requestId) } };
  if (data.matchRequestId && role === 'passenger') return '/passenger/requests';
  if (role === 'admin') return '/admin';
  return `/${role}/alerts` as never;
}

let lastHandled: string | null = null;

/**
 * Opens the right screen when the user taps a push notification (also when the tap launched
 * the app). Render <PushTapHandler /> only where pushSupported is true.
 */
export function PushTapHandler({ role }: { role: Role | null }) {
  const response = Notifications.useLastNotificationResponse();
  useEffect(() => {
    const id = response?.notification.request.identifier;
    if (!role || !response || !id || id === lastHandled) return;
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    lastHandled = id;
    const data = (response.notification.request.content.data ?? {}) as NotificationData;
    router.push(routeForNotification(role, data));
  }, [role, response]);
  return null;
}
