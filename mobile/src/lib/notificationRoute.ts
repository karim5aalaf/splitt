import { router } from 'expo-router';
import type { Role } from './types';

export type NotificationData = { type?: string; rideId?: number; requestId?: number; matchRequestId?: number; ticketId?: number };

/** Where a notification leads (shared by the notification list and push taps). */
export function routeForNotification(role: Role, data: NotificationData): Parameters<typeof router.push>[0] {
  // Help & support answers, and new messages for the team.
  if (data.ticketId) return (role === 'admin' ? '/admin/support' : { pathname: '/help' }) as never;
  // Licence and car: reminders and review results for drivers, new updates for admins.
  if (data.type === 'driver_change_new' && role === 'admin') return '/admin/people' as never;
  if (role === 'driver' && /^(license_|driver_change_)/.test(data.type ?? '')) return '/driver/vehicle' as never;
  // "Your password / phone number was changed": where to change it again.
  if (data.type === 'password_changed' || data.type === 'phone_changed') return { pathname: '/security' };
  if (data.rideId && role !== 'admin') return `/${role}/ride/${data.rideId}` as never;
  if (data.type === 'match_suggestion' && data.requestId) return { pathname: '/passenger/find', params: { requestId: String(data.requestId) } };
  if (data.matchRequestId && role === 'passenger') return '/passenger/requests';
  if (role === 'admin') return '/admin';
  return `/${role}/alerts` as never;
}
