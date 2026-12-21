// Partager une ou plusieurs sorties / points avec quelqu'un trouvé par pseudo ou numéro.
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../config';
import { findUsers, shareItems, type UserHit } from '../sync';
import { Btn, CloseButton, Field, KeyboardDoneBar } from './ui';

export type ShareRequest = { tripIds: string[]; waypointIds: string[]; label: string };

type Props = { request: ShareRequest | null; onClose: () => void; onDone?: () => void };

export default function ShareModal({ request, onClose, onDone }: Props) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<UserHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [target, setTarget] = useState<UserHit | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (request) {
      setQ('');
      setHits([]);
      setTarget(null);
      setResult(null);
      setBusy(false);
    }
  }, [request]);

  const onSearch = (text: string) => {
    setQ(text);
    setTarget(null);
    setResult(null);
    if (timer.current) clearTimeout(timer.current);
    if (text.trim().length < 2) {
      setHits([]);
      return;
    }
    timer.current = setTimeout(async () => {
      setSearching(true);
      try {
        setHits(await findUsers(text));
      } catch (e) {
        setResult(`Recherche impossible : ${String((e as Error).message ?? e)}`);
      }
      setSearching(false);
    }, 350);
  };

  const send = async () => {
    if (!request || !target) return;
    setBusy(true);
    const msg = await shareItems(target, { tripIds: request.tripIds, waypointIds: request.waypointIds });
    setBusy(false);
    setResult(msg);
    onDone?.();
  };

  return (
    <Modal visible={!!request} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <Pressable style={styles.backdrop} onPress={onClose}>
          <Pressable style={styles.card} onPress={() => undefined}>
            <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" bounces={false}>
              <View style={styles.headRow}>
                <Text style={styles.title}>Partager</Text>
                <CloseButton onPress={onClose} />
              </View>
              <Text style={styles.sub}>{request?.label}</Text>

              <Text style={styles.label}>Pseudo ou numéro de la personne</Text>
              <Field
                value={q}
                onChangeText={onSearch}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="ex. Jojo ou 06 12 34 56 78"
              />
              {searching && <ActivityIndicator style={{ marginTop: 10 }} />}
              {!searching && q.trim().length >= 2 && hits.length === 0 && !target && (
                <Text style={styles.hint}>Personne trouvée. Le numéro doit être complet ; le pseudo peut être juste le début.</Text>
              )}
              {hits.map((h) => (
                <Pressable key={h.id} onPress={() => setTarget(h)} style={[styles.hit, target?.id === h.id && styles.hitOn]}>
                  <Text style={[styles.hitText, target?.id === h.id && { color: '#fff' }]}>@{h.pseudo}</Text>
                </Pressable>
              ))}

              {busy && <ActivityIndicator style={{ marginTop: 12 }} />}
              {result && <Text style={styles.result}>{result}</Text>}
              <View style={styles.row}>
                <Btn label="Fermer" outline onPress={onClose} style={{ flex: 1 }} />
                <Btn
                  label={target ? `Partager avec ${target.pseudo}` : 'Choisis une personne'}
                  color={COLORS.sea}
                  onPress={send}
                  disabled={busy || !target}
                  style={{ flex: 1.4 }}
                />
              </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
      <KeyboardDoneBar />
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 20 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 18, maxHeight: '90%' },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 20, fontWeight: '800', color: COLORS.text },
  sub: { fontSize: 14, color: COLORS.muted, marginTop: 4 },
  label: { fontSize: 13, fontWeight: '700', color: COLORS.muted, marginTop: 14, marginBottom: 4 },
  hint: { fontSize: 13, color: COLORS.muted, marginTop: 8 },
  hit: { marginTop: 8, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: COLORS.border },
  hitOn: { backgroundColor: COLORS.sea, borderColor: COLORS.sea },
  hitText: { fontSize: 16, fontWeight: '700', color: COLORS.text },
  result: { marginTop: 12, fontSize: 15, color: COLORS.text },
  row: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
