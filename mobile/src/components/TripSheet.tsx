// Fiche d'une sortie : nom, description, récap (avec le point le plus loin),
// prises par espèce (nombre + poids), photos, partage, état de l'envoi en ligne.
// Les changements de nom / description / prises s'enregistrent avec « Valider ».
// Lecture seule pour une sortie partagée.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { supabase } from '../supabase';
import { getSyncStatus, listShares, onSyncStatus, signedPhotoUrls, syncAll, unshare, type ShareRow, type SyncStatus } from '../sync';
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
type Form = { name: string; description: string; rows: Row[] };

const toCatches = (rows: Row[]): Catch[] =>
  cleanCatches(rows.map((r) => ({ id: r.id, name: r.name, n: parseNumberInput(r.n), kg: parseNumberInput(r.kg) })));
const formKey = (f: Form) => JSON.stringify({ n: f.name.trim(), d: f.description.trim(), c: toCatches(f.rows) });

function buildForm(row: { name: string | null; description: string | null; catches: string }): Form {
  const catches = parseCatches(row.catches);
  const species = db.getSpecies();
  const byId = new Map(catches.map((c) => [c.id, c]));
  const fmt = (c?: Catch) => ({ n: c?.n != null ? String(c.n) : '', kg: c?.kg != null ? String(c.kg).replace('.', ',') : '' });
  const rows: Row[] = species.map((s) => ({ id: s.id, name: s.name, ...fmt(byId.get(s.id)) }));
  // espèces retirées de la liste mais présentes sur cette sortie
  for (const c of catches) if (!species.some((s) => s.id === c.id)) rows.push({ id: c.id, name: c.name, ...fmt(c) });
  return { name: row.name ?? '', description: row.description ?? '', rows };
}

