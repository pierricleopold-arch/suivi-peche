import React, { useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { COLORS } from '../config';
import { shareItem } from '../sync';
import { Btn } from './ui';

type Props = {
  item: { tripId?: string; waypointId?: string; label: string } | null;
  onClose: () => void;
};

export default function ShareModal({ item, onClose }: Props) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    if (item) {
      setResult(null);
      setBusy(false);
    }
  }, [item]);

  const send = async () => {
    if (!item || !email.includes('@')) return;
    setBusy(true);
    setResult(await shareItem(email.trim(), item));
    setBusy(false);
  };

  return (
    <Modal visible={!!item} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>Partager</Text>
          <Text style={styles.sub}>{item?.label}</Text>
          <Text style={styles.label}>E-mail du compte de la personne</Text>
          <TextInput
            value={email}
            onChangeText={setEmail}
            style={styles.input}
            autoCapitalize="none"
            keyboardType="email-address"
            autoCorrect={false}
            placeholder="ami@exemple.fr"
          />
          {busy && <ActivityIndicator style={{ marginTop: 12 }} />}
          {result && <Text style={styles.result}>{result}</Text>}
          <View style={styles.row}>
            <Btn label="Fermer" outline onPress={onClose} style={{ flex: 1 }} />
            <Btn label="Partager" color={COLORS.sea} onPress={send} disabled={busy} style={{ flex: 1 }} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 20 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 18 },
  title: { fontSize: 20, fontWeight: '800', color: COLORS.text },
  sub: { fontSize: 14, color: COLORS.muted, marginTop: 4 },
  label: { fontSize: 13, fontWeight: '700', color: COLORS.muted, marginTop: 14, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  result: { marginTop: 12, fontSize: 15, color: COLORS.text },
  row: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
