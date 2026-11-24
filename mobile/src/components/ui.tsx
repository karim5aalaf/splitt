import React, { useState } from 'react';
import {
  ActivityIndicator, Alert, type ColorValue, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput,
  type TextInputProps, View, type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { errorMessage } from '../lib/api';
import type { Tone } from '../lib/format';
import { isRTL, t } from '../lib/i18n';

/** End-of-row text alignment. Native RN swaps left/right itself in RTL; the web needs it explicitly. */
const endAlign = (): 'left' | 'right' => (Platform.OS === 'web' && isRTL() ? 'left' : 'right');

export const colors = {
  bg: '#F4F6F5',
  card: '#FFFFFF',
  text: '#13201C',
  muted: '#5F6F69',
  border: '#DCE3E0',
  primary: '#0F766E',
  primaryDark: '#0B5650',
  primarySoft: '#E0F2EF',
  accent: '#D97706',
  danger: '#B42318',
  dangerSoft: '#FDECEA',
  good: '#067647',
  goodSoft: '#E3F6EA',
  warn: '#9A6700',
  warnSoft: '#FFF4D6',
  info: '#1F5BB5',
  infoSoft: '#E5EEFB',
};

// ---------- dialogs (React Native Web has no Alert implementation) ----------
export function notifyUser(title: string, message?: string) {
  if (Platform.OS === 'web') window.alert(message ? `${title}\n\n${message}` : title);
  else Alert.alert(title, message);
}

export function confirm(title: string, message: string, okLabel = t('Confirm'), destructive = false): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: t('Back'), style: 'cancel', onPress: () => resolve(false) },
      { text: okLabel, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
    ]),
  );
}

// ---------- layout ----------
export function Screen({ children, refreshing, onRefresh, scroll = true }: {
  children: React.ReactNode; refreshing?: boolean; onRefresh?: () => void; scroll?: boolean;
}) {
  const inner = <View style={s.inner}>{children}</View>;
  return (
    <SafeAreaView style={s.screen} edges={['left', 'right']}>
      {scroll ? (
        <ScrollView
          contentContainerStyle={s.scroll}
          keyboardShouldPersistTaps="handled"
          refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} /> : undefined}
        >
          {inner}
        </ScrollView>
      ) : inner}
    </SafeAreaView>
  );
}

export function Card({ children, style, onPress }: { children: React.ReactNode; style?: ViewStyle; onPress?: () => void }) {
  if (onPress) {
    return (
      <Pressable onPress={onPress} style={({ pressed }) => [s.card, style, pressed && { opacity: 0.85 }]} accessibilityRole="button">
        {children}
      </Pressable>
    );
  }
  return <View style={[s.card, style]}>{children}</View>;
}

export const H1 = ({ children }: { children: React.ReactNode }) => <Text style={s.h1}>{children}</Text>;
export const H2 = ({ children }: { children: React.ReactNode }) => <Text style={s.h2}>{children}</Text>;
export const Body = ({ children, style }: { children: React.ReactNode; style?: object }) => <Text style={[s.body, style]}>{children}</Text>;
export const Muted = ({ children, style }: { children: React.ReactNode; style?: object }) => <Text style={[s.muted, style]}>{children}</Text>;
export const Row = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => <View style={[s.row, style]}>{children}</View>;
export const Gap = ({ h = 12 }: { h?: number }) => <View style={{ height: h }} />;

export function InfoRow({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <View style={s.infoRow}>
      <Text style={s.infoLabel}>{label}</Text>
      <Text style={[s.infoValue, { textAlign: endAlign() }, strong && { fontWeight: '700', color: colors.text }]}>{value}</Text>
    </View>
  );
}

// ---------- controls ----------
type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

