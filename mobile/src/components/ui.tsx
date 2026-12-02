import React, { useState } from 'react';
import {
  ActivityIndicator, Alert, Animated, type ColorValue, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput,
  type TextInputProps, View, type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { errorMessage } from '../lib/api';
import { dialogHostReady, openDialog } from '../lib/dialog';
import type { Tone } from '../lib/format';
import { isRTL, t } from '../lib/i18n';
import { Icon, type IconName } from './Icon';
import { FadeIn, PressableScale, useToggleAnim } from './motion';

/** End-of-row text alignment. Native RN swaps left/right itself in RTL; the web needs it explicitly. */
const endAlign = (): 'left' | 'right' => (Platform.OS === 'web' && isRTL() ? 'left' : 'right');

/** Splitt palette, taken from the app icon: glossy blue on a sky "blueprint", with a warm amber accent. */
export const colors = {
  bg: '#F2F7FC',
  card: '#FFFFFF',
  text: '#0D1B2E',
  muted: '#5A6B82',
  faint: '#94A3B8',
  border: '#D9E6F3',
  line: '#E8F0F9',
  primary: '#0B6BDB',
  primaryDark: '#0852AA',
  primarySoft: '#E6F2FE',
  /** App-icon sky and blueprint guide-line blue. */
  sky: '#E6F4FE',
  guide: '#8EC4EF',
  accent: '#F59E0B',
  accentSoft: '#FEF3C7',
  danger: '#C2311F',
  dangerSoft: '#FDECEA',
  good: '#067647',
  goodSoft: '#E3F6EA',
  warn: '#9A6700',
  warnSoft: '#FFF4D6',
  info: '#1F5BB5',
  infoSoft: '#E8F0FC',
};

/** Soft, layered shadows (React Native 0.76+ supports boxShadow on every platform). */
export const shadow = {
  card: { boxShadow: '0 1px 2px rgba(13, 40, 80, 0.04), 0 6px 20px rgba(13, 40, 80, 0.07)' } as ViewStyle,
  raised: { boxShadow: '0 2px 4px rgba(13, 40, 80, 0.06), 0 12px 32px rgba(13, 40, 80, 0.12)' } as ViewStyle,
  button: { boxShadow: '0 6px 16px rgba(11, 107, 219, 0.30)' } as ViewStyle,
};

// ---------- dialogs: Splitt's own boxes (components/dialog.tsx), with the system ones only as a start-up fallback ----------
export function notifyUser(title: string, message?: string): Promise<void> {
  if (dialogHostReady()) {
    return new Promise((resolve) => openDialog({ title, message, okLabel: t('OK'), resolve: () => resolve() }));
  }
  if (Platform.OS === 'web') window.alert(message ? `${title}\n\n${message}` : title);
  else Alert.alert(title, message);
  return Promise.resolve();
}

export function confirm(title: string, message: string, okLabel = t('Confirm'), destructive = false): Promise<boolean> {
  if (dialogHostReady()) {
    return new Promise((resolve) => openDialog({ title, message, okLabel, cancelLabel: t('Back'), destructive, resolve }));
  }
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
  const inner = <FadeIn style={s.inner}>{children}</FadeIn>;
  return (
    <SafeAreaView style={s.screen} edges={['left', 'right']}>
      {scroll ? (
        <ScrollView
          contentContainerStyle={s.scroll}
          keyboardShouldPersistTaps="handled"
          refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} /> : undefined}
        >
          {inner}
        </ScrollView>
      ) : inner}
    </SafeAreaView>
  );
}

export function Card({ children, style, onPress }: { children: React.ReactNode; style?: ViewStyle; onPress?: () => void }) {
  if (onPress) {
    return <PressableScale onPress={onPress} scaleTo={0.985} style={[s.card, style]} accessibilityRole="button">{children}</PressableScale>;
  }
  return <View style={[s.card, style]}>{children}</View>;
}

