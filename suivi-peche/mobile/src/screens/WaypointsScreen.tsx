// Liste des points (waypoints) : les miens et ceux qu'on m'a partagés.
// « Sélectionner » permet d'en partager plusieurs d'un coup.
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { COLORS, isCloudConfigured } from '../config';
import * as db from '../db';
import { formatDateTime, formatLatLon, type Waypoint } from '../geo';
import { exportWaypointsGPX } from '../exporter';
import { getSharedWaypoints, type SharedWaypoint } from '../sync';
import { Btn } from '../components/ui';
import WaypointModal from '../components/WaypointModal';
import ShareModal, { type ShareRequest } from '../components/ShareModal';

type Props = {
  onShowOnMap: (lat: number, lon: number) => void;
  dataVersion: number;
  onDataChanged: () => void;
};

type Item = { kind: 'own'; w: Waypoint } | { kind: 'shared'; w: SharedWaypoint };

export default function WaypointsScreen({ onShowOnMap, dataVersion, onDataChanged }: Props) {
  const [own, setOwn] = useState<Waypoint[]>([]);
  const [shared, setShared] = useState<SharedWaypoint[]>([]);
  const [edit, setEdit] = useState<Waypoint | null>(null);
  const [shareReq, setShareReq] = useState<ShareRequest | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const load = useCallback(() => {
    setOwn(db.listWaypoints());
    setShared(getSharedWaypoints());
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

  const sections: { title: string; data: Item[] }[] = [
    { title: `Mes points (${own.length})`, data: own.map((w) => ({ kind: 'own' as const, w })) },
  ];
  if (shared.length && !selecting)
    sections.push({ title: `Partagés avec moi (${shared.length})`, data: shared.map((w) => ({ kind: 'shared' as const, w })) });

  return (
    <View style={styles.container}>
      {own.length > 0 && (
        <View style={styles.toolbar}>
          {selecting ? (
            <>
              <Btn label="Annuler" outline onPress={stopSelecting} style={styles.toolBtn} />
              <Text style={styles.toolText}>{selected.size} sélectionné(s)</Text>
              <Btn
                label={`Partager (${selected.size})`}
                color={COLORS.sea}
                disabled={selected.size === 0}
                onPress={() => setShareReq({ tripIds: [], waypointIds: [...selected], label: `${selected.size} point(s)` })}
                style={styles.toolBtn}
              />
            </>
          ) : (
            <>
              <Btn label="Exporter en GPX" outline onPress={() => exportWaypointsGPX().catch((e) => Alert.alert('Export', String(e)))} style={{ flex: 1 }} />
              {isCloudConfigured && (
                <Btn label="Sélectionner pour partager" outline color={COLORS.sea} onPress={() => setSelecting(true)} style={{ flex: 1.3 }} />
              )}
            </>
          )}
        </View>
      )}
      <SectionList
        sections={sections}
        keyExtractor={(it) => it.kind + it.w.id}
        contentContainerStyle={{ padding: 12, gap: 10 }}
        stickySectionHeadersEnabled={false}
        renderSectionHeader={({ section }) => <Text style={styles.section}>{section.title}</Text>}
        ListEmptyComponent={<Text style={styles.empty}>Aucun point.</Text>}
        renderItem={({ item }) => {
          const isSel = item.kind === 'own' && selected.has(item.w.id);
          return (
            <Pressable
              onPress={() => (selecting && item.kind === 'own' ? toggle(item.w.id) : undefined)}
              style={[styles.card, item.kind === 'shared' && styles.cardShared, isSel && styles.cardSel]}
            >
              <View style={styles.headRow}>
                {selecting && item.kind === 'own' && (
                  <View style={[styles.check, isSel && styles.checkOn]}>{isSel && <Text style={styles.checkMark}>✓</Text>}</View>
                )}
                <Text style={styles.name}>{item.w.name}</Text>
              </View>
              <Text style={styles.meta}>{formatLatLon(item.w.lat, item.w.lon)}</Text>
              {item.kind === 'own' ? (
                <Text style={styles.meta}>{formatDateTime(item.w.created_at)}</Text>
              ) : (
                <Text style={styles.meta}>Partagé par @{item.w.owner_pseudo ?? '?'}</Text>
              )}
              {item.w.note ? <Text style={styles.note}>{item.w.note}</Text> : null}
              {!selecting && (
                <View style={styles.actions}>
                  <Btn label="Voir sur la carte" onPress={() => onShowOnMap(item.w.lat, item.w.lon)} style={styles.action} />
                  {item.kind === 'own' && <Btn label="Modifier" outline onPress={() => setEdit(item.w)} style={styles.action} />}
                </View>
              )}
            </Pressable>
          );
        }}
      />

      <WaypointModal
        visible={!!edit}
        title="Modifier le point"
        lat={edit?.lat ?? 0}
        lon={edit?.lon ?? 0}
        initialName={edit?.name ?? ''}
        initialNote={edit?.note}
        onCancel={() => setEdit(null)}
        onSave={(name, note) => {
          if (edit) db.updateWaypoint(edit.id, name, note);
          setEdit(null);
          load();
          onDataChanged();
        }}
        onShare={
          isCloudConfigured && edit
            ? () => {
                const e = edit;
                setEdit(null);
                setShareReq({ tripIds: [], waypointIds: [e.id], label: e.name });
              }
            : undefined
        }
        onDelete={() => {
          if (!edit) return;
          const e = edit;
          Alert.alert('Supprimer ce point ?', e.name, [
            { text: 'Annuler', style: 'cancel' },
            {
              text: 'Supprimer',
              style: 'destructive',
              onPress: () => {
                db.deleteWaypoint(e.id);
                setEdit(null);
                load();
                onDataChanged();
              },
            },
          ]);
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
  empty: { textAlign: 'center', color: COLORS.muted, marginTop: 40, fontSize: 16 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: COLORS.border },
  cardShared: { borderLeftWidth: 5, borderLeftColor: COLORS.shared },
  cardSel: { borderColor: COLORS.sea, borderWidth: 2, backgroundColor: '#EEF4FF' },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  check: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: COLORS.sea, alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: COLORS.sea },
  checkMark: { color: '#fff', fontWeight: '900' },
  name: { flex: 1, fontSize: 17, fontWeight: '800', color: COLORS.text },
  meta: { fontSize: 14, color: COLORS.muted, marginTop: 3, fontVariant: ['tabular-nums'] },
  note: { fontSize: 15, color: COLORS.text, marginTop: 6 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 12 },
  action: { paddingHorizontal: 12, paddingVertical: 8 },
});
