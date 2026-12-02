import { router } from 'expo-router';
import type { Role } from './types';

export type NotificationData = { type?: string; rideId?: number; requestId?: number; matchRequestId?: number };

/** Where a notification leads (shared by the notification list and push taps). */
export function routeForNotification(role: Role, data: NotificationData): Parameters<typeof router.push>[0] {
  if (data.rideId && role !== 'admin') return `/${role}/ride/${data.rideId}` as never;
  if (data.type === 'match_suggestion' && data.requestId) return { pathname: '/passenger/find', params: { requestId: String(data.requestId) } };
  if (data.matchRequestId && role === 'passenger') return '/passenger/requests';
  if (role === 'admin') return '/admin';
  return `/${role}/alerts` as never;
}