export function Button({ title, onPress, variant = 'primary', disabled, small, style }: {
  title: string; onPress: () => unknown | Promise<unknown>; variant?: Variant; disabled?: boolean; small?: boolean; style?: ViewStyle;
}) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onPress();
    } catch (e) {
      notifyUser(t('Something went wrong'), errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const v = buttonVariants[variant];
  return (
    <Pressable
      onPress={run}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: !!(disabled || busy), busy }}
      style={({ pressed }) => [s.btn, small && s.btnSmall, { backgroundColor: v.bg, borderColor: v.border },
        (disabled || busy) && { opacity: 0.5 }, pressed && { opacity: 0.8 }, style]}
    >
      {busy ? <ActivityIndicator color={v.fg} /> : <Text style={[s.btnText, small && { fontSize: 14 }, { color: v.fg }]}>{title}</Text>}
    </Pressable>
  );
}

const buttonVariants: Record<Variant, { bg: string; fg: string; border: string }> = {
  primary: { bg: colors.primary, fg: '#fff', border: colors.primary },
  secondary: { bg: colors.card, fg: colors.primary, border: colors.primary },
  danger: { bg: colors.card, fg: colors.danger, border: colors.danger },
  ghost: { bg: 'transparent', fg: colors.primary, border: 'transparent' },
};

