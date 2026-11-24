import React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { colors } from './ui';

/** Splitt's mark: two riders (teal and amber) sharing one ride, joined by a route. */
export function LogoMark({ size = 72 }: { size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.3, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center',
      boxShadow: '0 10px 30px rgba(15, 118, 110, 0.35)' }}>
      <Svg width={size * 0.62} height={size * 0.62} viewBox="0 0 48 48">
        <Path d="M12 34 C 20 34, 28 14, 36 14" stroke="#ffffff" strokeOpacity={0.55} strokeWidth={3} strokeLinecap="round" strokeDasharray="2 6" fill="none" />
        <Circle cx={12} cy={34} r={8} fill="#ffffff" />
        <Circle cx={36} cy={14} r={8} fill={colors.accent} />
      </Svg>
    </View>
  );
}
