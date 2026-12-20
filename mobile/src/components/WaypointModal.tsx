import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { COLORS } from '../config';
import { formatLatLon } from '../geo';
import { Btn } from './ui';

type Props = {
  visible: boolean;
  title: string;
  lat: number;
  lon: number;
  initialName: string;
  initialNote?: string | null;
  onSave: (name: string, note: string | null) => void;
  onCancel: () => void;
  onDelete?: () => void;
  onShare?: () => void;
};

export default function WaypointModal(p: Props) {
  const [name, setName] = useState(p.initialName);
  const [note, setNote] = useState(p.initialNote ?? '');

  useEffect(() => {
    if (p.visible) {
      setName(p.initialName);
      setNote(p.initialNote ?? '');
    }
  }, [p.visible, p.initialName, p.initialNote]);

  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={p.onCancel}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>{p.title}</Text>
          <Text style={styles.coords}>{formatLatLon(p.lat, p.lon)}</Text>
          <Text style={styles.label}>Nom</Text>
          <TextInput value={name} onChangeText={setName} style={styles.input} selectTextOnFocus autoFocus />
          <Text style={styles.label}>Note (facultatif)</Text>
          <TextInput
            value={note}
            onChangeText={setNote}
            style={[styles.input, { height: 70 }]}
            multiline
            placeholder="Profondeur, espèce, appât…"
          />
          <View style={styles.row}>
            <Btn label="Annuler" outline onPress={p.onCancel} style={{ flex: 1 }} />
            <Btn
              label="Enregistrer"
              color={COLORS.start}
              onPress={() => p.onSave(name.trim() || 'Point', note.trim() || null)}
              style={{ flex: 1 }}
            />
          </View>
          {(p.onDelete || p.onShare) && (
            <View style={[styles.row, { marginTop: 8 }]}>
              {p.onShare && <Btn label="Partager" outline color={COLORS.sea} onPress={p.onShare} style={{ flex: 1 }} />}
              {p.onDelete && <Btn label="Supprimer" outline color={COLORS.stop} onPress={p.onDelete} style={{ flex: 1 }} />}
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 20 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 18 },
  title: { fontSize: 20, fontWeight: '800', color: COLORS.text },
  coords: { fontSize: 14, color: COLORS.muted, marginTop: 4, marginBottom: 10, fontVariant: ['tabular-nums'] },
  label: { fontSize: 13, fontWeight: '700', color: COLORS.muted, marginTop: 8, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: COLORS.text,
    textAlignVertical: 'top',
  },
  row: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
