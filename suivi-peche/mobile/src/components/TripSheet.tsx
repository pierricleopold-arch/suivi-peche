// Fiche d'une sortie : récap (avec le point le plus loin), prises par espèce
// (nombre + poids), photos, partage. Lecture seule pour une sortie partagée.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS, isCloudConfigured } from '../config';
import * as db from '../db';
import {
  cleanCatches,
  computeStats,
  fmt1,
  formatDateTime,
  formatDuration,
  formatLatLon,
  formatTime,
  parseCatches,
  parseNumberInput,
  type Catch,
} from '../geo';
import { exportTripGPX } from '../exporter';
import { addPhotos } from '../photos';
import { listShares, signedPhotoUrls, unshare, type ShareRow } from '../sync';
import { Btn, CloseButton, Field, KeyboardDoneBar } from './ui';
import ShareModal, { type ShareRequest } from './ShareModal';

export type TripRef = { id: string; shared: boolean };

type Props = {
  trip: TripRef | null;
  onClose: () => void;
  onShowOnMap: (t: TripRef) => void;
  onChanged: () => void;
};

type Row = { id: number; name: string; n: string; kg: string };

export default function TripSheet({ trip, onClose, onShowOnMap, onChanged }: Props) {
  const own = !!trip && !trip.shared;
  const [version, setVersion] = useState(0);
  const [name, setName] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [viewer, setViewer] = useState<{ uri: string; id?: string } | null>(null);
  const [shareReq, setShareReq] = useState<ShareRequest | null>(null);
  const [shares, setShares] = useState<ShareRow[] | null>(null);
  const [remoteUrls, setRemoteUrls] = useState<Map<string, string>>(new Map());
  const [loadingPhotos, setLoadingPhotos] = useState(false);

  const data = useMemo(() => {
    if (!trip) return null;
    const row = trip.shared ? db.getSharedTrip(trip.id) : db.getTrip(trip.id);
    if (!row) return null;
    const pts = trip.shared ? db.getSharedTripPoints(trip.id) : db.getTripPoints(trip.id);
    return {
      row,
      owner: trip.shared ? (row as db.SharedTripRow).owner_pseudo : null,
      stats: computeStats(pts, db.getThresholds()),
      catches: parseCatches(row.catches),
    };
    // version : relire après une modification
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip, version]);

  const localPhotos = useMemo(() => (trip && own ? db.listPhotos(trip.id) : []), [trip, own, version]);
  const sharedPhotos = useMemo(() => (trip && !own ? db.listSharedPhotos(trip.id) : []), [trip, own, version]);

  // (ré)initialiser le formulaire à l'ouverture
  useEffect(() => {
    if (!trip || !data) return;
    setName(data.row.name ?? '');
    const species = db.getSpecies();
    const byId = new Map(data.catches.map((c) => [c.id, c]));
    const list: Row[] = species.map((s) => {
      const c = byId.get(s.id);
      return { id: s.id, name: s.name, n: c?.n != null ? String(c.n) : '', kg: c?.kg != null ? String(c.kg).replace('.', ',') : '' };
    });
    // espèces retirées de la liste mais présentes sur cette sortie
    for (const c of data.catches) if (!species.some((s) => s.id === c.id)) list.push({ id: c.id, name: c.name, n: c.n != null ? String(c.n) : '', kg: c.kg != null ? String(c.kg).replace('.', ',') : '' });
    setRows(list);
    setShares(null);
    setRemoteUrls(new Map());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip?.id]);

  // partages (en ligne) et photos partagées
  useEffect(() => {
    if (!trip) return;
    let alive = true;
    if (own && isCloudConfigured) listShares({ tripId: trip.id }).then((s) => alive && setShares(s));
    if (!own && sharedPhotos.length) {
      setLoadingPhotos(true);
      signedPhotoUrls(sharedPhotos.map((p) => p.path)).then((m) => {
        if (alive) {
          setRemoteUrls(m);
          setLoadingPhotos(false);
        }
      });
    }
    return () => {
      alive = false;
    };
  }, [trip, own, sharedPhotos]);

  const save = useCallback(() => {
    if (!trip || !own || !data) return;
    const catches: Catch[] = cleanCatches(rows.map((r) => ({ id: r.id, name: r.name, n: parseNumberInput(r.n), kg: parseNumberInput(r.kg) })));
    const before = JSON.stringify(cleanCatches(data.catches));
    let changed = false;
    if (JSON.stringify(catches) !== before) {
      db.setTripCatches(trip.id, catches);
      changed = true;
    }
    const n = name.trim() || 'Sortie';
    if (n !== (data.row.name ?? '')) {
      db.renameTrip(trip.id, n);
      changed = true;
    }
    if (changed) onChanged();
  }, [trip, own, data, rows, name, onChanged]);

  const close = () => {
    save();
    onClose();
  };

  if (!trip || !data) return null;
  const { stats } = data;
  const setRow = (i: number, key: 'n' | 'kg', v: string) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [key]: key === 'n' ? v.replace(/\D/g, '') : v.replace(/[^0-9,.]/g, '') } : r)));

  const addPhoto = async (src: 'camera' | 'library') => {
    save();
    const n = await addPhotos(trip.id, src);
    if (n) {
      setVersion((v) => v + 1);
      onChanged();
    }
  };

  const confirmDelete = () =>
    Alert.alert('Supprimer cette sortie ?', `${data.row.name}\nLa trace, les prises et les photos seront aussi effacées en ligne.`, [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Supprimer',
        style: 'destructive',
        onPress: () => {
          db.deleteTrip(trip.id);
          onChanged();
          onClose();
        },
      },
    ]);

  const isActive = db.getMeta('active_trip') === trip.id;

  return (
    <Modal visible animationType="slide" onRequestClose={close} presentationStyle="fullScreen">
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <View style={styles.header}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {data.row.name ?? 'Sortie'}
          </Text>
          <CloseButton onPress={close} />
        </View>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
            <Text style={styles.meta}>
              {formatDateTime(data.row.started_at)}
              {data.owner ? `  ·  partagée par @${data.owner}` : ''}
              {isActive ? '  ·  en cours' : ''}
            </Text>

            {own && (
              <>
                <Text style={styles.label}>Nom de la sortie</Text>
                <Field value={name} onChangeText={setName} onEndEditing={save} />
              </>
            )}

            {/* Récap */}
            <View style={styles.grid}>
              <Stat label="Durée" value={formatDuration(stats.durationMs)} />
              <Stat label="Distance" value={`${fmt1(stats.distanceNm)} NM`} />
              <Stat label="Vitesse moy." value={`${fmt1(stats.avgSpeedKn)} nd`} />
              <Stat label="Vitesse max" value={`${fmt1(stats.maxSpeedKn)} nd`} />
              <Stat label="En pêche" value={formatDuration(stats.timeByMode.PECHE)} color={COLORS.fishing} />
              <Stat label="En route" value={formatDuration(stats.timeByMode.ROUTE)} color={COLORS.sea} />
              <Stat label="À l'arrêt" value={formatDuration(stats.timeByMode.ARRET)} color={COLORS.stopped} />
              <Stat label="Points GPS" value={String(stats.points)} />
            </View>
            {stats.farthest && (
              <View style={styles.farCard}>
                <Text style={styles.farTitle}>★ Le plus loin : {fmt1(stats.farthest.distanceNm)} NM du départ</Text>
                <Text style={styles.farSub}>
                  à {formatTime(stats.farthest.point.ts)} · {formatLatLon(stats.farthest.point.lat, stats.farthest.point.lon)}
                </Text>
              </View>
            )}

            <View style={styles.actions}>
              <Btn label="Voir sur la carte" onPress={() => { save(); onShowOnMap(trip); }} style={styles.action} />
              <Btn label="GPX" outline onPress={() => exportTripGPX(trip.id, !own).catch((e) => Alert.alert('Export', String(e)))} style={styles.action} />
              {own && isCloudConfigured && (
                <Btn label="Partager" outline color={COLORS.sea} onPress={() => { save(); setShareReq({ tripIds: [trip.id], waypointIds: [], label: data.row.name ?? 'Sortie' }); }} style={styles.action} />
              )}
            </View>

            {/* Prises */}
            <Text style={styles.section}>Prises</Text>
            <View style={styles.catchHead}>
              <Text style={[styles.catchName, styles.headCell]}>Espèce</Text>
              <Text style={[styles.catchCellHead, styles.headCell]}>Nombre</Text>
              <Text style={[styles.catchCellHead, styles.headCell]}>Poids (kg)</Text>
            </View>
            {rows.map((r, i) => (
              <View key={r.id} style={styles.catchRow}>
                <Text style={styles.catchName}>{r.name}</Text>
                {own ? (
                  <>
                    <Field value={r.n} onChangeText={(v) => setRow(i, 'n', v)} onEndEditing={save} keyboardType="number-pad" placeholder="0" style={styles.catchInput} maxLength={4} />
                    <Field value={r.kg} onChangeText={(v) => setRow(i, 'kg', v)} onEndEditing={save} keyboardType="decimal-pad" placeholder="0" style={styles.catchInput} maxLength={7} />
                  </>
                ) : (
                  <>
                    <Text style={styles.catchValue}>{r.n || '—'}</Text>
                    <Text style={styles.catchValue}>{r.kg || '—'}</Text>
                  </>
                )}
              </View>
            ))}

            {/* Photos */}
            <Text style={styles.section}>Photos</Text>
            {own && (
              <View style={styles.actions}>
                <Btn label="📷  Prendre une photo" outline onPress={() => addPhoto('camera')} style={styles.action} />
                <Btn label="🖼  Galerie" outline onPress={() => addPhoto('library')} style={styles.action} />
              </View>
            )}
            <View style={styles.photoGrid}>
              {own &&
                localPhotos.map((p) => (
                  <Pressable key={p.id} onPress={() => setViewer({ uri: p.local_uri, id: p.id })}>
                    <Image source={{ uri: p.local_uri }} style={styles.thumb} />
                  </Pressable>
                ))}
              {!own &&
                sharedPhotos.map((p) => {
                  const uri = remoteUrls.get(p.path);
                  return uri ? (
                    <Pressable key={p.id} onPress={() => setViewer({ uri })}>
                      <Image source={{ uri }} style={styles.thumb} />
                    </Pressable>
                  ) : (
                    <View key={p.id} style={[styles.thumb, styles.thumbEmpty]}>
                      <Text style={styles.small}>{loadingPhotos ? '…' : 'hors ligne'}</Text>
                    </View>
                  );
                })}
            </View>
            {own && localPhotos.length === 0 && <Text style={styles.small}>Aucune photo.</Text>}
            {!own && sharedPhotos.length === 0 && <Text style={styles.small}>Aucune photo.</Text>}

            {/* Partages */}
            {own && isCloudConfigured && shares && shares.length > 0 && (
              <>
                <Text style={styles.section}>Partagée avec</Text>
                {shares.map((s) => (
                  <View key={s.id} style={styles.shareRow}>
                    <Text style={styles.shareName}>@{s.pseudo}</Text>
                    <Pressable
                      hitSlop={10}
                      onPress={async () => {
                        const err = await unshare(s.id);
                        if (err) Alert.alert('Erreur', err);
                        else setShares((l) => (l ?? []).filter((x) => x.id !== s.id));
                      }}
                    >
                      <Text style={styles.unshare}>Retirer ✕</Text>
                    </Pressable>
                  </View>
                ))}
              </>
            )}

            {own && !isActive && (
              <Btn label="Supprimer la sortie" outline color={COLORS.stop} onPress={confirmDelete} style={{ marginTop: 28 }} />
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
      <KeyboardDoneBar />

      {/* Photo en grand */}
      <Modal visible={!!viewer} transparent animationType="fade" onRequestClose={() => setViewer(null)}>
        <View style={styles.viewer}>
          {viewer && <Image source={{ uri: viewer.uri }} style={styles.viewerImg} resizeMode="contain" />}
          <View style={styles.viewerTop}>
            <CloseButton onPress={() => setViewer(null)} light />
          </View>
          {own && viewer?.id && (
            <View style={styles.viewerBottom}>
              <Btn
                label="Supprimer la photo"
                color={COLORS.stop}
                onPress={() => {
                  const id = viewer.id!;
                  Alert.alert('Supprimer cette photo ?', undefined, [
                    { text: 'Annuler', style: 'cancel' },
                    {
                      text: 'Supprimer',
                      style: 'destructive',
                      onPress: () => {
                        db.deletePhoto(id);
                        setViewer(null);
                        setVersion((v) => v + 1);
                        onChanged();
                      },
                    },
                  ]);
                }}
              />
            </View>
          )}
        </View>
      </Modal>

      <ShareModal request={shareReq} onClose={() => { setShareReq(null); if (own) listShares({ tripId: trip.id }).then(setShares); }} />
    </Modal>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <View style={[styles.stat, color ? { borderLeftColor: color, borderLeftWidth: 4 } : null]}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerTitle: { flex: 1, fontSize: 19, fontWeight: '800', color: COLORS.text },
  body: { padding: 16, paddingBottom: 60 },
  meta: { fontSize: 14, color: COLORS.muted },
  label: { fontSize: 13, fontWeight: '700', color: COLORS.muted, marginTop: 14, marginBottom: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  stat: { backgroundColor: '#fff', borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10, width: '48%', borderWidth: 1, borderColor: COLORS.border },
  statValue: { fontSize: 17, fontWeight: '800', color: COLORS.text, fontVariant: ['tabular-nums'] },
  statLabel: { fontSize: 12, color: COLORS.muted, marginTop: 1 },
  farCard: { marginTop: 10, backgroundColor: '#FFF7E0', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#F2D27A' },
  farTitle: { fontSize: 15, fontWeight: '800', color: COLORS.text },
  farSub: { fontSize: 13, color: COLORS.muted, marginTop: 2, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  action: { paddingHorizontal: 12, paddingVertical: 9 },
  section: { fontSize: 14, fontWeight: '800', color: COLORS.muted, marginTop: 26, textTransform: 'uppercase' },
  catchHead: { flexDirection: 'row', alignItems: 'center', marginTop: 8 },
  headCell: { fontSize: 12, color: COLORS.muted, fontWeight: '700' },
  catchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  catchName: { flex: 1.2, fontSize: 16, fontWeight: '700', color: COLORS.text },
  catchCellHead: { flex: 1, textAlign: 'center' },
  catchInput: { flex: 1, textAlign: 'center', paddingVertical: 8, fontSize: 17 },
  catchValue: { flex: 1, textAlign: 'center', fontSize: 17, color: COLORS.text },
  photoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  thumb: { width: 96, height: 96, borderRadius: 8, backgroundColor: '#DDE3E8' },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  small: { fontSize: 13, color: COLORS.muted, marginTop: 6 },
  shareRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 },
  shareName: { fontSize: 16, fontWeight: '700', color: COLORS.text },
  unshare: { fontSize: 14, fontWeight: '700', color: COLORS.stop },
  viewer: { flex: 1, backgroundColor: '#000' },
  viewerImg: { flex: 1, width: '100%' },
  viewerTop: { position: 'absolute', top: 50, right: 20 },
  viewerBottom: { position: 'absolute', bottom: 40, left: 20, right: 20 },
});
