import type { Role } from './types';

/**
 * The web has no push notifications (the app checks for new ones while it is open), so the web
 * build uses this file instead of push.ts and never loads expo-notifications.
 */
export { routeForNotification } from './notificationRoute';
export const pushSupported = false;
export async function registerForPush(): Promise<string | null> { return null; }
export async function unregisterPush(): Promise<void> {}
export function PushTapHandler(_: { role: Role | null }) { return null; }
