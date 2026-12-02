import { getLang, locale, t } from './i18n';
import type { Gender, Reputation, RideStatus } from './types';

const TZ = 'Africa/Cairo';

export function egp(n: number | null | undefined) {
  if (n == null) return '—';
  const s = n.toLocaleString(locale(), { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
  return getLang() === 'ar' ? `${s} ج.م` : `EGP ${s}`;
}

export function prettyDate(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export function prettyTime(hhmm: string) {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(2026, 0, 1, h, m)).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' });
}

/** Cairo wall-clock time of an ISO instant, e.g. "8:50 AM". */
export function cairoTime(iso: string) {
  return new Date(iso).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ });
}

export function cairoDateTime(iso: string) {
  return new Date(iso).toLocaleString(locale(), { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' });
}

/** Today's date in Cairo, YYYY-MM-DD. */
export function cairoToday() {
  return new Date().toLocaleDateString('en-CA', { timeZone: TZ });
}

/** A date with the year, e.g. "31 January 2030". */
export function longDate(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Driving licence: still valid, ending within 14 days (the server reminds then too), or expired. */
export function licenseState(expiry: string): { state: 'valid' | 'soon' | 'expired'; days: number } {
  const [y, m, d] = expiry.split('-').map(Number);
  const [ty, tm, td] = cairoToday().split('-').map(Number);
  const days = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
  return { state: days < 0 ? 'expired' : days <= 14 ? 'soon' : 'valid', days };
}

export function timeAgo(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return t('just now');
  if (s < 3600) return t('{n} min ago', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} h ago', { n: Math.floor(s / 3600) });
  return new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
}

export const genderLabel = (g: Gender) => (g === 'female' ? t('Female') : t('Male'));
export const seatLabel = (s: 'front' | 'rear') => (s === 'front' ? t('Front seat') : t('Rear seat'));
export const num = (n: number) => n.toLocaleString(locale());

/** "★ 4.8 · 96% reliable" — or "New" for people without history. */
export function reputationText(r?: Reputation | null) {
  if (!r) return '';
  const parts: string[] = [];
  if (r.rating != null) parts.push(`★ ${num(r.rating)} (${num(r.ratingCount)})`);
  if (r.reliability != null) parts.push(t('{p}% reliable', { p: num(r.reliability) }));
  return parts.length ? parts.join(' · ') : t('New member');
}

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'neutral';

// Labels are English keys; render them with t().
export const RIDE_STATUS: Record<RideStatus, { label: string; tone: Tone }> = {
  awaiting_driver: { label: 'Finding a driver', tone: 'warn' },
  driver_assigned: { label: 'Confirmed', tone: 'good' },
  driver_arrived: { label: 'Driver has arrived', tone: 'info' },
  in_progress: { label: 'On the way', tone: 'info' },
  completed: { label: 'Completed', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'bad' },
  expired: { label: 'Expired', tone: 'bad' },
};

export const REQUEST_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: 'Looking for a partner', tone: 'warn' },
  matched: { label: 'Matched', tone: 'good' },
  completed: { label: 'Completed', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'bad' },
  expired: { label: 'Expired', tone: 'bad' },
  pending: { label: 'Waiting for reply', tone: 'warn' },
  accepted: { label: 'Accepted', tone: 'good' },
  rejected: { label: 'Declined', tone: 'bad' },
  superseded: { label: 'Closed', tone: 'neutral' },
  approved: { label: 'Verified', tone: 'good' },
};

export const DOC_LABELS: Record<string, string> = {
  national_id_front: 'National ID — front',
  national_id_back: 'National ID — back',
  driver_license: 'Driving license',
  vehicle_license: 'Vehicle license',
  selfie: 'Selfie',
};

/** Weekday names, 0 = Sunday. */
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