export default function TripSheet({ trip, onClose, onShowOnMap, onChanged }: Props) {
  const own = !!trip && !trip.shared;
  const [version, setVersion] = useState(0);
  const [form, setForm] = useState<Form>({ name: '', description: '', rows: [] });
  const savedKey = useRef('');
  const [justSaved, setJustSaved] = useState(false);
  const [viewer, setViewer] = useState<{ uri: string; id?: string } | null>(null);
  const [shareReq, setShareReq] = useState<ShareRequest | null>(null);
  const [shares, setShares] = useState<ShareRow[] | null>(null);
  const [remoteUrls, setRemoteUrls] = useState<Map<string, string>>(new Map());
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [sync, setSync] = useState<SyncStatus>(getSyncStatus());
  const [logged, setLogged] = useState(false);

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
    // version / sync : relire après une modification ou un envoi
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip, version, sync.at]);

  const localPhotos = useMemo(() => (trip && own ? db.listPhotos(trip.id) : []), [trip, own, version]);
  const sharedPhotos = useMemo(() => (trip && !own ? db.listSharedPhotos(trip.id) : []), [trip, own, version]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const upload = useMemo(() => (trip && own ? db.tripUploadState(trip.id) : null), [trip, own, version, sync]);

  // (ré)initialiser le formulaire à l'ouverture
  useEffect(() => {
    if (!trip) return;
    const row = trip.shared ? db.getSharedTrip(trip.id) : db.getTrip(trip.id);
    if (!row) return;
    const f = buildForm(row);
    setForm(f);
    savedKey.current = formKey(f);
    setJustSaved(false);
    setShares(null);
    setRemoteUrls(new Map());
  }, [trip]);

  // suivre les envois en ligne
  useEffect(() => onSyncStatus(setSync), []);
  useEffect(() => {
    supabase?.auth.getSession().then(({ data: d }) => setLogged(!!d.session));
  }, [trip]);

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

  const dirty = own && formKey(form) !== savedKey.current;

  // nom / description corrigés sur le site (arrivés par la synchro) : on les affiche
  // si rien n'est en cours de saisie
  const rowSig = data ? `${data.row.name}|${data.row.description}|${data.row.catches}` : '';
  useEffect(() => {
    if (!trip || !own || dirty) return;
    const row = db.getTrip(trip.id);
    if (!row) return;
    const f = buildForm(row);
    if (formKey(f) !== savedKey.current) {
      setForm(f);
      savedKey.current = formKey(f);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowSig]);

  const save = useCallback((): boolean => {
    if (!trip || !own) return false;
    const row = db.getTrip(trip.id);
    if (!row) return false;
    const name = form.name.trim() || 'Sortie';
    const description = form.description.trim() || null;
    if (name !== (row.name ?? '') || description !== (row.description ?? null)) db.setTripDetails(trip.id, name, description);
    const catches = toCatches(form.rows);
    if (JSON.stringify(catches) !== JSON.stringify(cleanCatches(parseCatches(row.catches)))) db.setTripCatches(trip.id, catches);
    const f = { ...form, name };
    setForm(f);
    savedKey.current = formKey(f);
    setJustSaved(true);
    setTimeout(() => setJustSaved(false), 2500);
    setVersion((v) => v + 1);
    onChanged();
    syncAll().catch(() => undefined); // envoi en ligne tout de suite si le réseau passe
    return true;
  }, [trip, own, form, onChanged]);

  /** Avant de quitter la fiche : proposer d'enregistrer si besoin. */
  const leave = (then: () => void) => {
    if (!dirty) return then();
    Alert.alert('Enregistrer les modifications ?', 'Tu as modifié le nom, la description ou les prises sans valider.', [
      { text: 'Annuler', style: 'cancel' },
      { text: 'Ne pas enregistrer', style: 'destructive', onPress: then },
      {
        text: 'Enregistrer',
        onPress: () => {
          save();
          then();
        },
      },
    ]);
  };

  if (!trip || !data) return null;
  const { stats } = data;
  const setRow = (i: number, key: 'n' | 'kg', v: string) =>
    setForm((f) => ({
      ...f,
      rows: f.rows.map((r, j) => (j === i ? { ...r, [key]: key === 'n' ? v.replace(/\D/g, '') : v.replace(/[^0-9,.]/g, '') } : r)),
    }));

  const addPhoto = async (src: 'camera' | 'library') => {
    const n = await addPhotos(trip.id, src);
    if (n) {
      setVersion((v) => v + 1);
      onChanged();
      syncAll().catch(() => undefined);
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
          syncAll().catch(() => undefined);
          onClose();
        },
      },
    ]);

  const isActive = db.getMeta('active_trip') === trip.id;

  // ---------------------------------------------------------------- état de l'envoi
  let uploadText = '';
  let uploadColor = COLORS.muted;
  let canSend = false;
  if (own && upload) {
    const parts: string[] = [];
    if (upload.photos) parts.push(`${upload.photos} photo${upload.photos > 1 ? 's' : ''}`);
    if (upload.points) parts.push(`${upload.points} point${upload.points > 1 ? 's' : ''} GPS`);
    if (upload.trip && parts.length === 0) parts.push('les dernières modifications');
    if (!isCloudConfigured) uploadText = '📱 Enregistré sur le téléphone (synchronisation non configurée)';
    else if (!logged) uploadText = '📱 Enregistré sur le téléphone. Connecte-toi (onglet Compte) pour l’envoyer en ligne.';
    else if (sync.running) {
      uploadText = '⏳ Envoi en cours…';
      uploadColor = COLORS.sea;
    } else if (parts.length === 0) {
      uploadText = '☁︎ Tout est en ligne';
      uploadColor = COLORS.start;
    } else {
      const err = sync.last && !sync.last.ok ? ` (${sync.last.message.replace(/^Erreur : /, '')})` : '';
      uploadText = `⏳ À envoyer : ${parts.join(', ')}${err}`;
      uploadColor = sync.last && !sync.last.ok ? COLORS.stop : COLORS.fishing;
      canSend = true;
    }
  }

  return (
    <Modal visible animationType="slide" onRequestClose={() => leave(onClose)} presentationStyle="fullScreen">
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <View style={styles.header}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {own ? form.name || 'Sortie' : data.row.name ?? 'Sortie'}
          </Text>
          <CloseButton onPress={() => leave(onClose)} />
        </View>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
            <Text style={styles.meta}>
              {formatDateTime(data.row.started_at)}
              {data.owner ? `  ·  partagée par @${data.owner}` : ''}
              {isActive ? '  ·  en cours' : ''}
            </Text>

            {own && (
              <View style={[styles.uploadBox, { borderColor: uploadColor }]}>
                <Text style={[styles.uploadText, { color: uploadColor }]}>{uploadText}</Text>
                {canSend && (
                  <Pressable onPress={() => syncAll().catch(() => undefined)} hitSlop={8}>
                    <Text style={styles.uploadBtn}>Envoyer maintenant</Text>
                  </Pressable>
                )}
              </View>
            )}

            {own ? (
              <>
                <Text style={styles.label}>Nom de la sortie</Text>
                <Field value={form.name} onChangeText={(v) => setForm((f) => ({ ...f, name: v }))} maxLength={80} />
                <Text style={styles.label}>Description</Text>
                <Field
                  value={form.description}
                  onChangeText={(v) => setForm((f) => ({ ...f, description: v }))}
                  multiline
                  maxLength={1000}
                  placeholder="Météo, mer, coin, leurres, remarques…"
                  style={styles.descInput}
                />
              </>
            ) : data.row.description ? (
              <Text style={styles.descText}>{data.row.description}</Text>
            ) : null}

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
              <Btn label="Voir sur la carte" onPress={() => leave(() => onShowOnMap(trip))} style={styles.action} />
              <Btn label="GPX" outline onPress={() => exportTripGPX(trip.id, !own).catch((e) => Alert.alert('Export', String(e)))} style={styles.action} />
              {own && isCloudConfigured && (
                <Btn
                  label="Partager"
                  outline
                  color={COLORS.sea}
                  onPress={() => leave(() => setShareReq({ tripIds: [trip.id], waypointIds: [], label: form.name || 'Sortie' }))}
                  style={styles.action}
                />
              )}
            </View>

            {/* Prises */}
            <Text style={styles.section}>Prises</Text>
            <View style={styles.catchHead}>
              <Text style={[styles.catchName, styles.headCell]}>Espèce</Text>
              <Text style={[styles.catchCellHead, styles.headCell]}>Nombre</Text>
              <Text style={[styles.catchCellHead, styles.headCell]}>Poids (kg)</Text>
            </View>
            {(own ? form.rows : buildForm(data.row).rows).map((r, i) => (
              <View key={r.id} style={styles.catchRow}>
                <Text style={styles.catchName}>{r.name}</Text>
                {own ? (
                  <>
                    <Field value={r.n} onChangeText={(v) => setRow(i, 'n', v)} keyboardType="number-pad" placeholder="0" style={styles.catchInput} maxLength={4} />
                    <Field value={r.kg} onChangeText={(v) => setRow(i, 'kg', v)} keyboardType="decimal-pad" placeholder="0" style={styles.catchInput} maxLength={7} />
                  </>
                ) : (
                  <>
                    <Text style={styles.catchValue}>{r.n || '—'}</Text>
                    <Text style={styles.catchValue}>{r.kg || '—'}</Text>
                  </>
                )}
              </View>
            ))}

            {/* Photos (enregistrées dès qu'on les ajoute) */}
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
                    {p.synced ? <Text style={styles.thumbBadge}>☁︎</Text> : <Text style={[styles.thumbBadge, styles.thumbPending]}>⏳</Text>}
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
            {own && localPhotos.length > 0 && <Text style={styles.small}>☁︎ = en ligne · ⏳ = pas encore envoyée</Text>}
            {own && localPhotos.length === 0 && <Text style={styles.small}>Aucune photo. Les photos sont enregistrées dès qu'on les ajoute.</Text>}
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

          {/* Barre « Valider » toujours visible en bas */}
          {own && (
            <View style={styles.saveBar}>
              <Text style={[styles.saveText, { color: dirty ? COLORS.fishing : COLORS.start }]} numberOfLines={2}>
                {dirty ? 'Modifications non enregistrées' : justSaved ? '✓ Enregistré sur le téléphone' : '✓ Tout est enregistré'}
              </Text>
              <Btn
                label={dirty ? '✓  Valider' : justSaved ? '✓ Enregistré' : 'Enregistré'}
                color={COLORS.start}
                outline={!dirty}
                disabled={!dirty}
                onPress={() => save()}
                style={styles.saveBtn}
              />
            </View>
          )}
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
                        syncAll().catch(() => undefined);
                      },
                    },
                  ]);
                }}
              />
            </View>
          )}
        </View>
      </Modal>

      <ShareModal
        request={shareReq}
        onClose={() => {
          setShareReq(null);
          if (own) listShares({ tripId: trip.id }).then(setShares);
        }}
      />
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
  body: { padding: 16, paddingBottom: 40 },
  meta: { fontSize: 14, color: COLORS.muted },
  uploadBox: { marginTop: 10, borderWidth: 1.5, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#fff' },
  uploadText: { fontSize: 14, fontWeight: '700' },
  uploadBtn: { fontSize: 14, fontWeight: '800', color: COLORS.sea, marginTop: 6 },
  label: { fontSize: 13, fontWeight: '700', color: COLORS.muted, marginTop: 14, marginBottom: 4 },
  descInput: { minHeight: 90, textAlignVertical: 'top' },
  descText: { fontSize: 15, color: COLORS.text, marginTop: 12, lineHeight: 21, backgroundColor: '#fff', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: COLORS.border },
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
  thumbBadge: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    backgroundColor: 'rgba(255,255,255,0.9)',
    borderRadius: 8,
    paddingHorizontal: 4,
    fontSize: 12,
    color: COLORS.start,
    overflow: 'hidden',
  },
  thumbPending: { color: COLORS.fishing },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  small: { fontSize: 13, color: COLORS.muted, marginTop: 6 },
  shareRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 },
  shareName: { fontSize: 16, fontWeight: '700', color: COLORS.text },
  unshare: { fontSize: 14, fontWeight: '700', color: COLORS.stop },
  saveBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#fff',
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  saveText: { flex: 1, fontSize: 14, fontWeight: '700' },
  saveBtn: { paddingHorizontal: 20, paddingVertical: 14, minWidth: 140 },
  viewer: { flex: 1, backgroundColor: '#000' },
  viewerImg: { flex: 1, width: '100%' },
  viewerTop: { position: 'absolute', top: 50, right: 20 },
  viewerBottom: { position: 'absolute', bottom: 40, left: 20, right: 20 },
});