/** Letter spacing breaks the joined letters of Arabic script, so it only applies in English. */
export const tracking = (value: number) => (isRTL() ? { letterSpacing: 0 } : { letterSpacing: value });

export const H1 = ({ children }: { children: React.ReactNode }) => <Text style={[s.h1, tracking(-0.4)]}>{children}</Text>;
export const H2 = ({ children }: { children: React.ReactNode }) => <Text style={[s.h2, tracking(-0.2)]}>{children}</Text>;
export const Body = ({ children, style }: { children: React.ReactNode; style?: object }) => <Text style={[s.body, style]}>{children}</Text>;
export const Muted = ({ children, style }: { children: React.ReactNode; style?: object }) => <Text style={[s.muted, style]}>{children}</Text>;
export const Row = ({ children, style }: { children: React.ReactNode; style?: ViewStyle }) => <View style={[s.row, style]}>{children}</View>;
export const Gap = ({ h = 12 }: { h?: number }) => <View style={{ height: h }} />;

export function InfoRow({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <View style={s.infoRow}>
      <Text style={s.infoLabel}>{label}</Text>
      <Text style={[s.infoValue, { textAlign: endAlign() }, strong && { fontWeight: '800', color: colors.text, fontSize: 15 }]}>{value}</Text>
    </View>
  );
}

/** A round tinted badge holding an icon — used for list rows, steps and empty states. */
export function IconBubble({ name, size = 40, tint = colors.primary, bg = colors.primarySoft }: { name: IconName; size?: number; tint?: string; bg?: string }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={name} size={Math.round(size * 0.5)} color={tint} />
    </View>
  );
}

// ---------- controls ----------
type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

export function Button({ title, onPress, variant = 'primary', disabled, small, style, icon }: {
  title: string; onPress: () => unknown | Promise<unknown>; variant?: Variant; disabled?: boolean; small?: boolean; style?: ViewStyle; icon?: IconName;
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
  const off = disabled || busy;
  return (
    <PressableScale
      onPress={run}
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: !!off, busy }}
      style={[s.btn, small && s.btnSmall, { backgroundColor: v.bg, borderColor: v.border },
        variant === 'primary' && !off && !small ? shadow.button : null, off && { opacity: 0.45 }, style]}
    >
      {busy ? <ActivityIndicator color={v.fg} /> : (
        <View style={s.row}>
          {icon && icon !== 'arrow' ? <Icon name={icon} size={small ? 16 : 19} color={v.fg} /> : null}
          <Text style={[s.btnText, small && { fontSize: 14 }, { color: v.fg }]}>{title}</Text>
          {icon === 'arrow' ? <Icon name="arrow" size={small ? 16 : 19} color={v.fg} /> : null}
        </View>
      )}
    </PressableScale>
  );
}

const buttonVariants: Record<Variant, { bg: string; fg: string; border: string }> = {
  primary: { bg: colors.primary, fg: '#fff', border: colors.primary },
  secondary: { bg: colors.primarySoft, fg: colors.primaryDark, border: colors.primarySoft },
  danger: { bg: colors.dangerSoft, fg: colors.danger, border: colors.dangerSoft },
  ghost: { bg: 'transparent', fg: colors.primary, border: 'transparent' },
};

export function Field({ label, hint, error, onFocus, onBlur, style, ...props }: TextInputProps & { label: string; hint?: string; error?: string }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ marginBottom: 16 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.faint}
        accessibilityLabel={label} // screen readers announce what the field is for
        accessibilityHint={error ?? hint}
        style={[s.input, focused && s.inputFocused, error && { borderColor: colors.danger }, style]}
        onFocus={(e) => { setFocused(true); onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); onBlur?.(e); }}
        {...props}
      />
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
    <View style={{ marginBottom: 16 }}>
      {label ? <Text style={s.label}>{label}</Text> : null}
      <View style={s.chips}>
        {options.map((o) => {
          const on = selected(o.value);
          return (
            <PressableScale
              key={String(o.value)}
              onPress={() => onChange(o.value)}
              scaleTo={0.94}
              accessibilityRole="button"
              accessibilityLabel={o.sub ? `${o.label}, ${o.sub}` : o.label}
              accessibilityState={{ selected: on }}
              style={[s.chip, on && s.chipOn]}
            >
              <Text style={[s.chipText, on && s.chipTextOn]}>{o.label}</Text>
              {o.sub ? <Text style={[s.chipSub, on && { color: '#D6E8FD' }]}>{o.sub}</Text> : null}
            </PressableScale>
          );
        })}
      </View>
    </View>
  );
}

