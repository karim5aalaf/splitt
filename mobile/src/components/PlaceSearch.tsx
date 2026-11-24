import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Icon } from './Icon';
import { api, errorMessage } from '../lib/api';
import { getLang, isRTL, t } from '../lib/i18n';
import { colors } from './ui';

/** One suggestion from GET /places/search. */
interface Suggestion {
  title: string;
  subtitle?: string;
  source: string;
  placeId?: string; // map place (Google / OpenStreetMap)
  destinationId?: number; // a Splitt destination
  areaId?: number; // a Splitt service area (pickup search)
  lat?: number;
  lng?: number;
}

export interface PickedDestination { id: number; name: string; address?: string | null; lat: number; lng: number }
export interface PickedPickup { name: string; address?: string | null; lat: number; lng: number; area: { id: number; name: string } }

type Props<P extends 'destination' | 'pickup'> = {
  purpose: P;
  placeholder: string;
  /** Biases suggestions toward this point (e.g. the user's area). */
  near?: { lat: number; lng: number } | null;
  onPick?: (value: P extends 'destination' ? PickedDestination : PickedPickup) => void;
  /** Admin use: receive the raw map suggestion (with its placeId) instead of resolving it. Splitt's own entries are hidden. */
  onPickMapPlace?: (s: { placeId: string; title: string; subtitle?: string }) => void | Promise<void>;
  autoFocus?: boolean;
};

/**
 * "Where to?" style search box: type a few letters, pick a suggestion. Splitt's popular places
 * come first, then any place in Egypt from the map service (Google Maps or OpenStreetMap).
 */
export function PlaceSearch<P extends 'destination' | 'pickup'>({ purpose, placeholder, near, onPick, onPickMapPlace, autoFocus }: Props<P>) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Suggestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const text = q.trim();
    setError(null);
    if (text.length < 2) { setResults([]); setBusy(false); return; }
    const mine = ++seq.current;
    setBusy(true);
    // Wait until the user pauses typing, so we don't search (or pay) for every letter.
    const timer = setTimeout(async () => {
      try {
        const r = await api.get<{ results: Suggestion[] }>('/places/search', {
          q: text, purpose, lang: getLang(), ...(near ? { lat: near.lat, lng: near.lng } : {}),
        });
        if (mine === seq.current) setResults(onPickMapPlace ? r.results.filter((s) => s.placeId) : r.results);
      } catch (e) {
        if (mine === seq.current) { setResults([]); setError(errorMessage(e)); }
      } finally {
        if (mine === seq.current) setBusy(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [q, purpose, near?.lat, near?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = async (s: Suggestion) => {
    setError(null);
    const key = s.placeId ?? `${s.destinationId ?? s.areaId}`;
    setChoosing(key);
    try {
      if (onPickMapPlace) {
        await onPickMapPlace({ placeId: s.placeId!, title: s.title, subtitle: s.subtitle });
        setQ('');
        setResults([]);
        return;
      }
      let value: PickedDestination | PickedPickup;
      if (s.destinationId != null) {
        value = { id: s.destinationId, name: s.title, address: s.subtitle, lat: s.lat!, lng: s.lng! };
      } else if (s.areaId != null) {
        value = { name: s.title, address: s.subtitle, lat: s.lat!, lng: s.lng!, area: { id: s.areaId, name: s.title } };
      } else {
        const r = await api.get<{ destination?: PickedDestination; pickup?: PickedPickup }>(
          `/places/${encodeURIComponent(s.placeId!)}`, { purpose, lang: getLang() });
        value = (purpose === 'destination' ? r.destination : r.pickup)!;
      }
      setQ('');
      setResults([]);
      onPick?.(value as never);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setChoosing(null);
    }
  };

  const text = q.trim();
  return (
    <View style={{ marginBottom: 8 }}>
      <View style={st.box}>
        <Icon name={purpose === 'destination' ? 'flag' : 'pin'} size={19} color={colors.primary} />
        <TextInput
          value={q} onChangeText={setQ} placeholder={placeholder} placeholderTextColor={colors.muted}
          style={[st.input, { textAlign: isRTL() ? 'right' : 'left' }]} autoFocus={autoFocus} autoCorrect={false}
          accessibilityLabel={placeholder} returnKeyType="search" />
        {busy ? <ActivityIndicator color={colors.primary} /> : q ? (
          <Pressable onPress={() => setQ('')} accessibilityRole="button" accessibilityLabel={t('Clear')} hitSlop={10}>
            <Text style={st.clear}>×</Text>
          </Pressable>
        ) : null}
      </View>
      {error ? <Text style={st.error}>{error}</Text> : null}
      {results.length > 0 ? (
        <View style={st.list}>
          {results.map((s, i) => {
            const key = s.placeId ?? `${s.source}-${s.destinationId ?? s.areaId}-${i}`;
            const isChoosing = choosing === (s.placeId ?? `${s.destinationId ?? s.areaId}`);
            return (
              <Pressable key={key} onPress={() => choose(s)} disabled={choosing != null} accessibilityRole="button"
                accessibilityLabel={[s.title, s.subtitle].filter(Boolean).join(', ')}
                style={({ pressed }) => [st.item, i > 0 && st.divider, pressed && { backgroundColor: colors.primarySoft }]}>
                <Icon name={s.source === 'splitt' ? 'sparkle' : 'pin'} size={18} color={s.source === 'splitt' ? colors.accent : colors.muted} />
                <View style={{ flex: 1 }}>
                  <Text style={st.title} numberOfLines={1}>{s.title}</Text>
                  {s.subtitle ? <Text style={st.sub} numberOfLines={1}>{s.subtitle}</Text> : null}
                </View>
                {isChoosing ? <ActivityIndicator color={colors.primary} /> : s.source === 'splitt' ? <Text style={st.tag}>{t('Popular')}</Text> : null}
              </Pressable>
            );
          })}
        </View>
      ) : text.length >= 2 && !busy && !error ? (
        <Text style={st.none}>{t('No places found for "{q}". Try another name or spelling, in Arabic or English.', { q: text })}</Text>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  box: {
    flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1.5, borderColor: colors.border, borderRadius: 14,
    backgroundColor: '#FAFCFE', paddingHorizontal: 14, minHeight: 52,
  },
  icon: { fontSize: 16, color: colors.primary, fontWeight: '700' },
  input: { flex: 1, fontSize: 16, color: colors.text, paddingVertical: 12, outlineWidth: 0, outlineColor: 'transparent' },
  clear: { fontSize: 22, color: colors.muted, paddingHorizontal: 4 },
  list: { marginTop: 8, borderWidth: 1, borderColor: colors.line, borderRadius: 16, boxShadow: '0 8px 24px rgba(13, 40, 80, 0.12)', backgroundColor: '#fff', overflow: 'hidden' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 11, minHeight: 48 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  pin: { width: 18, textAlign: 'center', color: colors.muted, fontSize: 15 },
  title: { fontSize: 15, fontWeight: '600', color: colors.text },
  sub: { fontSize: 13, color: colors.muted, marginTop: 1 },
  tag: { fontSize: 11, fontWeight: '700', color: colors.primary, backgroundColor: colors.primarySoft, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: 'hidden' },
  error: { color: colors.danger, marginTop: 6 },
  none: { color: colors.muted, marginTop: 6 },
});
