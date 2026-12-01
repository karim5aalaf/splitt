import React, { useEffect, useRef, useState } from 'react';
import { Animated, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { answerDialog, type DialogRequest, subscribeDialog } from '../lib/dialog';
import { Icon } from './Icon';
import { EASE_OUT, motionOff, native, PressableScale } from './motion';
import { colors, shadow, tracking } from './ui';

/**
 * Splitt's own "Are you sure?" and notice box. Mounted once in the root layout; screens open it
 * through confirm()/notifyUser() in components/ui.
 */
export function DialogHost() {
  const [current, setCurrent] = useState<DialogRequest | null>(null);
  const pop = useRef(new Animated.Value(0)).current;

  useEffect(() => subscribeDialog(setCurrent), []);

  useEffect(() => {
    if (!current) return;
    pop.setValue(motionOff() ? 1 : 0);
    if (!motionOff()) Animated.timing(pop, { toValue: 1, duration: 220, easing: EASE_OUT, useNativeDriver: native }).start();
  }, [current, pop]);

  // Keyboard on the web: Escape goes back, Enter confirms.
  useEffect(() => {
    if (!current || Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); answerDialog(!current.cancelLabel); }
      if (e.key === 'Enter') { e.preventDefault(); answerDialog(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current]);

  if (!current) return null;
  const { title, message, okLabel, cancelLabel, destructive } = current;
  const tint = destructive ? colors.danger : colors.primary;
  const soft = destructive ? colors.dangerSoft : colors.primarySoft;

  return (
    <Modal transparent visible animationType="fade" statusBarTranslucent onRequestClose={() => answerDialog(!cancelLabel)}>
      <View style={s.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => answerDialog(!cancelLabel)} accessibilityLabel={cancelLabel ?? okLabel} />
        <Animated.View
          accessibilityRole="alert"
          accessibilityViewIsModal
          style={[s.box, shadow.raised, {
            opacity: pop,
            transform: [{ scale: pop.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) }],
          }]}
        >
          <View style={[s.bubble, { backgroundColor: soft }]}>
            <Icon name={destructive ? 'alert' : 'info'} size={26} color={tint} />
          </View>
          <Text style={[s.title, tracking(-0.2)]}>{title}</Text>
          {message ? <Text style={s.message}>{message}</Text> : null}
          <View style={s.actions}>
            {cancelLabel ? (
              <PressableScale style={[s.btn, s.cancel]} onPress={() => answerDialog(false)} accessibilityRole="button" accessibilityLabel={cancelLabel}>
                <Text style={[s.btnText, { color: colors.primaryDark }]}>{cancelLabel}</Text>
              </PressableScale>
            ) : null}
            <PressableScale
              style={[s.btn, { backgroundColor: tint }, !destructive && shadow.button]}
              onPress={() => answerDialog(true)}
              accessibilityRole="button"
              accessibilityLabel={okLabel}
            >
              <Text style={[s.btnText, { color: '#fff' }]}>{okLabel}</Text>
            </PressableScale>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(13, 27, 46, 0.48)', alignItems: 'center', justifyContent: 'center', padding: 20 },
  box: { width: '100%', maxWidth: 400, backgroundColor: colors.card, borderRadius: 22, paddingHorizontal: 22, paddingTop: 24, paddingBottom: 20, alignItems: 'center' },
  bubble: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  title: { fontSize: 19, fontWeight: '800', color: colors.text, textAlign: 'center' },
  message: { fontSize: 15, lineHeight: 22, color: colors.muted, textAlign: 'center', marginTop: 8 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 22, alignSelf: 'stretch' },
  btn: { flex: 1, minHeight: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  cancel: { backgroundColor: colors.primarySoft },
  btnText: { fontSize: 16, fontWeight: '700', textAlign: 'center' },
});
