// Compte en ligne (Supabase), synchronisation et infos.
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { COLORS, isCloudConfigured } from '../config';
import * as db from '../db';
import { formatDateTime, REGIMES } from '../geo';
import { supabase } from '../supabase';
import { syncAll } from '../sync';
import { currentRegime } from '../tracking';
import { Btn } from '../components/ui';

type Props = { dataVersion: number; onDataChanged: () => void };

export default function AccountScreen({ dataVersion, onDataChanged }: Props) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [lastSync, setLastSync] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setPending(db.countUnsynced());
    setLastSync(db.getMeta('last_sync'));
  }, []);

  useEffect(refresh, [refresh, dataVersion]);

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setUserEmail(data.session?.user.email ?? null));
    const { data } = supabase.auth.onAuthStateChange((_e, session) => setUserEmail(session?.user.email ?? null));
    return () => data.subscription.unsubscribe();
  }, []);

  const signIn = async () => {
    if (!supabase) return;
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) setMsg(`Connexion impossible : ${error.message}`);
    else {
      setPassword('');
      doSync();
    }
  };

  const signUp = async () => {
    if (!supabase) return;
    setBusy(true);
    setMsg(null);
    const { data, error } = await supabase.auth.signUp({ email: email.trim(), password });
    setBusy(false);
    if (error) setMsg(`Création impossible : ${error.message}`);
    else if (!data.session) setMsg('Compte créé. Ouvre le lien reçu par e-mail pour le confirmer, puis connecte-toi.');
    else {
      setPassword('');
      setMsg('Compte créé et connecté.');
      doSync();
    }
  };

  const doSync = async () => {
    setBusy(true);
    const r = await syncAll();
    setBusy(false);
    setMsg(r.message);
    refresh();
    onDataChanged();
  };

  const signOut = () =>
    Alert.alert('Se déconnecter ?', 'Les données restent sur le téléphone.', [
      { text: 'Annuler', style: 'cancel' },
      { text: 'Se déconnecter', style: 'destructive', onPress: () => supabase?.auth.signOut() },
    ]);

  const regime = currentRegime();

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
      <View style={styles.card}>
        <Text style={styles.h}>Compte en ligne</Text>
        {!isCloudConfigured ? (
          <Text style={styles.p}>
            Synchronisation non configurée : renseigne EXPO_PUBLIC_SUPABASE_URL et EXPO_PUBLIC_SUPABASE_KEY dans le fichier
            .env puis recompile l'appli. En attendant, tout reste enregistré sur le téléphone et l'export GPX fonctionne.
          </Text>
        ) : userEmail ? (
          <>
            <Text style={styles.p}>Connecté : {userEmail}</Text>
            <Btn label="Se déconnecter" outline color={COLORS.stop} onPress={signOut} style={{ marginTop: 10 }} />
          </>
        ) : (
          <>
            <TextInput
              placeholder="E-mail"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              autoCorrect={false}
              style={styles.input}
            />
            <TextInput
              placeholder="Mot de passe (6 caractères min.)"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              style={styles.input}
            />
            <View style={styles.row}>
              <Btn label="Se connecter" onPress={signIn} disabled={busy} style={{ flex: 1 }} />
              <Btn label="Créer un compte" outline onPress={signUp} disabled={busy} style={{ flex: 1 }} />
            </View>
          </>
        )}
      </View>

      {isCloudConfigured && (
        <View style={styles.card}>
          <Text style={styles.h}>Synchronisation</Text>
          <Text style={styles.p}>En attente d'envoi : {pending} élément(s)</Text>
          <Text style={styles.p}>Dernière synchro : {lastSync ? formatDateTime(Number(lastSync)) : 'jamais'}</Text>
          <Text style={styles.small}>
            L'envoi se fait tout seul à la fin d'une sortie, à l'ouverture de l'appli et toutes les 10 min en mer si le réseau
            passe.
          </Text>
          <Btn label="Synchroniser maintenant" onPress={doSync} disabled={busy || !userEmail} style={{ marginTop: 10 }} />
        </View>
      )}

      {busy && <ActivityIndicator />}
      {msg && <Text style={styles.msg}>{msg}</Text>}

      <View style={styles.card}>
        <Text style={styles.h}>Économie de batterie</Text>
        <Text style={styles.p}>Mode GPS actuel : {regime ? REGIMES[regime].label : 'aucune sortie en cours'}</Text>
        <Text style={styles.small}>
          Arrêt (&lt; 0,5 nd) : 1 point toutes les 2 min ou tous les 25 m.{'\n'}
          Pêche (0,5 à 5 nd) : 1 point toutes les 20 s ou tous les 10 m.{'\n'}
          Route (&gt; 5 nd) : 1 point tous les 150 m.{'\n\n'}
          Ne ferme pas l'appli pendant une sortie : verrouille simplement le téléphone. Sur Android, désactive
          l'optimisation de batterie pour cette appli (Paramètres &gt; Applis &gt; Suivi pêche &gt; Batterie &gt; Non
          restreinte).
        </Text>
        {db.getMeta('last_gps_error') ? <Text style={styles.small}>Dernière erreur GPS : {db.getMeta('last_gps_error')}</Text> : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  card: { backgroundColor: COLORS.card, borderRadius: 14, padding: 16, borderWidth: 1, borderColor: COLORS.border },
  h: { fontSize: 18, fontWeight: '800', color: COLORS.text, marginBottom: 8 },
  p: { fontSize: 15, color: COLORS.text, marginTop: 2, lineHeight: 21 },
  small: { fontSize: 13, color: COLORS.muted, marginTop: 8, lineHeight: 19 },
  msg: { fontSize: 15, color: COLORS.text, textAlign: 'center' },
  input: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    marginBottom: 10,
  },
  row: { flexDirection: 'row', gap: 10 },
});
