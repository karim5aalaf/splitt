import React from 'react';
import type { ColorValue, ViewStyle } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { isRTL } from '../lib/i18n';

/**
 * Splitt's line icons (24×24, 2px rounded strokes), drawn with react-native-svg so they work the
 * same in Expo Go, store builds and the web, with no icon font to load.
 */
const ICONS = {
  calendar: <><Rect x={3} y={4} width={18} height={18} rx={3} /><Path d="M16 2v4M8 2v4M3 10h18" /></>,
  plus: <><Circle cx={12} cy={12} r={10} /><Path d="M12 8v8M8 12h8" /></>,
  search: <><Circle cx={11} cy={11} r={7} /><Path d="m20 20-4-4" /></>,
  swap: <Path d="m8 3-4 4 4 4M4 7h16M16 21l4-4-4-4M20 17H4" />,
  bell: <Path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />,
  user: <><Circle cx={12} cy={8} r={4} /><Path d="M20 21a8 8 0 0 0-16 0" /></>,
  users: <><Circle cx={9} cy={7} r={4} /><Path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
  car: <><Path d="M19 17h2a1 1 0 0 0 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3A2.7 2.7 0 0 0 12 7H5a1.6 1.6 0 0 0-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4a1 1 0 0 0 1 1h2M9 17h6" /><Circle cx={7} cy={17} r={2} /><Circle cx={17} cy={17} r={2} /></>,
  wallet: <Path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />,
  cash: <><Rect x={2} y={6} width={20} height={12} rx={3} /><Circle cx={12} cy={12} r={2.5} /><Path d="M6 12h.01M18 12h.01" /></>,
  grid: <><Rect x={3} y={3} width={7} height={7} rx={1.5} /><Rect x={14} y={3} width={7} height={7} rx={1.5} /><Rect x={14} y={14} width={7} height={7} rx={1.5} /><Rect x={3} y={14} width={7} height={7} rx={1.5} /></>,
  shield: <Path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1zM9 12l2 2 4-4" />,
  home: <><Path d="M3 10.5 12 3l9 7.5" /><Path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" /></>,
  pin: <><Path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0" /><Circle cx={12} cy={10} r={3} /></>,
  clock: <><Circle cx={12} cy={12} r={10} /><Path d="M12 6v6l4 2" /></>,
  route: <><Circle cx={6} cy={19} r={3} /><Path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15" /><Circle cx={18} cy={5} r={3} /></>,
  flag: <Path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.3 2 1.4 0 2.4-.3 3.1-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.5" />,
  check: <Path d="M20 6 9 17l-5-5" />,
  arrow: <Path d="M5 12h14M12 5l7 7-7 7" />,
  globe: <><Circle cx={12} cy={12} r={10} /><Path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></>,
  sparkle: <Path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" />,
  info: <><Circle cx={12} cy={12} r={10} /><Path d="M12 16v-4M12 8h.01" /></>,
  alert: <><Circle cx={12} cy={12} r={10} /><Path d="M12 8v4M12 16h.01" /></>,
} as const;

export type IconName = keyof typeof ICONS;

/** Icons that point somewhere are mirrored in Arabic (right-to-left). */
const DIRECTIONAL = new Set<IconName>(['arrow']);

export function Icon({ name, size = 22, color, strokeWidth = 2, style }: {
  name: IconName; size?: number; color: ColorValue; strokeWidth?: number; style?: ViewStyle;
}) {
  const flip = DIRECTIONAL.has(name) && isRTL();
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color as string} strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" style={[flip ? { transform: [{ scaleX: -1 }] } : null, style]}>
      {ICONS[name]}
    </Svg>
  );
}