const toneColors: Record<Tone, [string, string]> = {
  good: [colors.goodSoft, colors.good],
  warn: [colors.warnSoft, colors.warn],
  bad: [colors.dangerSoft, colors.danger],
  info: [colors.infoSoft, colors.info],
  neutral: ['#EEF3F8', colors.muted],
};
const toneIcon: Record<Tone, IconName> = { good: 'check', warn: 'alert', bad: 'alert', info: 'info', neutral: 'info' };

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  const [bg, fg] = toneColors[tone];
  return (
    <View style={[s.badge, { backgroundColor: bg }]}>
      <View style={[s.badgeDot, { backgroundColor: fg }]} />
      <Text style={[s.badgeText, { color: fg }]}>{label}</Text>
    </View>
  );
}

export function Banner({ tone = 'info', title, children, action, icon }: {
  tone?: Tone; title: string; children?: React.ReactNode; action?: React.ReactNode; icon?: IconName;
}) {
  const [bg, fg] = toneColors[tone];
  return (
    <View style={[s.banner, { backgroundColor: bg }]}>
      <View style={[s.row, { alignItems: 'flex-start', gap: 10 }]}>
        <Icon name={icon ?? toneIcon[tone]} size={20} color={fg} style={{ marginTop: 1 }} />
        <View style={{ flex: 1 }}>
          <Text style={[s.bannerTitle, { color: fg }]}>{title}</Text>
          {children ? <Text style={[s.body, { marginTop: 4 }]}>{children}</Text> : null}
        </View>
      </View>
      {action ? <View style={{ marginTop: 12 }}>{action}</View> : null}
    </View>
  );
}

export function Empty({ title, body, action, icon = 'sparkle' }: { title: string; body?: string; action?: React.ReactNode; icon?: IconName }) {
  return (
    <View style={s.empty}>
      <IconBubble name={icon} size={64} />
      <Text style={[s.emptyTitle, { marginTop: 14 }]}>{title}</Text>
      {body ? <Text style={[s.muted, { textAlign: 'center', marginTop: 6, maxWidth: 320 }]}>{body}</Text> : null}
      {action ? <View style={{ marginTop: 18, alignSelf: 'stretch' }}>{action}</View> : null}
    </View>
  );
}

export function Loading() {
  return <View style={{ padding: 40 }}><ActivityIndicator color={colors.primary} /></View>;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <Banner tone="bad" title={t("Couldn't load")} action={<Button small variant="secondary" title={t('Try again')} onPress={onRetry} />}>{message}</Banner>;
}

/** A labelled on/off switch row; the knob slides. */
export function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  const a = useToggleAnim(value);
  const dir = isRTL() ? -1 : 1;
  return (
    <Pressable onPress={() => onChange(!value)} accessibilityRole="switch" accessibilityState={{ checked: value }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, marginBottom: 6 }}>
      <View style={{ flex: 1 }}>
        <Text style={s.label}>{label}</Text>
        {hint ? <Text style={s.hint}>{hint}</Text> : null}
      </View>
      <Animated.View style={{ width: 48, height: 28, borderRadius: 14, padding: 3, alignItems: 'flex-start',
        backgroundColor: a.interpolate({ inputRange: [0, 1], outputRange: [colors.border, colors.primary] }) }}>
        <Animated.View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
          transform: [{ translateX: a.interpolate({ inputRange: [0, 1], outputRange: [0, 20 * dir] }) }] }} />
      </Animated.View>
    </Pressable>
  );
}

