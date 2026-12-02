import React, { useState } from 'react';
import { Image, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { API_URL } from '../lib/api';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';
import { colors } from './ui';

const TILE = 256;
const lngToX = (lng: number, z: number) => ((lng + 180) / 360) * 2 ** z * TILE;
const latToY = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z * TILE;
};

/** Opens turn-by-turn directions to a point in Google Maps (the app if installed, else the website). */
export function openInMaps(lat: number, lng: number, _label?: string) {
  void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`);
}

type Pt = { lat: number; lng: number };

/**
 * Map preview of a meeting point (red pin) and, optionally, the destination (green pin).
 *  - With a Google Maps key on the server: a Google map image (the key never reaches the app).
 *  - Otherwise: OpenStreetMap tiles stitched together — no key, works on iOS, Android and web.
 * Tapping the map opens directions in Google Maps.
 */
export function MiniMap({ lat, lng, label, to, toKind = 'destination', height = 170, zoom = 16 }: {
  lat: number; lng: number; label: string; to?: Pt | null; height?: number; zoom?: number;
  /** The second pin: the destination (green) or the driver's car (blue). */
  toKind?: 'destination' | 'driver';
}) {
  const { meta } = useSession();
  const [width, setWidth] = useState(0);
  const [googleFailed, setGoogleFailed] = useState(false);
  const useGoogle = !!meta?.maps?.staticImages && !googleFailed;

  const open = () => openInMaps(lat, lng, label);
  const a11y = t('Open directions to {place} in Google Maps', { place: label });

  if (useGoogle) {
    const q = `c=${lat},${lng}${to ? `&${toKind === 'driver' ? 'p' : 'd'}=${to.lat},${to.lng}` : ''}`;
    return (
      <Pressable onPress={open} accessibilityRole="link" accessibilityLabel={a11y} style={[st.box, { height }]}>
        <Image source={{ uri: `${API_URL}/maps/static?${q}` }} style={{ width: '100%', height }} resizeMode="cover" onError={() => setGoogleFailed(true)} />
        <Text style={st.hint}>{t('Tap for directions')}</Text>
      </Pressable>
    );
  }

  // Fit both pins when a destination is given (largest zoom that keeps them 40px inside the edges).
  let z = zoom;
  let center: Pt = { lat, lng };
  if (to && width > 0) {
    center = { lat: (lat + to.lat) / 2, lng: (lng + to.lng) / 2 };
    z = zoom;
    while (z > 3 && (Math.abs(lngToX(lng, z) - lngToX(to.lng, z)) > width - 80 || Math.abs(latToY(lat, z) - latToY(to.lat, z)) > height - 80)) z--;
  }
  const cx = lngToX(center.lng, z);
  const cy = latToY(center.lat, z);
  const tiles: { x: number; y: number; left: number; top: number }[] = [];
  if (width > 0) {
    const max = 2 ** z;
    for (let x = Math.floor((cx - width / 2) / TILE); x <= Math.floor((cx + width / 2) / TILE); x++) {
      for (let y = Math.floor((cy - height / 2) / TILE); y <= Math.floor((cy + height / 2) / TILE); y++) {
        if (y >= 0 && y < max) tiles.push({ x: ((x % max) + max) % max, y, left: x * TILE - (cx - width / 2), top: y * TILE - (cy - height / 2) });
      }
    }
  }
  const at = (p: Pt) => ({ left: lngToX(p.lng, z) - cx + width / 2, top: latToY(p.lat, z) - cy + height / 2 });
  const pins = width > 0 ? [{ p: { lat, lng }, color: colors.danger }, ...(to ? [{ p: to, color: toKind === 'driver' ? colors.primary : colors.good }] : [])] : [];

  return (
    <Pressable onPress={open} accessibilityRole="link" accessibilityLabel={a11y}
      style={[st.box, { height }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {tiles.map((tl) => (
        <Image key={`${tl.x}-${tl.y}-${tl.left}`} source={{ uri: `https://tile.openstreetmap.org/${z}/${tl.x}/${tl.y}.png` }}
          style={{ position: 'absolute', width: TILE, height: TILE, left: tl.left, top: tl.top }} />
      ))}
      {pins.map(({ p, color }, i) => {
        const pos = at(p);
        return (
          <View key={i} pointerEvents="none" style={[st.pin, { left: pos.left - 11, top: pos.top - 26 }]}>
            <View style={[st.pinHead, { backgroundColor: color }]} />
            <View style={[st.pinTail, { backgroundColor: color }]} />
          </View>
        );
      })}
      <Text style={st.hint}>{t('Tap for directions')}</Text>
      <Text style={st.attrib}>© OpenStreetMap</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  // Tiles are positioned with physical `left`; keep the map LTR on native so RTL doesn't mirror it.
  box: { width: '100%', overflow: 'hidden', borderRadius: 12, backgroundColor: '#E6EEF7', marginVertical: 8, ...(Platform.OS === 'web' ? {} : { direction: 'ltr' as const }) },
  pin: { position: 'absolute', width: 22, alignItems: 'center' },
  pinHead: { width: 22, height: 22, borderRadius: 11, borderWidth: 3, borderColor: '#fff' },
  pinTail: { width: 4, height: 8, marginTop: -2 },
  hint: { position: 'absolute', left: 6, top: 6, fontSize: 11, fontWeight: '700', color: colors.primaryDark, backgroundColor: 'rgba(255,255,255,0.9)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: 'hidden' },
  attrib: { position: 'absolute', right: 4, bottom: 2, fontSize: 9, color: '#333', backgroundColor: 'rgba(255,255,255,0.75)', paddingHorizontal: 3 },
});
