import { useFocusEffect } from 'expo-router';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, errorMessage, kv, setAuthToken, setLegalRequiredHandler, setUnauthorizedHandler, tokenStore } from './api';
import { applyLanguage, type Lang, withLanguageTransition } from './i18n';
import { registerForPush, unregisterPush } from './push';
import type { Meta, Profile } from './types';

const LANG_KEY = 'splitt.lang';

interface Session {
  status: 'loading' | 'signedOut' | 'signedIn';
  user: Profile | null;
  meta: Meta | null;
  unread: number;
  lang: Lang;
  signIn: (token: string, user: Profile) => Promise<void>;
  signOut: () => Promise<void>;
  refreshUser: () => Promise<void>;
  refreshMeta: () => Promise<void>;
  refreshUnread: () => Promise<void>;
  /** Returns true when a native app must be restarted to flip the layout direction. */
  setLanguage: (lang: Lang) => Promise<boolean>;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Session['status']>('loading');
  const [user, setUser] = useState<Profile | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [unread, setUnread] = useState(0);
  const [lang, setLang] = useState<Lang>('en');

  const switchLang = useCallback((l: Lang) => {
    const restart = applyLanguage(l);
    setLang(l);
    return restart;
  }, []);

  const refreshMeta = useCallback(async () => {
    try { setMeta(await api.get<Meta>('/meta')); } catch { /* shown by screens that need it */ }
  }, []);

  const signOut = useCallback(async () => {
    await unregisterPush(); // while the session token is still set
    await tokenStore.clear();
    setAuthToken(null);
    setUser(null);
    setUnread(0);
    setStatus('signedOut');
  }, []);

  const refreshUser = useCallback(async () => {
    setUser(await api.get<Profile>('/me'));
  }, []);

  const refreshUnread = useCallback(async () => {
    try {
      const r = await api.get<{ unread: number }>('/notifications', { unread: 'true' });
      setUnread(r.unread);
    } catch { /* offline: keep last value */ }
  }, []);

  const signIn = useCallback(async (token: string, u: Profile) => {
    await tokenStore.set(token);
    setAuthToken(token);
    // The account's language wins over the device setting.
    if (u.language && u.language !== lang) {
      await kv.set(LANG_KEY, u.language);
      switchLang(u.language);
    }
    setUser(u);
    setStatus('signedIn');
    void registerForPush();
  }, [lang, switchLang]);

  const setLanguage = useCallback(async (l: Lang) => {
    await kv.set(LANG_KEY, l);
    if (user) void api.patch<Profile>('/me', { language: l }).then(setUser).catch(() => { /* applied locally anyway */ });
    // Switch behind a short fade (see withLanguageTransition); the account is updated in the background.
    return new Promise<boolean>((resolve) => withLanguageTransition(() => resolve(switchLang(l))));
  }, [user, switchLang]);

  useEffect(() => {
    setUnauthorizedHandler(() => { void signOut(); });
    setLegalRequiredHandler(() => { void api.get<Profile>('/me').then(setUser).catch(() => {}); });
    (async () => {
      const saved = (await kv.get(LANG_KEY)) as Lang | null;
      if (saved === 'ar' || saved === 'en') switchLang(saved);
      await refreshMeta();
      const token = await tokenStore.get();
      if (!token) return setStatus('signedOut');
      setAuthToken(token);
      try {
        const me = await api.get<Profile>('/me');
        if (me.language && me.language !== saved) {
          await kv.set(LANG_KEY, me.language);
          switchLang(me.language);
        }
        setUser(me);
        setStatus('signedIn');
        void registerForPush(); // the push token can change between app starts
      } catch (e) {
        console.warn(errorMessage(e));
        await signOut();
      }
    })();
  }, [refreshMeta, signOut, switchLang]);

  // Poll for new notifications while signed in (push is an additional channel when configured).
  useEffect(() => {
    if (status !== 'signedIn') return;
    void refreshUnread();
    const h = setInterval(() => { void refreshUnread(); }, 15000);
    return () => clearInterval(h);
  }, [status, refreshUnread]);

  return (
    <Ctx.Provider value={{ status, user, meta, unread, lang, signIn, signOut, refreshUser, refreshMeta, refreshUnread, setLanguage }}>
      {children}
    </Ctx.Provider>
  );
}

export function useSession() {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession must be used inside SessionProvider');
  return s;
}

/** Loads data when the screen gains focus; exposes reload for pull-to-refresh and after actions. */
export function useLoader<T>(load: () => Promise<T>, deps: unknown[] = [], { requireAuth = true } = {}) {
  const { status } = useSession();
  const ready = !requireAuth || status === 'signedIn';
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await loadRef.current());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // Wait until the stored session is restored, so deep links and page reloads load with a token.
  useFocusEffect(useCallback(() => { if (ready) void reload(); }, [reload, ready, ...deps])); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, error, loading, reload, setData };
}
