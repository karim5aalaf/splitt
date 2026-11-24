import React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Stop } from 'react-native-svg';
import { colors } from './ui';

/** The Splitt "S": one rounded stroke, glossy blue from deep to sky. Same artwork as the app icon. */
export const S_PATH = 'M724 300 C724 200 584 190 464 210 C324 235 304 330 384 400 L640 624 C724 700 694 810 554 815 C434 820 300 790 300 720';

function Letter({ id }: { id: string }) {
  return (
    <>
      <Defs>
        <LinearGradient id={`${id}g`} x1="0" y1="180" x2="0" y2="860" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor="#0866DA" /><Stop offset="0.55" stopColor="#4FA1F2" /><Stop offset="1" stopColor="#B5DBFD" />
        </LinearGradient>
        <LinearGradient id={`${id}h`} x1="0" y1="180" x2="0" y2="860" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor="#fff" stopOpacity={0.05} /><Stop offset="1" stopColor="#fff" stopOpacity={0.55} />
        </LinearGradient>
      </Defs>
      <G fill="none" strokeLinecap="round" strokeLinejoin="round">
        <Path d={S_PATH} stroke={`url(#${id}g)`} strokeWidth={140} />
        <Path d={S_PATH} stroke={`url(#${id}h)`} strokeWidth={140} opacity={0.6} />
      </G>
    </>
  );
}

/**
 * Letter guides inside the logo tile only (never behind app content, to keep text clean):
 * two circles, a dashed centre line, and two lines touching the top (y ≈ 132) and bottom (y ≈ 886) of the S.
 * Every line stops at the outer circle, so the tile's corners stay clean (same as the app icon).
 */
function LetterGuides({ stroke = colors.guide, strokeWidth = 5 }: { stroke?: string; strokeWidth?: number }) {
  return (
    <G fill="none" stroke={stroke} strokeWidth={strokeWidth}>
      <Circle cx={512} cy={512} r={468} /><Circle cx={512} cy={512} r={300} />
      <Path d="M512 44V980" strokeDasharray="22 18" />
      <Path d="M238.8 132H785.2M228 884H796" />
    </G>
  );
}

/** App-icon tile: sky background, letter guides and the glossy S. */
export function LogoMark({ size = 72 }: { size?: number }) {
  const id = `logo${size}`;
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.23, overflow: 'hidden', backgroundColor: colors.sky,
      boxShadow: '0 10px 28px rgba(8, 72, 160, 0.22)' }}>
      <Svg width={size} height={size} viewBox="0 0 1024 1024">
        <LetterGuides />
        <Letter id={id} />
      </Svg>
    </View>
  );
}

/** Just the S, for places where the tile would be too heavy. */
export function LogoLetter({ size = 32 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 1024 1024">
      <Letter id={`letter${size}`} />
    </Svg>
  );
}
