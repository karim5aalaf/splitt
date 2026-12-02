import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { errorText, getLang } from './i18n';

/**
 * API base URL. Override with EXPO_PUBLIC_API_URL. Otherwise:
 *  - web: same host as the page, port 4000
 *  - Expo Go on a phone: the dev machine's LAN IP (from the Metro host), port 4000
 */
function resolveBaseUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL;
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  if (Platform.OS === 'web' && typeof window !== 'undefined') return `${window.location.protocol}//${window.location.hostname}:4000`;
  const host = Constants.expoConfig?.hostUri?.split(':')[0];
  if (host) return `http://${host}:4000`;
  return Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000';
}

export const API_URL = resolveBaseUrl();
/** Absolute URL for a server path such as /checkpoints/3/photo. */
export const assetUrl = (path: string) => `${API_URL}${path}`;

/** Small key-value store: SecureStore on devices, localStorage on the web. */
export const kv = {
  async get(key: string): Promise<string | null> {
    if (Platform.OS === 'web') {
      try { return window.localStorage.getItem(key); } catch { return null; }
    }
    return SecureStore.getItemAsync(key);
  },
  async set(key: string, value: string) {
    if (Platform.OS === 'web') {
      try { window.localStorage.setItem(key, value); } catch { /* private mode */ }
      return;
    }
    await SecureStore.setItemAsync(key, value);
  },
  async remove(key: string) {
    if (Platform.OS === 'web') {
      try { window.localStorage.removeItem(key); } catch { /* ignore */ }
      return;
    }
    await SecureStore.deleteItemAsync(key);
  },
};

const TOKEN_KEY = 'splitt.token';
export const tokenStore = {
  get: () => kv.get(TOKEN_KEY),
  set: (token: string) => kv.set(TOKEN_KEY, token),
  clear: () => kv.remove(TOKEN_KEY),
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
  /** For VALIDATION_ERROR: the first form field the server rejected (e.g. "email"). */
  get field(): string | null {
    const first = Array.isArray(this.details) ? (this.details[0] as { path?: unknown[] } | undefined) : undefined;
    return first?.path?.length ? String(first.path[0]) : null;
  }
}

let authToken: string | null = null;
let onUnauthorized: (() => void) | null = null;
export const setAuthToken = (t: string | null) => { authToken = t; };
/** The signed-in person's token (crash reports say which account had the problem). */
export const getAuthToken = () => authToken;
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };
let onLegalRequired: (() => void) | null = null;
/** Called when the server says updated legal documents must be accepted first. */
export const setLegalRequiredHandler = (fn: () => void) => { onLegalRequired = fn; };

type Query = Record<string, string | number | boolean | undefined | null>;

async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  const qs = query
    ? '?' + Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
    : '';
  // The app's language: place names come back in Arabic for Arabic users (also before sign-in).
  const headers: Record<string, string> = { 'Accept-Language': getLang() };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}${qs}`, { method, headers, body: payload });
  } catch {
    throw new ApiError(0, 'NETWORK', `Cannot reach the Splitt server at ${API_URL}. Check your connection.`);
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (res.status === 401 && authToken) onUnauthorized?.();
    if (res.status === 403 && data?.error?.code === 'LEGAL_ACCEPTANCE_REQUIRED') onLegalRequired?.();
    throw new ApiError(res.status, data?.error?.code ?? 'ERROR', data?.error?.message ?? `Request failed (${res.status}).`, data?.error?.details);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, query?: Query) => request<T>('GET', path, undefined, query),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
};

/** Admin: opens an uploaded identity document (authenticated download). Web only for now. */
export function openDocument(userId: number, docType: string): Promise<boolean> {
  return openAdminFile(`/admin/users/${userId}/documents/${docType}`);
}

/** Admin: opens any protected file the server sends (document photos). Web only for now. */
export async function openAdminFile(path: string): Promise<boolean> {
  if (Platform.OS !== 'web') return false;
  const res = await fetch(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${authToken}` } });
  if (!res.ok) throw new ApiError(res.status, 'DOC', 'Could not open the document.');
  window.open(URL.createObjectURL(await res.blob()), '_blank');
  return true;
}

/** User-facing error text, translated when we know the error code. */
export const errorMessage = (e: unknown) => {
  if (e instanceof ApiError) return errorText(e.code) ?? e.message;
  return e instanceof Error ? e.message : 'Something went wrong.';
};
