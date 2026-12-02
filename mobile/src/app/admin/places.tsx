import React, { useState } from 'react';
import { Image, Text, View } from 'react-native';
import { openInMaps } from '../../components/MiniMap';
import { PlaceSearch } from '../../components/PlaceSearch';
import { pickAndUpload } from '../../components/shared-screens';
import { Badge, Button, Card, Chips, colors, confirm, ErrorState, Field, Loading, Muted, notifyUser, Row, Screen, SectionTitle } from '../../components/ui';
import { api, assetUrl, errorMessage } from '../../lib/api';
import { num } from '../../lib/format';
import { t, listSep } from '../../lib/i18n';
import { useLoader, useSession } from '../../lib/session';

interface AdminArea { id: number; name: string; nameAr: string | null; governorate: string; centerLat: number; centerLng: number; isActive: boolean; linkedAreaIds: number[]; checkpointCount: number }
interface AdminCheckpoint {
  id: number; areaId: number; areaName: string; name: string; nameAr: string | null; landmark: string | null; lat: number; lng: number; isActive: boolean; photoUrl: string | null;
  source: 'admin' | 'google' | 'osm'; rating: number | null; needsReview: boolean;
}
interface AdminDestination { id: number; name: string; nameAr: string | null; address: string | null; lat: number; lng: number; isActive: boolean; isFeatured: boolean; source: 'admin' | 'google' | 'osm' }

