import React, { useEffect, useRef } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

/**
 * Small, consistent motion for the whole app (React Native's own Animated, so it runs in Expo Go,
 * store builds and the web). Durations are short so the app feels quick, never slow.
 */
export const native = Platform.OS !== 'web';
export const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);

// Respect the phone's "Reduce motion" setting.
let reduceMotion = false;
AccessibilityInfo.isReduceMotionEnabled?.().then((v) => { reduceMotion = v; }).catch(() => {});
export const motionOff = () => reduceMotion;

/** Fades and slides its children in once, when first shown. `delay` staggers lists. */
export function FadeIn({ children, delay = 0, distance = 10, style }: {
  children: React.ReactNode; delay?: number; distance?: number; style?: StyleProp<ViewStyle>;
}) {
  const v = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  useEffect(() => {
    if (reduceMotion) return;
    const a = Animated.timing(v, { toValue: 1, duration: 320, delay: Math.min(delay, 400), easing: EASE_OUT, useNativeDriver: native });
    a.start();
    return () => a.stop();
  }, [v, delay]);
  return (
    <Animated.View style={[style, {
      opacity: v,
      transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] }) }],
    }]}>
      {children}
    </Animated.View>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** A Pressable that gently shrinks while pressed and springs back (layout styles stay on the one element). */
export function PressableScale({ style, children, scaleTo = 0.97, onPressIn, onPressOut, ...props }: Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>; children: React.ReactNode; scaleTo?: number;
}) {
  const s = useRef(new Animated.Value(1)).current;
  const to = (value: number) => Animated.spring(s, { toValue: value, speed: 40, bounciness: value === 1 ? 6 : 0, useNativeDriver: native }).start();
  return (
    <AnimatedPressable
      {...props}
      style={[style, { transform: [{ scale: s }] }]}
      onPressIn={(e) => { if (!reduceMotion) to(scaleTo); onPressIn?.(e); }}
      onPressOut={(e) => { to(1); onPressOut?.(e); }}
    >
      {children}
    </AnimatedPressable>
  );
}

/** Animated value that follows a boolean (for switches, selected states). */
export function useToggleAnim(on: boolean, duration = 200) {
  const v = useRef(new Animated.Value(on ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: on ? 1 : 0, duration: reduceMotion ? 0 : duration, easing: EASE_OUT, useNativeDriver: false }).start();
  }, [on, v, duration]);
  return v;
}