export function Field({ label, hint, error, ...props }: TextInputProps & { label: string; hint?: string; error?: string }) {
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput placeholderTextColor="#98A6A1" style={[s.input, error && { borderColor: colors.danger }]} {...props} />
      {error ? <Text style={s.errorText}>{error}</Text> : hint ? <Text style={s.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Chips<T extends string | number>({ label, options, value, onChange, multi }: {
  label?: string;
  options: { value: T; label: string; sub?: string }[];
  value: T | T[] | null;
  onChange: (v: T) => void;
  multi?: boolean;
}) {
  const selected = (v: T) => (multi ? (value as T[]).includes(v) : value === v);
  return (
    <View style={{ marginBottom: 14 }}>
      {label ? <Text style={s.label}>{label}</Text> : null}
      <View style={s.chips}>
        {options.map((o) => (
          <Pressable
            key={String(o.value)}
            onPress={() => onChange(o.value)}
            accessibilityRole="button"
            accessibilityLabel={o.sub ? `${o.label}, ${o.sub}` : o.label}
            accessibilityState={{ selected: selected(o.value) }}
            style={[s.chip, selected(o.value) && s.chipOn]}
          >
            <Text style={[s.chipText, selected(o.value) && s.chipTextOn]}>{o.label}</Text>
            {o.sub ? <Text style={[s.chipSub, selected(o.value) && { color: '#D6EFEB' }]}>{o.sub}</Text> : null}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const toneColors: Record<Tone, [string, string]> = {
  good: [colors.goodSoft, colors.good],
  warn: [colors.warnSoft, colors.warn],
  bad: [colors.dangerSoft, colors.danger],
  info: [colors.infoSoft, colors.info],
  neutral: ['#ECEFEE', colors.muted],
};

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  const [bg, fg] = toneColors[tone];
  return (
    <View style={[s.badge, { backgroundColor: bg }]}>
      <Text style={[s.badgeText, { color: fg }]}>{label}</Text>
    </View>
  );
}

export function Banner({ tone = 'info', title, children, action }: { tone?: Tone; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  const [bg, fg] = toneColors[tone];
  return (
    <View style={[s.banner, { backgroundColor: bg, borderColor: fg + '33' }]}>
      <Text style={[s.bannerTitle, { color: fg }]}>{title}</Text>
      {children ? <Text style={[s.body, { marginTop: 4 }]}>{children}</Text> : null}
      {action ? <View style={{ marginTop: 10 }}>{action}</View> : null}
    </View>
  );
}

export function Empty({ title, body, action }: { title: string; body?: string; action?: React.ReactNode }) {
  return (
    <View style={s.empty}>
      <Text style={s.emptyTitle}>{title}</Text>
      {body ? <Text style={[s.muted, { textAlign: 'center', marginTop: 6 }]}>{body}</Text> : null}
      {action ? <View style={{ marginTop: 16, alignSelf: 'stretch' }}>{action}</View> : null}
    </View>
  );
}

export function Loading() {
  return <View style={{ padding: 40 }}><ActivityIndicator color={colors.primary} /></View>;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <Banner tone="bad" title={t("Couldn't load")} action={<Button small variant="secondary" title={t('Try again')} onPress={onRetry} />}>{message}</Banner>;
}

/** A labelled on/off switch row. */
export function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable onPress={() => onChange(!value)} accessibilityRole="switch" accessibilityState={{ checked: value }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, marginBottom: 6 }}>
      <View style={{ flex: 1 }}>
        <Text style={s.label}>{label}</Text>
        {hint ? <Text style={s.hint}>{hint}</Text> : null}
      </View>
      <View style={{ width: 46, height: 28, borderRadius: 14, padding: 3, backgroundColor: value ? colors.primary : colors.border,
        alignItems: value ? 'flex-end' : 'flex-start' }}>
        <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff' }} />
      </View>
    </Pressable>
  );
}

/** 1–5 star picker (read-only when onChange is omitted). */
export function Stars({ value, onChange, size = 26 }: { value: number; onChange?: (n: number) => void; size?: number }) {
  return (
    <View style={{ flexDirection: 'row', gap: 4 }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Pressable key={n} disabled={!onChange} onPress={() => onChange?.(n)} accessibilityRole="button" accessibilityLabel={`${n}`}>
          <Text style={{ fontSize: size, color: n <= value ? colors.accent : colors.border }}>★</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <View style={[s.row, { justifyContent: 'space-between', marginTop: 8, marginBottom: 8 }]}>
      <Text style={s.section}>{children}</Text>
      {right}
    </View>
  );
}

export function TabGlyph({ glyph, color }: { glyph: string; color: ColorValue }) {
  return <Text style={{ fontSize: 18, color, lineHeight: 22 }}>{glyph}</Text>;
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  scroll: { flexGrow: 1 },
  inner: { padding: 16, paddingBottom: 40, width: '100%', maxWidth: 560, alignSelf: 'center' },
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: colors.border },
  h1: { fontSize: 26, fontWeight: '800', color: colors.text, marginBottom: 6 },
  h2: { fontSize: 18, fontWeight: '700', color: colors.text, marginBottom: 4 },
  body: { fontSize: 15, color: colors.text, lineHeight: 21 },
  muted: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  section: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, gap: 12 },
  infoLabel: { fontSize: 14, color: colors.muted, flexShrink: 0 },
  infoValue: { fontSize: 14, color: colors.text, flexShrink: 1, textAlign: 'right' },
  btn: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, borderWidth: 1.5 },
  btnSmall: { minHeight: 38, paddingHorizontal: 14, borderRadius: 10 },
  btnText: { fontSize: 16, fontWeight: '700' },
  label: { fontSize: 14, fontWeight: '600', color: colors.text, marginBottom: 6 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16, backgroundColor: '#fff', color: colors.text },
  hint: { fontSize: 12, color: colors.muted, marginTop: 4 },
  errorText: { fontSize: 12, color: colors.danger, marginTop: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: '#fff' },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 14, color: colors.text, fontWeight: '600' },
  chipTextOn: { color: '#fff' },
  chipSub: { fontSize: 11, color: colors.muted, marginTop: 2 },
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' },
  badgeText: { fontSize: 12, fontWeight: '700' },
  banner: { borderRadius: 12, padding: 14, marginBottom: 12, borderWidth: 1 },
  bannerTitle: { fontSize: 15, fontWeight: '700' },
  empty: { alignItems: 'center', paddingVertical: 40, paddingHorizontal: 20 },
  emptyTitle: { fontSize: 17, fontWeight: '700', color: colors.text, textAlign: 'center' },
});
