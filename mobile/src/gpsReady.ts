// Avant de démarrer une sortie (ou de marquer un point) : vérifier que l'appli
// a le droit d'utiliser la position ET que le GPS du téléphone est allumé.
// Au lieu d'un message « impossible », on propose de l'activer.
import { Alert, Linking, Platform } from 'react-native';
import * as Location from 'expo-location';

export type GpsReady =
  | { status: 'ok'; background: boolean }
  | { status: 'settings' } // parti dans les réglages : réessayer au retour dans l'appli
  | { status: 'cancelled' };

type Choice = { key: string; text: string; style?: 'cancel' | 'destructive' | 'default' };

function ask(title: string, message: string, choices: Choice[]): Promise<string> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      choices.map((c) => ({ text: c.text, style: c.style, onPress: () => resolve(c.key) })),
      { cancelable: true, onDismiss: () => resolve('cancel') },
    );
  });
}

const openLocationSettings = () =>
  Platform.OS === 'android'
    ? Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS').catch(() => Linking.openSettings())
    : Linking.openSettings();

/** Le GPS du téléphone (service de localisation) est-il allumé ? Sinon, proposer de l'allumer. */
async function ensureServicesOn(): Promise<'ok' | 'settings' | 'cancelled'> {
  for (;;) {
    if (await Location.hasServicesEnabledAsync()) return 'ok';
    if (Platform.OS === 'android') {
      // fenêtre Android « Activer la localisation » (sans quitter l'appli)
      try {
        await Location.enableNetworkProviderAsync();
      } catch {
        // refusé : on repose la question ci-dessous
      }
      if (await Location.hasServicesEnabledAsync()) return 'ok';
    }
    const howTo =
      Platform.OS === 'ios'
        ? 'Ouvre Réglages > Confidentialité et sécurité > Service de localisation, et active-le.'
        : 'Active la « Localisation » dans les réglages rapides (en glissant depuis le haut de l’écran) ou dans les paramètres.';
    const c = await ask('Le GPS est désactivé', `Il faut l'activer pour enregistrer la trace.\n\n${howTo}`, [
      { key: 'cancel', text: 'Annuler', style: 'cancel' },
      ...(Platform.OS === 'android' ? [{ key: 'retry', text: 'Activer' }] : [{ key: 'retry', text: "C'est fait" }]),
      { key: 'settings', text: 'Ouvrir les réglages' },
    ]);
    if (c === 'settings') {
      await openLocationSettings();
      return 'settings';
    }
    if (c !== 'retry') return 'cancelled';
  }
}

/** L'appli a-t-elle le droit d'utiliser la position ? Sinon, redemander. */
async function ensureForegroundPermission(): Promise<'ok' | 'settings' | 'cancelled'> {
  for (;;) {
    let p = await Location.getForegroundPermissionsAsync();
    if (p.status === 'granted') return 'ok';
    if (p.canAskAgain) {
      p = await Location.requestForegroundPermissionsAsync();
      if (p.status === 'granted') return 'ok';
    }
    const howTo =
      Platform.OS === 'ios'
        ? 'Dans les réglages : Position > « Lorsque l’app est active » ou « Toujours ».'
        : 'Dans les réglages : Autorisations > Position > « Toujours autoriser » (ou « Seulement si l’appli est utilisée »).';
    const c = await ask(
      'Autoriser la position',
      `Sans accès à la position, l'appli ne peut pas enregistrer la trace de la sortie.\n\n${howTo}`,
      [
        { key: 'cancel', text: 'Annuler', style: 'cancel' },
        ...(p.canAskAgain ? [{ key: 'retry', text: 'Autoriser' }] : []),
        { key: 'settings', text: 'Ouvrir les réglages' },
      ],
    );
    if (c === 'settings') {
      await Linking.openSettings();
      return 'settings';
    }
    if (c !== 'retry') return 'cancelled';
  }
}

/**
 * Prépare le GPS. Avec background = true, demande aussi « Toujours » (pour que
 * la trace continue écran verrouillé) et propose de démarrer quand même sans.
 */
export async function ensureGpsReady(opts: { background: boolean }): Promise<GpsReady> {
  const perm = await ensureForegroundPermission();
  if (perm !== 'ok') return { status: perm };
  const services = await ensureServicesOn();
  if (services !== 'ok') return { status: services };
  if (!opts.background) return { status: 'ok', background: false };

  let bg = await Location.getBackgroundPermissionsAsync();
  if (bg.status !== 'granted' && bg.canAskAgain) bg = await Location.requestBackgroundPermissionsAsync();
  if (bg.status === 'granted') return { status: 'ok', background: true };

  const howTo =
    Platform.OS === 'ios'
      ? 'Réglages > Suivi pêche > Position > « Toujours ».'
      : 'Paramètres > Applis > Suivi pêche > Autorisations > Position > « Toujours autoriser ».';
  const c = await ask(
    'Autorisation « Toujours » conseillée',
    `Sans elle, la trace risque de s'arrêter quand l'écran est verrouillé.\n\n${howTo}`,
    [
      { key: 'settings', text: 'Ouvrir les réglages' },
      { key: 'go', text: 'Démarrer quand même' },
    ],
  );
  if (c === 'settings') {
    await Linking.openSettings();
    return { status: 'settings' };
  }
  if (c === 'go') return { status: 'ok', background: false };
  return { status: 'cancelled' };
}
