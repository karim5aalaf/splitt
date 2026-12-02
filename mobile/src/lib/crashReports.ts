import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { API_URL, ApiError, getAuthToken } from './api';

/**
 * Crash and error reports: when the app hits an unexpected error, the message, where it happened
 * and the app version are sent to the Splitt server, which keeps them for the admin and alerts the
 * team (ALERT_WEBHOOK_URL). No personal details are sent, only the account number via sign-in.
 * Server answers (ApiError) are not reported: the server already knows about those.
 */
let screen = '';
const recent = new Map<string, number>();

/** The screen the person is on (set by the root layout), so a report says where it happened. */
export const setCrashScreen = (path: string) => { screen = path; };

export function reportAppError(error: unknown, { fatal = false } = {}) {
  try {
    if (error instanceof ApiError) return;
    const e = error instanceof Error ? error : new Error(String(error ?? 'Unknown error'));
    const message = (e.message || 'Unknown error').slice(0, 500);
    // The same problem at most once a minute (a broken screen can throw on every render).
    const now = Date.now();
    if ((recent.get(message) ?? 0) > now - 60_000) return;
    recent.set(message, now);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    void fetch(`${API_URL}/app-errors`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message,
        stack: e.stack?.slice(0, 4000),
        screen: screen || undefined,
        platform: Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web',
        appVersion: Constants.expoConfig?.version,
        fatal,
      }),
    }).catch(() => { /* offline: nothing more to do */ });
  } catch { /* reporting must never break the app */ }
}

let installed = false;
/** Catches errors nothing else handled: uncaught errors and failed promises. */
export function installCrashReporting() {
  if (installed) return;
  installed = true;
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined') return;
    window.addEventListener('error', (ev) => reportAppError(ev.error ?? ev.message));
    window.addEventListener('unhandledrejection', (ev) => reportAppError(ev.reason));
    return;
  }
  type Handler = (error: unknown, isFatal?: boolean) => void;
  const errorUtils = (globalThis as { ErrorUtils?: { getGlobalHandler: () => Handler; setGlobalHandler: (h: Handler) => void } }).ErrorUtils;
  if (!errorUtils) return;
  const previous = errorUtils.getGlobalHandler();
  errorUtils.setGlobalHandler((error, isFatal) => {
    reportAppError(error, { fatal: !!isFatal });
    previous?.(error, isFatal);
  });
}
