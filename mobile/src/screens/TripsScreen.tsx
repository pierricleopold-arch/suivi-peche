// Liste des sorties : les miennes et celles qu'on m'a partagées.
// Toucher une sortie ouvre sa fiche ; « Sélectionner » permet d'en partager plusieurs d'un coup.
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { COLORS, isCloudConfigured } from '../config';
import * as db from '../db';
import { catchesSummary, computeStats, fmt1, formatDateTime, formatDuration, parseCatches } from '../geo';
import { Btn } from '../components/ui';
import ShareModal, { type ShareRequest } from '../components/ShareModal';
import type { TripRef } from '../components/TripSheet';

type Props = {
  onOpen: (t: TripRef) => void;
  onView: (t: TripRef) => void;
  dataVersion: number;
  onDataChanged: () => void;
};

type Item = {
  id: string;
  shared: boolean;
  name: string;
  started_at: number;
  owner: string | null;
  durationMs: number;
  distanceNm: number;
  prises: string;
  description: string | null;
  photos: number;
  syncState: 'active' | 'online' | 'pending' | '';
};

export default function TripsScreen({ onOpen, onView, dataVersion, onDataChanged }: Props) {
  const [own, setOwn] = useState<Item[]>([]);
  const [shared, setShared] = useState<Item[]>([]);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shareReq, setShareReq] = useState<ShareRequest | null>(null);

  const load = useCallback(() => {
    const th = db.getThresholds();
    const activeId = db.getMeta('active_trip');
    setOwn(
      db.listTrips().map((t) => {
        const st = computeStats(db.getTripPoints(t.id), th);
        return {
          id: t.id,
          shared: false,
          name: t.name ?? 'Sortie',
          started_at: t.started_at,
          owner: null,
          durationMs: st.durationMs,
          distanceNm: st.distanceNm,
          prises: catchesSummary(parseCatches(t.catches)),
          description: t.description,
          photos: t.n_photos,
          syncState: t.id === activeId ? 'active' : !isCloudConfigured ? '' : t.synced === 1 && t.n_unsynced === 0 ? 'online' : 'pending',
        };
      }),
    );
    setShared(
      db.listSharedTrips().map((t) => {
        const st = computeStats(db.getSharedTripPoints(t.id), th);
        return {
          id: t.id,
          shared: true,
          name: t.name ?? 'Sortie',
          started_at: t.started_at,
          owner: t.owner_pseudo,
          durationMs: st.durationMs,
          distanceNm: st.distanceNm,
          prises: catchesSummary(parseCatches(t.catches)),
          description: t.description,
          photos: t.n_photos,
          syncState: '',
        };
      }),
    );
  }, []);

  useEffect(load, [load, dataVersion]);

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const sections = [{ title: `Mes sorties (${own.length})`, data: own }];
  if (shared.length && !selecting) sections.push({ title: `Partagées avec moi (${shared.length})`, data: shared });

  return (
    <View style={styles.container}>
      {isCloudConfigured && own.length > 0 && (
        <View style={styles.toolbar}>
          {selecting ? (
            <>
              <Btn label="Annuler" outline onPress={stopSelecting} style={styles.toolBtn} />
              <Text style={styles.toolText}>{selected.size} sélectionnée(s)</Text>
              <Btn
                label={`Partager (${selected.size})`}
                color={COLORS.sea}
                disabled={selected.size === 0}
                onPress={() =>
                  setShareReq({ tripIds: [...selected], waypointIds: [], label: `${selected.size} sortie(s)` })
                }
                style={styles.toolBtn}
              />
            </>
          ) : (
            <Btn label="Sélectionner pour partager" outline color={COLORS.sea} onPress={() => setSelecting(true)} style={{ flex: 1 }} />
          )}
        </View>
      )}
      <SectionList
        sections={sections}
        keyExtractor={(r) => (r.shared ? 's' : 'o') + r.id}
        contentContainerStyle={{ padding: 12, gap: 10 }}
        stickySectionHeadersEnabled={false}
        renderSectionHeader={({ section }) => <Text style={styles.section}>{section.title}</Text>}
        ListEmptyComponent={<Text style={styles.empty}>Aucune sortie pour l'instant.{'\n'}Appuie sur « Démarrer la sortie » sur la carte.</Text>}
        renderItem={({ item: r }) => {
          const isSel = selected.has(r.id);
          return (
            <Pressable
              onPress={() => (selecting ? !r.shared && toggle(r.id) : onOpen({ id: r.id, shared: r.shared }))}
              onLongPress={() => {
                if (!r.shared && isCloudConfigured) {
                  setSelecting(true);
                  toggle(r.id);
                }
              }}
              style={({ pressed }) => [styles.card, r.shared && styles.cardShared, isSel && styles.cardSel, pressed && { opacity: 0.85 }]}
            >
              <View style={styles.headRow}>
                {selecting && !r.shared && (
                  <View style={[styles.check, isSel && styles.checkOn]}>{isSel && <Text style={styles.checkMark}>✓</Text>}</View>
                )}
                <Text style={styles.name} numberOfLines={1}>
                  {r.name}
                </Text>
                {r.syncState === 'active' && <Text style={[styles.badge, { color: COLORS.stop }]}>● en cours</Text>}
                {r.syncState === 'online' && <Text style={[styles.badge, { color: COLORS.start }]}>☁︎ en ligne</Text>}
                {r.syncState === 'pending' && <Text style={[styles.badge, { color: COLORS.muted }]}>⏳ à envoyer</Text>}
              </View>
              <Text style={styles.meta}>
                {formatDateTime(r.started_at)}
                {r.owner ? `  ·  @${r.owner}` : ''}
              </Text>
              <Text style={styles.meta}>
                {formatDuration(r.durationMs)} · {fmt1(r.distanceNm)} NM{r.photos ? ` · ${r.photos} photo${r.photos > 1 ? 's' : ''}` : ''}
              </Text>
              {r.prises ? <Text style={styles.prises}>🐟 {r.prises}</Text> : null}
              {r.description ? (
                <Text style={styles.desc} numberOfLines={2}>
                  {r.description}
                </Text>
              ) : null}
              {!selecting && (
                <View style={styles.actions}>
                  <Btn label="Voir sur la carte" onPress={() => onView({ id: r.id, shared: r.shared })} style={styles.action} />
                  <Btn label="Fiche, prises, photos" outline onPress={() => onOpen({ id: r.id, shared: r.shared })} style={styles.action} />
                </View>
              )}
            </Pressable>
          );
        }}
      />
      <ShareModal
        request={shareReq}
        onClose={() => {
          setShareReq(null);
          stopSelecting();
        }}
        onDone={onDataChanged}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 10 },
  toolBtn: { paddingHorizontal: 12, paddingVertical: 8 },
  toolText: { flex: 1, textAlign: 'center', fontWeight: '700', color: COLORS.text },
  section: { fontSize: 14, fontWeight: '800', color: COLORS.muted, marginTop: 6, textTransform: 'uppercase' },
  empty: { textAlign: 'center', color: COLORS.muted, marginTop: 60, fontSize: 16, lineHeight: 24 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: COLORS.border },
  cardShared: { borderLeftWidth: 5, borderLeftColor: COLORS.shared },
  cardSel: { borderColor: COLORS.sea, borderWidth: 2, backgroundColor: '#EEF4FF' },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  check: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: COLORS.sea, alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: COLORS.sea },
  checkMark: { color: '#fff', fontWeight: '900' },
  name: { flex: 1, fontSize: 17, fontWeight: '800', color: COLORS.text },
  desc: { marginTop: 4, fontSize: 14, fontStyle: 'italic', color: COLORS.text },
  badge: { fontSize: 13, fontWeight: '700' },
  meta: { fontSize: 14, color: COLORS.muted, marginTop: 3 },
  prises: { fontSize: 14, color: COLORS.text, marginTop: 5, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' },
  action: { paddingHorizontal: 12, paddingVertical: 8 },
});