const parseNum = (s: string) => (s.trim() === '' ? NaN : Number(s));
/** The name people see when they use the app in Arabic; edit in place. */
function ArabicName({ en, ar, onSaved }: { en: string; ar: string | null; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(ar ?? '');
  if (/[؀-ۿ]/.test(en)) return null; // already an Arabic name
  if (!editing) {
    return (
      <Row style={{ marginTop: 2 }}>
        <Muted style={{ flex: 1, color: ar ? colors.muted : colors.warn }}>{ar ? t('Arabic: {name}', { name: ar }) : t('No Arabic name yet')}</Muted>
        <Button small variant="ghost" title={ar ? t('Edit Arabic name') : t('Add Arabic name')} onPress={() => { setText(ar ?? ''); setEditing(true); }} />
      </Row>
    );
  }
  return (
    <View style={{ marginTop: 4 }}>
      <Field label={t('Arabic name for "{name}"', { name: en })} value={text} onChangeText={setText} />
      <Row>
        <Button small variant="ghost" title={t('Cancel')} onPress={() => setEditing(false)} />
        <Button small title={t('Save')} onPress={async () => {
          try { await api.post('/admin/place-names', { en, ar: text }); setEditing(false); onSaved(); } catch (e) { notifyUser(t('Could not save'), errorMessage(e)); }
        }} />
      </Row>
    </View>
  );
}

const sourceLabel = (s: string) => (s === 'google' ? t('From Google Maps') : s === 'osm' ? t('From OpenStreetMap') : t('Added by admin'));

/** Checkpoint management: areas, compatible-area links, fixed checkpoints (with photos) and destinations. */
export default function AdminPlaces() {
  const { meta, refreshMeta } = useSession();
  const mapsOn = !!meta?.maps && meta.maps.provider !== 'offline';
  const [importing, setImporting] = useState<number | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [tab, setTab] = useState<'checkpoints' | 'areas' | 'destinations'>('checkpoints');
  const areas = useLoader(() => api.get<AdminArea[]>('/admin/areas'));
  const cps = useLoader(() => api.get<AdminCheckpoint[]>('/admin/checkpoints'));
  const dests = useLoader(() => api.get<AdminDestination[]>('/admin/destinations'));
  const [cpForm, setCpForm] = useState({ areaId: null as number | null, name: '', nameAr: '', landmark: '', lat: '', lng: '' });
  const [areaForm, setAreaForm] = useState({ name: '', nameAr: '', governorate: '', lat: '', lng: '' });
  const [destForm, setDestForm] = useState({ name: '', nameAr: '', address: '', lat: '', lng: '' });
  const [linkFrom, setLinkFrom] = useState<number | null>(null);
  const [photoBust, setPhotoBust] = useState(0);
  // Long lists: each area opens on demand; optionally only the points still to review.
  const [openAreas, setOpenAreas] = useState<number[]>([]);
  const [reviewOnly, setReviewOnly] = useState(false);

  const reloadAll = async () => { await Promise.all([areas.reload(), cps.reload(), dests.reload()]); await refreshMeta(); };
  if (areas.error) return <Screen><ErrorState message={areas.error} onRetry={reloadAll} /></Screen>;
  if (!areas.data || !cps.data || !dests.data) return <Screen><Loading /></Screen>;
  const areaName = (id: number) => areas.data!.find((a) => a.id === id)?.name ?? `#${id}`;

  return (
    <Screen onRefresh={reloadAll} refreshing={areas.loading}>
      <Chips value={tab} onChange={setTab} options={[{ value: 'checkpoints', label: t('Meeting points') }, { value: 'areas', label: t('Areas & links') }, { value: 'destinations', label: t('Destinations') }]} />

      {tab === 'checkpoints' && (
        <>
          {mapsOn ? (
            <Card>
              <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text }}>{t('Meeting points for every area')}</Text>
              <Muted>{t('Finds well-known public places in all areas at once: malls, stations, mosques, pharmacies, banks, schools and squares. New ones can be used straight away and are marked "To review".')}</Muted>
              {cps.data.some((c) => c.needsReview) ? (
                <Badge tone="warn" label={t('{n} to review', { n: num(cps.data.filter((c) => c.needsReview).length) })} />
              ) : null}
              <Button small style={{ marginTop: 8 }} disabled={importing != null} title={importing === -1 ? t('Searching the map for every area…') : t('Import for all areas')}
                onPress={async () => {
                  setImporting(-1);
                  try {
                    const r = await api.post<{ added: number; areas: { name: string; added: number }[] }>('/admin/checkpoints/import-all');
                    await reloadAll();
                    notifyUser(t('Meeting points updated'), t('{added} new meeting points were added in {n} areas. Review the ones marked "To review" and disable any that are not suitable.', { added: num(r.added), n: num(r.areas.length) }));
                  } catch (e) { notifyUser(t('Could not load places'), errorMessage(e)); } finally { setImporting(null); }
                }} />
            </Card>
          ) : null}
          {cps.data.some((c) => c.needsReview) ? (
            <Chips value={reviewOnly ? 'review' : 'all'} onChange={(v: string) => setReviewOnly(v === 'review')}
              options={[{ value: 'all', label: t('All meeting points') }, { value: 'review', label: t('Only to review') }]} />
          ) : null}
          {areas.data.map((a) => {
            const list = cps.data!.filter((c) => c.areaId === a.id && (!reviewOnly || c.needsReview));
            const open = openAreas.includes(a.id);
            return (
            <Card key={a.id}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 16, fontWeight: '800', color: colors.text }}>{a.name}</Text>
                <Badge label={t('{n} active', { n: num(cps.data!.filter((c) => c.areaId === a.id && c.isActive).length) })} tone={a.checkpointCount ? 'good' : 'warn'} />
              </Row>
              <Button small variant="ghost" title={open ? t('Hide meeting points') : t('Show meeting points ({n})', { n: num(list.length) })}
                onPress={() => setOpenAreas(open ? openAreas.filter((x) => x !== a.id) : [...openAreas, a.id])} />
              {mapsOn ? (
                <Button small variant="secondary" style={{ marginTop: 6 }} disabled={importing != null}
                  title={importing === a.id ? t('Searching the map…') : t('Find meeting points on the map')} onPress={async () => {
                    setImporting(a.id);
                    try {
                      const r = await api.post<{ found: number; added: number }>(`/admin/areas/${a.id}/import-checkpoints`);
                      await reloadAll();
                      notifyUser(t('Meeting points updated'), t('Found {found} public places near {area}; {added} new ones were added. Disable any that are not suitable.', { found: num(r.found), added: num(r.added), area: a.name }));
                    } catch (e) { notifyUser(t('Could not load places'), errorMessage(e)); } finally { setImporting(null); }
                  }} />
              ) : null}
              {(open ? list : []).map((c) => (
                <View key={c.id} style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border, marginTop: 6 }}>
                  <Row style={{ justifyContent: 'space-between' }}>
                    <View style={{ flex: 1 }}>
                      <Row>
                        <Text style={{ color: c.isActive ? colors.text : colors.muted, fontWeight: '600', flexShrink: 1 }}>{c.name}</Text>
                        {c.needsReview ? <Badge tone="warn" label={t('To review')} /> : null}
                      </Row>
                      <ArabicName en={c.name} ar={c.nameAr} onSaved={() => cps.reload()} />
                      <Muted>{c.landmark ?? ''} ({c.lat.toFixed(4)}, {c.lng.toFixed(4)})</Muted>
                      <Muted style={{ fontSize: 12 }}>{sourceLabel(c.source)}{c.rating ? ` · ★ ${c.rating.toFixed(1)}` : ''}</Muted>
                    </View>
                    {c.photoUrl ? <Image source={{ uri: `${assetUrl(c.photoUrl)}?v=${photoBust}` }} style={{ width: 56, height: 42, borderRadius: 6 }} /> : null}
                  </Row>
                  <Row style={{ marginTop: 6 }}>
                    <Button small variant="secondary" title={c.photoUrl ? t('Replace photo') : t('Add photo')} onPress={async () => {
                      try {
                        if (await pickAndUpload(`/admin/checkpoints/${c.id}/photo`, `checkpoint-${c.id}`)) { setPhotoBust(Date.now()); await cps.reload(); }
                      } catch (e) { notifyUser(t('Upload failed'), errorMessage(e)); }
                    }} />
                    <Button small variant={c.isActive ? 'danger' : 'secondary'} title={c.isActive ? t('Disable') : t('Enable')} onPress={async () => {
                      if (c.isActive && !(await confirm(t('Disable {name}?', { name: c.name }),
                        t('It will no longer be offered as a meeting point. Rides already matched there keep it.'), t('Disable'), true))) return;
                      await api.patch(`/admin/checkpoints/${c.id}`, { isActive: !c.isActive });
                      await reloadAll();
                    }} />
                    <Button small variant="ghost" title={t('Map')} onPress={() => openInMaps(c.lat, c.lng, c.name)} />
                    {c.needsReview ? <Button small variant="ghost" title={t('Looks good')} onPress={async () => {
                      await api.post(`/admin/checkpoints/${c.id}/reviewed`);
                      await cps.reload();
                    }} /> : null}
                  </Row>
                </View>
              ))}
            </Card>
            );
          })}
          <Card>
            <SectionTitle>{t('Add meeting point')}</SectionTitle>
            <Chips label={t('Area')} value={cpForm.areaId} onChange={(v) => setCpForm({ ...cpForm, areaId: v })} options={areas.data.map((a) => ({ value: a.id, label: a.name }))} />
            {mapsOn ? (
              <PlaceSearch purpose="pickup" placeholder={t('Search a mall, station or landmark to add')}
                near={(() => { const a = areas.data!.find((x) => x.id === cpForm.areaId); return a ? { lat: a.centerLat, lng: a.centerLng } : null; })()}
                onPickMapPlace={async (s) => {
                  try {
                    const cp = await api.post<AdminCheckpoint>('/admin/checkpoints/from-place', { placeId: s.placeId, ...(cpForm.areaId ? { areaId: cpForm.areaId } : {}) });
                    await reloadAll();
                    notifyUser(t('Meeting point added'), t('{name} in {area}.', { name: cp.name, area: cp.areaName }));
                  } catch (e) { notifyUser(t('Could not add'), errorMessage(e)); }
                }} />
            ) : null}
            <Button small variant="ghost" title={showManual ? t('Hide manual entry') : t('Or enter coordinates manually')} onPress={() => setShowManual(!showManual)} />
            {showManual || !mapsOn ? (
              <>
                <Field label={t('Name')} value={cpForm.name} onChangeText={(v) => setCpForm({ ...cpForm, name: v })} />
                <Field label={t('Arabic name')} value={cpForm.nameAr} onChangeText={(v) => setCpForm({ ...cpForm, nameAr: v })} />
                <Field label={t('Landmark / directions')} value={cpForm.landmark} onChangeText={(v) => setCpForm({ ...cpForm, landmark: v })} />
                <Row style={{ alignItems: 'flex-start' }}>
                  <View style={{ flex: 1 }}><Field label={t('Latitude')} keyboardType="decimal-pad" value={cpForm.lat} onChangeText={(v) => setCpForm({ ...cpForm, lat: v })} /></View>
                  <View style={{ flex: 1 }}><Field label={t('Longitude')} keyboardType="decimal-pad" value={cpForm.lng} onChangeText={(v) => setCpForm({ ...cpForm, lng: v })} /></View>
                </Row>
                <Button small title={t('Add meeting point')} disabled={!cpForm.areaId || !cpForm.name} onPress={async () => {
                  try {
                    await api.post('/admin/checkpoints', { areaId: cpForm.areaId, name: cpForm.name, nameAr: cpForm.nameAr || undefined, landmark: cpForm.landmark || undefined, lat: parseNum(cpForm.lat), lng: parseNum(cpForm.lng) });
                    setCpForm({ areaId: cpForm.areaId, name: '', nameAr: '', landmark: '', lat: '', lng: '' });
                    await reloadAll();
                  } catch (e) { notifyUser(t('Could not add'), errorMessage(e)); }
                }} />
              </>
            ) : null}
          </Card>
        </>
      )}

      {tab === 'areas' && (
        <>
          <Muted style={{ marginBottom: 10 }}>{t('Passengers can only be matched if they are in the same area or in two linked areas — and a meeting point is within reach of both.')}</Muted>
          {areas.data.map((a) => (
            <Card key={a.id}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 16, fontWeight: '800', color: a.isActive ? colors.text : colors.muted }}>{a.name}</Text>
                <Button small variant="ghost" title={a.isActive ? t('Deactivate') : t('Activate')} onPress={async () => {
                  await api.patch(`/admin/areas/${a.id}`, { isActive: !a.isActive });
                  await reloadAll();
                }} />
              </Row>
              <ArabicName en={a.name} ar={a.nameAr} onSaved={() => areas.reload()} />
              <Muted>{a.governorate} · {t('{n} active meeting points', { n: num(a.checkpointCount) })}</Muted>
              <Muted>{t('Linked with: {list}', { list: a.linkedAreaIds.length ? a.linkedAreaIds.map(areaName).join(listSep()) : t('none') })}</Muted>
              <Row style={{ flexWrap: 'wrap', marginTop: 6 }}>
                {a.linkedAreaIds.map((l) => (
                  <Button key={l} small variant="ghost" title={t('Unlink {area}', { area: areaName(l) })} onPress={async () => {
                    await api.post('/admin/area-links/remove', { areaId: a.id, linkedAreaId: l });
                    await reloadAll();
                  }} />
                ))}
                <Button small variant="secondary" title={linkFrom === a.id ? t('Choose area below…') : t('Link to…')} onPress={() => setLinkFrom(linkFrom === a.id ? null : a.id)} />
              </Row>
              {linkFrom === a.id ? (
                <Chips value={null} onChange={async (v: number) => {
                  await api.post('/admin/area-links', { areaId: a.id, linkedAreaId: v });
                  setLinkFrom(null);
                  await reloadAll();
                }} options={areas.data!.filter((x) => x.id !== a.id && !a.linkedAreaIds.includes(x.id)).map((x) => ({ value: x.id, label: x.name }))} />
              ) : null}
            </Card>
          ))}
          <Card>
            <SectionTitle>{t('Add area')}</SectionTitle>
            <Field label={t('Name')} value={areaForm.name} onChangeText={(v) => setAreaForm({ ...areaForm, name: v })} />
            <Field label={t('Arabic name')} value={areaForm.nameAr} onChangeText={(v) => setAreaForm({ ...areaForm, nameAr: v })} />
            <Field label={t('Governorate')} value={areaForm.governorate} onChangeText={(v) => setAreaForm({ ...areaForm, governorate: v })} />
            <Row style={{ alignItems: 'flex-start' }}>
              <View style={{ flex: 1 }}><Field label={t('Centre latitude')} keyboardType="decimal-pad" value={areaForm.lat} onChangeText={(v) => setAreaForm({ ...areaForm, lat: v })} /></View>
              <View style={{ flex: 1 }}><Field label={t('Centre longitude')} keyboardType="decimal-pad" value={areaForm.lng} onChangeText={(v) => setAreaForm({ ...areaForm, lng: v })} /></View>
            </Row>
            <Button small title={t('Add area')} disabled={!areaForm.name || !areaForm.governorate} onPress={async () => {
              try {
                await api.post('/admin/areas', { name: areaForm.name, nameAr: areaForm.nameAr || undefined, governorate: areaForm.governorate, centerLat: parseNum(areaForm.lat), centerLng: parseNum(areaForm.lng) });
              } catch (e) { notifyUser(t('Could not add'), errorMessage(e)); return; }
              setAreaForm({ name: '', nameAr: '', governorate: '', lat: '', lng: '' });
              await reloadAll();
              notifyUser(t('Area added'), t('Add at least one meeting point so passengers there can book.'));
            }} />
          </Card>
        </>
      )}

      {tab === 'destinations' && (
        <>
          {dests.data.map((d) => (
            <Card key={d.id}>
              <Row style={{ justifyContent: 'space-between' }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 16, fontWeight: '700', color: d.isActive ? colors.text : colors.muted }}>{d.name}</Text>
                  <ArabicName en={d.name} ar={d.nameAr} onSaved={() => dests.reload()} />
                  <Muted>{d.address ?? ''}</Muted>
                  <Muted style={{ fontSize: 12 }}>{sourceLabel(d.source)}</Muted>
                </View>
                {d.isFeatured ? <Badge tone="good" label={t('Popular')} /> : null}
              </Row>
              <Row style={{ marginTop: 6, flexWrap: 'wrap' }}>
                <Button small variant="secondary" title={d.isFeatured ? t('Remove from popular') : t('Show as popular')} onPress={async () => {
                  await api.patch(`/admin/destinations/${d.id}`, { isFeatured: !d.isFeatured });
                  await reloadAll();
                }} />
                <Button small variant="ghost" title={d.isActive ? t('Disable') : t('Enable')} onPress={async () => {
                  await api.patch(`/admin/destinations/${d.id}`, { isActive: !d.isActive });
                  await reloadAll();
                }} />
              </Row>
            </Card>
          ))}
          <Muted style={{ marginBottom: 10 }}>{t('Passengers can search any place on the map. Popular destinations are also shown as quick picks.')}</Muted>
          {mapsOn ? (
            <Card>
              <SectionTitle>{t('Add a popular destination from the map')}</SectionTitle>
              <PlaceSearch purpose="destination" placeholder={t('Search a university, company or place')}
                onPickMapPlace={async (s) => {
                  try {
                    const d = await api.post<AdminDestination>('/admin/destinations/from-place', { placeId: s.placeId });
                    await reloadAll();
                    notifyUser(t('Destination added'), d.name);
                  } catch (e) { notifyUser(t('Could not add'), errorMessage(e)); }
                }} />
            </Card>
          ) : null}
          <Card>
            <SectionTitle>{t('Add destination manually')}</SectionTitle>
            <Field label={t('Name')} value={destForm.name} onChangeText={(v) => setDestForm({ ...destForm, name: v })} />
            <Field label={t('Arabic name')} value={destForm.nameAr} onChangeText={(v) => setDestForm({ ...destForm, nameAr: v })} />
            <Field label={t('Address')} value={destForm.address} onChangeText={(v) => setDestForm({ ...destForm, address: v })} />
            <Row style={{ alignItems: 'flex-start' }}>
              <View style={{ flex: 1 }}><Field label={t('Latitude')} keyboardType="decimal-pad" value={destForm.lat} onChangeText={(v) => setDestForm({ ...destForm, lat: v })} /></View>
              <View style={{ flex: 1 }}><Field label={t('Longitude')} keyboardType="decimal-pad" value={destForm.lng} onChangeText={(v) => setDestForm({ ...destForm, lng: v })} /></View>
            </Row>
            <Button small title={t('Add destination')} disabled={!destForm.name} onPress={async () => {
              try {
                await api.post('/admin/destinations', { name: destForm.name, nameAr: destForm.nameAr || undefined, address: destForm.address || undefined, lat: parseNum(destForm.lat), lng: parseNum(destForm.lng) });
              } catch (e) { notifyUser(t('Could not add'), errorMessage(e)); return; }
              setDestForm({ name: '', nameAr: '', address: '', lat: '', lng: '' });
              await reloadAll();
            }} />
          </Card>
        </>
      )}
    </Screen>
  );
}