/** 1–5 star picker (read-only when onChange is omitted). */
export function Stars({ value, onChange, size = 26 }: { value: number; onChange?: (n: number) => void; size?: number }) {
  return (
    <View style={{ flexDirection: 'row', gap: 4 }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <PressableScale key={n} disabled={!onChange} scaleTo={0.85} onPress={() => onChange?.(n)} accessibilityRole="button" accessibilityLabel={t('{n} of 5 stars', { n })}>
          <Text style={{ fontSize: size, color: n <= value ? colors.accent : colors.border }}>★</Text>
        </PressableScale>
      ))}
    </View>
  );
}

export function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <View style={[s.row, { justifyContent: 'space-between', marginTop: 12, marginBottom: 10 }]}>
      <Text style={[s.section, isRTL() ? { letterSpacing: 0, fontSize: 14 } : null]}>{children}</Text>
      {right}
    </View>
  );
}

export function TabIcon({ name, color, focused }: { name: IconName; color: ColorValue; focused: boolean }) {
  return (
    <View style={[s.tabIcon, focused && { backgroundColor: colors.primarySoft }]}>
      <Icon name={name} size={21} color={color} strokeWidth={focused ? 2.3 : 1.9} />
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  scroll: { flexGrow: 1 },
  inner: { padding: 16, paddingTop: 12, paddingBottom: 48, width: '100%', maxWidth: 560, alignSelf: 'center' },
  card: { backgroundColor: colors.card, borderRadius: 20, padding: 18, marginBottom: 14, borderWidth: 1, borderColor: colors.line, ...shadow.card },
  h1: { fontSize: 28, fontWeight: '800', color: colors.text, marginBottom: 6 },
  h2: { fontSize: 19, fontWeight: '800', color: colors.text, marginBottom: 4 },
  body: { fontSize: 15, color: colors.text, lineHeight: 22 },
  muted: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  section: { fontSize: 12, fontWeight: '800', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.9 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 7, gap: 12, borderTopWidth: 1, borderTopColor: colors.line },
  infoLabel: { fontSize: 14, color: colors.muted, flexShrink: 0 },
  infoValue: { fontSize: 14, color: colors.text, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  btn: { minHeight: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, borderWidth: 1.5 },
  btnSmall: { minHeight: 40, paddingHorizontal: 14, borderRadius: 12 },
  btnText: { fontSize: 16, fontWeight: '700' },
  label: { fontSize: 14, fontWeight: '700', color: colors.text, marginBottom: 7 },
  // outlineWidth 0: the teal focus ring replaces the browser's own outline on the web.
  input: { borderWidth: 1.5, borderColor: colors.border, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 13, fontSize: 16, backgroundColor: '#FAFCFE', color: colors.text, outlineWidth: 0, outlineColor: 'transparent' },
  inputFocused: { borderColor: colors.primary, backgroundColor: '#fff', boxShadow: '0 0 0 4px rgba(11, 107, 219, 0.14)' },
  hint: { fontSize: 12, color: colors.muted, marginTop: 5 },
  errorText: { fontSize: 12, color: colors.danger, marginTop: 5 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 15, paddingVertical: 9, borderRadius: 999, borderWidth: 1.5, borderColor: colors.border, backgroundColor: '#fff' },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 14, color: colors.text, fontWeight: '600' },
  chipTextOn: { color: '#fff' },
  chipSub: { fontSize: 11, color: colors.muted, marginTop: 2 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, alignSelf: 'flex-start' },
  badgeDot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { fontSize: 12, fontWeight: '700' },
  banner: { borderRadius: 18, padding: 16, marginBottom: 14 },
  bannerTitle: { fontSize: 15, fontWeight: '800' },
  empty: { alignItems: 'center', paddingVertical: 44, paddingHorizontal: 20 },
  emptyTitle: { fontSize: 18, fontWeight: '800', color: colors.text, textAlign: 'center' },
  tabIcon: { width: 44, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
});
