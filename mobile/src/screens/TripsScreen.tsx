// Liste des sorties : voir sur la carte, exporter en GPX, renommer, partager, supprimer.
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, Modal, StyleSheet, Text, TextInput, View } from 'react-native';
import { COLORS, isCloudConfigured } from '../config';
import * as db from '../db';
import { computeStats, formatDateTime, formatDuration } from '../geo';
import { exportTripGPX } from '../exporter';
import { Btn } from '../components/ui';
import ShareModal from '../components/ShareModal';

type Props = {
  onView: (tripId: string) => void;
  dataVersion: number;
  onDataChanged: () => void;
};

type Row = ReturnType<typeof db.listTrips>[number] & {
  durationMs: number;
  distanceNm: number;
  pecheMs: number;
};

export default function TripsScreen({ onView, dataVersion, onDataChanged }: Props) {
  const [rows, setRows] = useState<Row[]>([]);
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);
  const [share, setShare] = useState<{ tripId: string; label: string } | null>(null);
  const activeId = db.getMeta('active_trip');

  const load = useCallback(() => {
    setRows(
      db.listTrips().map((t) => {
        const st = computeStats(db.getTripPoints(t.id));
        return { ...t, durationMs: st.durationMs, distanceNm: st.distanceNm, pecheMs: st.timeByMode.PECHE };
      }),
    );
  }, []);

  useEffect(load, [load, dataVersion]);

  const confirmDelete = (r: Row) =>
    Alert.alert('Supprimer cette sortie ?', `${r.name}\nLa trace sera aussi effacée en ligne.`, [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Supprimer',
        style: 'destructive',
        onPress: () => {
          db.deleteTrip(r.id);
          load();
          onDataChanged();
        },
      },
    ]);

  return (
    <View style={styles.container}>
      <FlatList
        data={rows}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ padding: 12, gap: 12 }}
        ListEmptyComponent={<Text style={styles.empty}>Aucune sortie pour l'instant.{'\n'}Appuie sur « Démarrer la sortie » sur la carte.</Text>}
        renderItem={({ item: r }) => {
          const active = r.id === activeId;
          const synced = r.synced === 1 && r.n_unsynced === 0;
          return (
            <View style={styles.card}>
              <View style={styles.headRow}>
                <Text style={styles.name} numberOfLines={1}>
                  {r.name}
                </Text>
                <Text style={[styles.badge, { color: active ? COLORS.stop : synced ? COLORS.start : COLORS.muted }]}>
                  {active ? '● en cours' : !isCloudConfigured ? '' : synced ? '☁︎ en ligne' : '⏳ à envoyer'}
                </Text>
              </View>
              <Text style={styles.meta}>{formatDateTime(r.started_at)}</Text>
              <Text style={styles.meta}>
                {formatDuration(r.durationMs)} · {r.distanceNm.toFixed(1)} NM · pêche {formatDuration(r.pecheMs)} · {r.n_points} points
              </Text>
              <View style={styles.actions}>
                <Btn label="Voir" onPress={() => onView(r.id)} style={styles.action} />
                <Btn label="GPX" outline onPress={() => exportTripGPX(r.id).catch((e) => Alert.alert('Export', String(e)))} style={styles.action} />
                <Btn label="Nom" outline onPress={() => setRename({ id: r.id, name: r.name ?? '' })} style={styles.action} />
                {isCloudConfigured && (
                  <Btn label="Partager" outline color={COLORS.sea} onPress={() => setShare({ tripId: r.id, label: r.name ?? 'Sortie' })} style={styles.action} />
                )}
                {!active && <Btn label="✕" outline color={COLORS.stop} onPress={() => confirmDelete(r)} style={styles.actionSmall} />}
              </View>
            </View>
          );
        }}
      />

      <Modal visible={!!rename} transparent animationType="fade" onRequestClose={() => setRename(null)}>
        <View style={styles.backdrop}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>Renommer la sortie</Text>
            <TextInput
              value={rename?.name ?? ''}
              onChangeText={(t) => setRename((r) => (r ? { ...r, name: t } : r))}
              style={styles.input}
              autoFocus
              selectTextOnFocus
            />
            <View style={styles.actions}>
              <Btn label="Annuler" outline onPress={() => setRename(null)} style={{ flex: 1 }} />
              <Btn
                label="Enregistrer"
                color={COLORS.start}
                style={{ flex: 1 }}
                onPress={() => {
                  if (rename) db.renameTrip(rename.id, rename.name.trim() || 'Sortie');
                  setRename(null);
                  load();
                  onDataChanged();
                }}
              />
            </View>
          </View>
        </View>
      </Modal>

      <ShareModal item={share} onClose={() => setShare(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  empty: { textAlign: 'center', color: COLORS.muted, marginTop: 60, fontSize: 16, lineHeight: 24 },
  card: { backgroundColor: COLORS.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: COLORS.border },
  headRow: { flexDirection: 'row', alignItems: 'center' },
  name: { flex: 1, fontSize: 17, fontWeight: '800', color: COLORS.text },
  badge: { fontSize: 13, fontWeight: '700' },
  meta: { fontSize: 14, color: COLORS.muted, marginTop: 3 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' },
  action: { paddingHorizontal: 12, paddingVertical: 8 },
  actionSmall: { paddingHorizontal: 12, paddingVertical: 8, marginLeft: 'auto' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 20 },
  modal: { backgroundColor: '#fff', borderRadius: 16, padding: 18 },
  modalTitle: { fontSize: 18, fontWeight: '800', marginBottom: 12, color: COLORS.text },
  input: { borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
});
