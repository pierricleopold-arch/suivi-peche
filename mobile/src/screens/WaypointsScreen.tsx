// Liste des points (waypoints) : les miens et ceux qu'on m'a partagés.
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, SectionList, StyleSheet, Text, View } from 'react-native';
import { COLORS, isCloudConfigured } from '../config';
import * as db from '../db';
import { formatDateTime, formatLatLon, type Waypoint } from '../geo';
import { exportWaypointsGPX } from '../exporter';
import { getSharedWaypoints, type SharedWaypoint } from '../sync';
import { Btn } from '../components/ui';
import WaypointModal from '../components/WaypointModal';
import ShareModal from '../components/ShareModal';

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
  const [share, setShare] = useState<{ waypointId: string; label: string } | null>(null);

  const load = useCallback(() => {
    setOwn(db.listWaypoints());
    setShared(getSharedWaypoints());
  }, []);
  useEffect(load, [load, dataVersion]);

  const sections: { title: string; data: Item[] }[] = [
    { title: `Mes points (${own.length})`, data: own.map((w) => ({ kind: 'own' as const, w })) },
  ];
  if (shared.length) sections.push({ title: `Partagés avec moi (${shared.length})`, data: shared.map((w) => ({ kind: 'shared' as const, w })) });

  return (
    <View style={styles.container}>
      <SectionList
        sections={sections}
        keyExtractor={(it) => it.kind + it.w.id}
        contentContainerStyle={{ padding: 12, gap: 10 }}
        ListHeaderComponent={
          own.length ? (
            <Btn
              label="Exporter mes points en GPX"
              outline
              onPress={() => exportWaypointsGPX().catch((e) => Alert.alert('Export', String(e)))}
              style={{ marginBottom: 4 }}
            />
          ) : undefined
        }
        renderSectionHeader={({ section }) => <Text style={styles.section}>{section.title}</Text>}
        ListEmptyComponent={<Text style={styles.empty}>Aucun point.</Text>}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <Text style={styles.name}>{item.w.name}</Text>
            <Text style={styles.meta}>{formatLatLon(item.w.lat, item.w.lon)}</Text>
            {item.kind === 'own' ? (
              <Text style={styles.meta}>{formatDateTime(item.w.created_at)}</Text>
            ) : (
              <Text style={styles.meta}>Partagé par {item.w.owner_email ?? '?'}</Text>
            )}
            {item.w.note ? <Text style={styles.note}>{item.w.note}</Text> : null}
            <View style={styles.actions}>
              <Btn label="Voir sur la carte" onPress={() => onShowOnMap(item.w.lat, item.w.lon)} style={styles.action} />
              {item.kind === 'own' && <Btn label="Modifier" outline onPress={() => setEdit(item.w)} style={styles.action} />}
            </View>
          </View>
        )}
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
                setShare({ waypointId: e.id, label: e.name });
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
      <ShareModal item={share} onClose={() => setShare(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  section: { fontSize: 14, fontWeight: '800', color: COLORS.muted, marginTop: 8, textTransform: 'uppercase' },
  empty: { textAlign: 'center', color: COLORS.muted, marginTop: 40, fontSize: 16 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: COLORS.border },
  name: { fontSize: 17, fontWeight: '800', color: COLORS.text },
  meta: { fontSize: 14, color: COLORS.muted, marginTop: 3, fontVariant: ['tabular-nums'] },
  note: { fontSize: 15, color: COLORS.text, marginTop: 6 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 12 },
  action: { paddingHorizontal: 12, paddingVertical: 8 },
});
