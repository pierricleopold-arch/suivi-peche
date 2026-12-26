// Bandeau de mise à jour :
//  - mise à jour « à distance » téléchargée en arrière-plan → proposer de
//    redémarrer tout de suite (sinon elle s'applique au prochain lancement) ;
//  - nouvelle version de l'APK à installer (lien collé par l'admin sur le site).
// Jamais de redémarrage pendant une sortie en cours.
import React, { useEffect, useState } from 'react';
import { Alert, AppState, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Updates from 'expo-updates';
import { COLORS } from '../config';
import * as db from '../db';
import { compareVersions } from '../geo';

/** Version de l'appli installée (celle de l'APK). */
export function installedVersion(): string {
  return Updates.runtimeVersion ?? '0.0.0';
}

/** Vérifie et télécharge une mise à jour à distance. Renvoie true si une mise à jour est prête. */
export async function checkAndDownloadUpdate(): Promise<boolean> {
  if (!Updates.isEnabled) return false;
  const r = await Updates.checkForUpdateAsync();
  if (!r.isAvailable) return false;
  await Updates.fetchUpdateAsync();
  return true;
}

export async function restartToUpdate(): Promise<void> {
  if (db.getMeta('active_trip')) {
    Alert.alert('Sortie en cours', "La mise à jour s'installera à la fin de la sortie, au prochain lancement de l'appli.");
    return;
  }
  await Updates.reloadAsync();
}

export default function UpdateBanner({ recording, configVersion }: { recording: boolean; configVersion: number }) {
  const { isUpdatePending } = Updates.useUpdates();
  const [hideOta, setHideOta] = useState(false);
  const [hideApk, setHideApk] = useState(false);

  // en plus de la vérification au lancement : revérifier au retour dans l'appli (au plus toutes les 30 min)
  useEffect(() => {
    if (!Updates.isEnabled) return;
    let last = Date.now();
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active' || Date.now() - last < 30 * 60_000) return;
      last = Date.now();
      checkAndDownloadUpdate().catch(() => undefined);
    });
    return () => sub.remove();
  }, []);

  const cfg = db.getAppConfig();
  const apkUrl = Platform.OS === 'ios' ? cfg?.ios_url : cfg?.android_url;
  const needApk =
    !!cfg?.latest_version && !!apkUrl && Updates.runtimeVersion != null && compareVersions(cfg.latest_version, installedVersion()) > 0;
  void configVersion; // relire la config quand elle change

  if (needApk && !hideApk) {
    return (
      <View style={[styles.banner, { backgroundColor: COLORS.navy }]}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Nouvelle version de l'appli : {cfg!.latest_version}</Text>
          <Text style={styles.text}>{cfg!.update_message || 'Télécharge-la et installe-la par-dessus celle-ci (tes sorties sont gardées).'}</Text>
        </View>
        <View style={styles.btns}>
          <Pressable onPress={() => Linking.openURL(apkUrl!)} style={styles.btnMain}>
            <Text style={styles.btnMainText}>Télécharger</Text>
          </Pressable>
          <Pressable onPress={() => setHideApk(true)} hitSlop={8}>
            <Text style={styles.later}>Plus tard</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (isUpdatePending && !recording && !hideOta) {
    return (
      <View style={[styles.banner, { backgroundColor: COLORS.start }]}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Mise à jour prête</Text>
          <Text style={styles.text}>Redémarre l'appli pour l'installer (2 secondes), sinon elle s'installera au prochain lancement.</Text>
        </View>
        <View style={styles.btns}>
          <Pressable onPress={() => restartToUpdate().catch(() => undefined)} style={styles.btnMain}>
            <Text style={[styles.btnMainText, { color: COLORS.start }]}>Redémarrer</Text>
          </Pressable>
          <Pressable onPress={() => setHideOta(true)} hitSlop={8}>
            <Text style={styles.later}>Plus tard</Text>
          </Pressable>
        </View>
      </View>
    );
  }
  return null;
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10 },
  title: { color: '#fff', fontWeight: '800', fontSize: 15 },
  text: { color: '#fff', fontSize: 13, marginTop: 2 },
  btns: { alignItems: 'center', gap: 6 },
  btnMain: { backgroundColor: '#fff', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  btnMainText: { color: COLORS.navy, fontWeight: '800' },
  later: { color: '#fff', fontSize: 13, fontWeight: '600', textDecorationLine: 'underline' },
});
