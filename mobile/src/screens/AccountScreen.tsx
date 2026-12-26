// Compte (numéro + pseudo + mot de passe), synchronisation, réglages.
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { COLORS, isCloudConfigured } from '../config';
import * as db from '../db';
import * as Updates from 'expo-updates';
import { fmt1, formatDateTime, REGIMES } from '../geo';
import { supabase } from '../supabase';
import { syncAll } from '../sync';
import { currentRegime } from '../tracking';
import { getCachedProfile, refreshMyProfile, setMyProfile, signIn, signOut, signUp, type Profile } from '../auth';
import { Btn, Field, KeyboardDoneBar } from '../components/ui';
import { checkAndDownloadUpdate, installedVersion, restartToUpdate } from '../components/UpdateBanner';

type Props = { dataVersion: number; onDataChanged: () => void };

export default function AccountScreen({ dataVersion, onDataChanged }: Props) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [ident, setIdent] = useState('');
  const [pseudo, setPseudo] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [byEmail, setByEmail] = useState(false); // ancien compte créé avec un e-mail
  const [logged, setLogged] = useState<boolean | null>(null);
  const [profile, setProfile] = useState<Profile | null>(getCachedProfile());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [updMsg, setUpdMsg] = useState<string | null>(null);
  const [updReady, setUpdReady] = useState(false);

  const refresh = useCallback(() => {
    setPending(db.countUnsynced());
    setLastSync(db.getMeta('last_sync'));
  }, []);
  useEffect(refresh, [refresh, dataVersion]);

  useEffect(() => {
    if (!supabase) return;
    const apply = async (has: boolean) => {
      setLogged(has);
      if (has) setProfile((await refreshMyProfile()) ?? getCachedProfile());
      else setProfile(null);
    };
    supabase.auth.getSession().then(({ data }) => apply(!!data.session));
    // (setTimeout : ne pas appeler Supabase directement dans ce rappel, cela peut le bloquer)
    const { data } = supabase.auth.onAuthStateChange((_e, session) => {
      setTimeout(() => apply(!!session), 0);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const run = async (fn: () => Promise<string | null>, okMsg?: string) => {
    setBusy(true);
    setMsg(null);
    const err = await fn();
    setBusy(false);
    if (err) setMsg(err);
    else {
      setPassword('');
      if (okMsg) setMsg(okMsg);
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

  const onSignOut = () =>
    Alert.alert('Se déconnecter ?', 'Tes sorties restent sur le téléphone.', [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Se déconnecter',
        style: 'destructive',
        onPress: async () => {
          await signOut();
          onDataChanged();
        },
      },
    ]);

  const checkUpdate = async () => {
    setUpdMsg('Recherche…');
    try {
      const ready = await checkAndDownloadUpdate();
      setUpdReady(ready);
      setUpdMsg(ready ? 'Mise à jour téléchargée.' : Updates.isEnabled ? "L'appli est à jour." : 'Mises à jour indisponibles dans cette version de test.');
    } catch (e) {
      setUpdMsg(`Impossible de vérifier : ${String((e as Error).message ?? e)}`);
    }
  };

  const regime = currentRegime();
  const needProfile = logged && !profile;

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      <View style={styles.card}>
        <Text style={styles.h}>Mon compte</Text>
        {!isCloudConfigured ? (
          <Text style={styles.p}>
            Synchronisation non configurée : renseigne le fichier .env puis recompile l'appli. En attendant, tout reste enregistré sur le
            téléphone et l'export GPX fonctionne.
          </Text>
        ) : logged === null ? (
          <ActivityIndicator />
        ) : logged && profile ? (
          <>
            <Text style={styles.big}>@{profile.pseudo}</Text>
            {profile.phone ? <Text style={styles.p}>Numéro : {profile.phone}</Text> : null}
            <Text style={styles.small}>Les autres te trouvent par ton pseudo ou ton numéro pour te partager des sorties.</Text>
            <Btn label="Se déconnecter" outline color={COLORS.stop} onPress={onSignOut} style={{ marginTop: 12 }} />
          </>
        ) : needProfile ? (
          <>
            <Text style={styles.p}>Choisis ton pseudo (et ton numéro) pour que les autres puissent te trouver.</Text>
            <Text style={styles.label}>Pseudo</Text>
            <Field value={pseudo} onChangeText={setPseudo} autoCapitalize="none" autoCorrect={false} placeholder="ex. Jojo" maxLength={30} />
            <Text style={styles.label}>Numéro de téléphone</Text>
            <Field value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="06 12 34 56 78" />
            <Btn label="Enregistrer" onPress={() => run(() => setMyProfile(pseudo, phone || null))} disabled={busy} style={{ marginTop: 12 }} />
            <Btn label="Se déconnecter" outline color={COLORS.stop} onPress={onSignOut} style={{ marginTop: 8 }} />
          </>
        ) : (
          <>
            <View style={styles.tabs}>
              <Pressable onPress={() => setMode('login')} style={[styles.tab, mode === 'login' && styles.tabOn]}>
                <Text style={[styles.tabText, mode === 'login' && styles.tabTextOn]}>Se connecter</Text>
              </Pressable>
              <Pressable onPress={() => setMode('signup')} style={[styles.tab, mode === 'signup' && styles.tabOn]}>
                <Text style={[styles.tabText, mode === 'signup' && styles.tabTextOn]}>Créer un compte</Text>
              </Pressable>
            </View>
            {mode === 'login' ? (
              <>
                <Text style={styles.label}>{byEmail ? 'E-mail' : 'Numéro de téléphone'}</Text>
                <Field
                  value={ident}
                  onChangeText={setIdent}
                  keyboardType={byEmail ? 'email-address' : 'phone-pad'}
                  placeholder={byEmail ? 'adresse@exemple.fr' : '06 12 34 56 78'}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Pressable onPress={() => { setByEmail((v) => !v); setIdent(''); }} hitSlop={8}>
                  <Text style={styles.link}>{byEmail ? 'Se connecter avec un numéro' : 'Ancien compte avec e-mail ?'}</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Text style={styles.label}>Pseudo (visible par les autres)</Text>
                <Field value={pseudo} onChangeText={setPseudo} autoCapitalize="none" autoCorrect={false} placeholder="ex. Jojo" maxLength={30} />
                <Text style={styles.label}>Numéro de téléphone</Text>
                <Field value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="06 12 34 56 78" />
              </>
            )}
            <Text style={styles.label}>Mot de passe (6 caractères minimum)</Text>
            <View style={styles.pwdRow}>
              <Field value={password} onChangeText={setPassword} secureTextEntry={!showPwd} autoCapitalize="none" style={{ flex: 1 }} />
              <Pressable onPress={() => setShowPwd((v) => !v)} hitSlop={8} style={styles.eye}>
                <Text style={styles.eyeText}>{showPwd ? 'Masquer' : 'Voir'}</Text>
              </Pressable>
            </View>
            {mode === 'login' ? (
              <Btn label="Se connecter" onPress={() => run(() => signIn(ident, password))} disabled={busy} style={{ marginTop: 14 }} />
            ) : (
              <Btn label="Créer mon compte" onPress={() => run(() => signUp(pseudo, phone, password), 'Compte créé.')} disabled={busy} style={{ marginTop: 14 }} />
            )}
            <Text style={styles.small}>Pas de SMS : le numéro sert juste d'identifiant. Retiens bien ton mot de passe.</Text>
          </>
        )}
      </View>

      {busy && <ActivityIndicator />}
      {msg && <Text style={styles.msg}>{msg}</Text>}

      {isCloudConfigured && logged && (
        <View style={styles.card}>
          <Text style={styles.h}>Synchronisation</Text>
          <Text style={styles.p}>En attente d'envoi : {pending} élément(s)</Text>
          <Text style={styles.p}>Dernière synchro : {lastSync ? formatDateTime(Number(lastSync)) : 'jamais'}</Text>
          <Text style={styles.small}>
            L'envoi se fait tout seul à la fin d'une sortie, à l'ouverture de l'appli et toutes les 10 min en mer si le réseau passe. Les
            photos partent aussi, ce qui peut prendre un moment.
          </Text>
          <Btn label="Synchroniser maintenant" onPress={doSync} disabled={busy} style={{ marginTop: 10 }} />
        </View>
      )}

      <View style={styles.card}>
        <Text style={styles.h}>Version de l'appli</Text>
        <Text style={styles.p}>Version {Updates.runtimeVersion ? installedVersion() : 'de développement'}</Text>
        <Text style={styles.small}>
          {Updates.isEmbeddedLaunch || !Updates.createdAt
            ? "Version d'origine de l'APK (aucune mise à jour à distance installée)."
            : `Mise à jour installée : ${formatDateTime(Updates.createdAt.getTime())}`}
        </Text>
        <Btn label="Rechercher une mise à jour" outline onPress={checkUpdate} style={{ marginTop: 10 }} />
        {updMsg && <Text style={styles.p}>{updMsg}</Text>}
        {updReady && <Btn label="Redémarrer pour l'installer" color={COLORS.start} onPress={() => restartToUpdate()} style={{ marginTop: 8 }} />}
        <Text style={styles.small}>Les mises à jour arrivent toutes seules : un bandeau vert propose alors de redémarrer.</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.h}>GPS et batterie</Text>
        <Text style={styles.p}>Mode GPS actuel : {regime ? REGIMES[regime].label : 'aucune sortie en cours'}</Text>
        <Text style={styles.p}>
          Seuils (réglés par l'administrateur) : arrêt &lt; {fmt1(db.getThresholds().arretMax)} nd · pêche ≤ {fmt1(db.getThresholds().pecheMax)} nd · route au-delà
        </Text>
        <Text style={styles.small}>
          Le GPS lit la position au plus toutes les 15 s. L'appli ne garde un point qu'à chaque changement de direction (et au moins toutes
          les 3 min en pêche, 5 min en route), donc très peu de points en ligne droite.{'\n\n'}
          Ne ferme pas l'appli pendant une sortie : verrouille simplement le téléphone. Sur Android, désactive l'optimisation de batterie
          pour cette appli (Paramètres &gt; Applis &gt; Suivi pêche &gt; Batterie &gt; Non restreinte).
        </Text>
        {db.getMeta('last_gps_error') ? <Text style={styles.small}>Dernière erreur GPS : {db.getMeta('last_gps_error')}</Text> : null}
      </View>
      <KeyboardDoneBar />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  card: { backgroundColor: COLORS.card, borderRadius: 14, padding: 16, borderWidth: 1, borderColor: COLORS.border },
  h: { fontSize: 18, fontWeight: '800', color: COLORS.text, marginBottom: 8 },
  big: { fontSize: 24, fontWeight: '800', color: COLORS.navy },
  p: { fontSize: 15, color: COLORS.text, marginTop: 2, lineHeight: 21 },
  small: { fontSize: 13, color: COLORS.muted, marginTop: 8, lineHeight: 19 },
  label: { fontSize: 13, fontWeight: '700', color: COLORS.muted, marginTop: 12, marginBottom: 4 },
  msg: { fontSize: 15, color: COLORS.text, textAlign: 'center' },
  tabs: { flexDirection: 'row', backgroundColor: COLORS.bg, borderRadius: 10, padding: 3 },
  tab: { flex: 1, paddingVertical: 9, borderRadius: 8, alignItems: 'center' },
  tabOn: { backgroundColor: '#fff', shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 3, elevation: 1 },
  tabText: { fontWeight: '700', color: COLORS.muted },
  tabTextOn: { color: COLORS.navy },
  pwdRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  eye: { paddingHorizontal: 8, paddingVertical: 10 },
  eyeText: { color: COLORS.sea, fontWeight: '700' },
  link: { color: COLORS.sea, fontWeight: '700', marginTop: 8, fontSize: 14 },
});
