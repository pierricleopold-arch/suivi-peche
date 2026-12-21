// Enregistrement de la trace GPS en arrière-plan.
// Le GPS lit la position au plus toutes les 15 s (réglage « batterie maximale »),
// et on n'enregistre que les points utiles : un point à chaque changement de
// direction, très peu en ligne droite (voir simplifyPush dans geo.ts).
//
// IMPORTANT : ce fichier est importé tout en haut de index.ts, car la tâche
// doit être déclarée avant que l'appli ne s'affiche (le système peut réveiller
// l'appli en arrière-plan sans ouvrir d'écran).
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as db from './db';
import {
  REGIMES,
  REGIME_SWITCH,
  distanceM,
  emptySimplifyState,
  nextRegime,
  pointSpeedKn,
  simplifyFlush,
  simplifyForce,
  simplifyPush,
  type Mode,
  type SimplifyState,
  type TrackPoint,
} from './geo';
import { syncAll } from './sync';

export const TASK = 'peche-trace-gps';
const BACKGROUND_SYNC_EVERY_MS = 10 * 60_000; // essai de synchro toutes les 10 min en mer

type TaskData = { locations: Location.LocationObject[] };

function optionsFor(mode: Mode): Location.LocationTaskOptions {
  const r = REGIMES[mode];
  return {
    accuracy: r.highAccuracy ? Location.Accuracy.High : Location.Accuracy.Balanced,
    timeInterval: r.timeIntervalMs,
    distanceInterval: r.distanceIntervalM,
    showsBackgroundLocationIndicator: true,
    pausesUpdatesAutomatically: false,
    activityType: Location.ActivityType.OtherNavigation,
    foregroundService: {
      notificationTitle: 'Sortie en cours',
      notificationBody: 'Trace GPS en cours d’enregistrement',
      notificationColor: '#0B3C5D',
      killServiceOnDestroy: false,
    },
  };
}

const keepPoints = (tripId: string, pts: TrackPoint[]) => {
  for (const p of pts) db.insertPoint(tripId, p);
  if (pts.length) db.setMeta('last_kept_ts', String(pts[pts.length - 1].ts));
};

TaskManager.defineTask<TaskData>(TASK, async ({ data, error }) => {
  if (error) {
    db.setMeta('last_gps_error', error.message);
    return;
  }
  const tripId = db.getMeta('active_trip');
  if (!tripId || !data?.locations?.length) return;

  const mode = (db.getMeta('regime') as Mode | null) ?? 'PECHE';
  const r = REGIMES[mode];
  const speeds = db.getMetaJSON<number[]>('recent_speeds', []);
  let simp = db.getMetaJSON<SimplifyState>('simplify', emptySimplifyState());
  let prev = db.getMetaJSON<TrackPoint | null>('last_read', null); // dernière lecture (gardée ou non)

  const sorted = [...data.locations].sort((a, b) => a.timestamp - b.timestamp);
  for (const loc of sorted) {
    const c = loc.coords;
    if (c.accuracy != null && c.accuracy > r.maxAccuracyM) continue; // lecture trop imprécise
    if (prev && loc.timestamp <= prev.ts) continue; // doublon
    const cur = { ts: loc.timestamp, lat: c.latitude, lon: c.longitude, accuracy: c.accuracy };
    const speedKn = pointSpeedKn(c.speed, prev, cur);
    const point: TrackPoint = {
      ...cur,
      speed_kn: speedKn == null ? null : Math.round(speedKn * 100) / 100,
      heading: c.heading != null && c.heading >= 0 ? Math.round(c.heading) : null,
    };
    const res = simplifyPush(simp, point, r.turnToleranceM, r.maxGapMs);
    simp = res.state;
    keepPoints(tripId, res.keep);
    if (speedKn != null) speeds.push(speedKn);
    prev = point;
  }
  db.setMetaJSON('recent_speeds', speeds.slice(-5));
  db.setMetaJSON('last_read', prev);

  if (prev) {
    const switched = await maybeSwitchRegime(mode, speeds.slice(-5), prev);
    if (switched) {
      // on garde le point où le mode change (début de pêche, départ en route…)
      const res = simplifyForce(simp, prev);
      simp = res.state;
      keepPoints(tripId, res.keep);
    }
  }
  db.setMetaJSON('simplify', simp);
  await maybeBackgroundSync();
});

async function maybeSwitchRegime(mode: Mode, speeds: number[], last: { lat: number; lon: number }): Promise<boolean> {
  const anchor = db.getMetaJSON<{ lat: number; lon: number } | null>('arret_anchor', null);
  const moved = mode === 'ARRET' && anchor ? distanceM(anchor.lat, anchor.lon, last.lat, last.lon) : null;
  const next = nextRegime(mode, speeds, moved, db.getThresholds());
  if (next === mode) return false;

  const lastSwitch = Number(db.getMeta('regime_switched_at') ?? 0);
  if (Date.now() - lastSwitch < REGIME_SWITCH.minSwitchIntervalMs) return false;

  db.setMeta('regime', next);
  db.setMeta('regime_switched_at', String(Date.now()));
  db.setMetaJSON('arret_anchor', next === 'ARRET' ? { lat: last.lat, lon: last.lon } : null);
  db.setMetaJSON('recent_speeds', []);
  try {
    // relancer avec les nouveaux réglages remplace les anciens
    await Location.startLocationUpdatesAsync(TASK, optionsFor(next));
  } catch (e) {
    db.setMeta('last_gps_error', `Changement de mode : ${String(e)}`);
  }
  return true;
}

async function maybeBackgroundSync() {
  const last = Number(db.getMeta('last_bg_sync_try') ?? 0);
  if (Date.now() - last < BACKGROUND_SYNC_EVERY_MS) return;
  db.setMeta('last_bg_sync_try', String(Date.now()));
  try {
    await Promise.race([syncAll(), new Promise((r) => setTimeout(r, 20_000))]);
  } catch {
    // pas grave : on réessaiera plus tard
  }
}

// ---------------------------------------------------------------- commandes

export type StartResult = { ok: true; tripId: string; background: boolean } | { ok: false; reason: string };

/** Demande les autorisations. Renvoie aussi si l'arrière-plan ("Toujours") est accordé. */
export async function requestPermissions(): Promise<{ foreground: boolean; background: boolean }> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') return { foreground: false, background: false };
  let bg = await Location.getBackgroundPermissionsAsync();
  if (bg.status !== 'granted') bg = await Location.requestBackgroundPermissionsAsync();
  return { foreground: true, background: bg.status === 'granted' };
}

function resetTrackingState(mode: Mode | null) {
  db.setMeta('regime', mode);
  db.setMeta('regime_switched_at', '0');
  db.setMetaJSON('recent_speeds', []);
  db.setMetaJSON('arret_anchor', null);
  db.setMetaJSON('simplify', emptySimplifyState());
  db.setMetaJSON('last_read', null);
  db.setMeta('last_kept_ts', null);
}

export async function startTrip(backgroundGranted: boolean): Promise<StartResult> {
  if (!(await Location.hasServicesEnabledAsync())) {
    return { ok: false, reason: 'Le GPS (localisation) est désactivé sur le téléphone.' };
  }
  const trip = db.createTrip();
  db.setMeta('active_trip', trip.id);
  resetTrackingState('PECHE');
  try {
    await Location.startLocationUpdatesAsync(TASK, optionsFor('PECHE'));
    return { ok: true, tripId: trip.id, background: backgroundGranted };
  } catch (e) {
    db.setMeta('active_trip', null);
    db.deleteTrip(trip.id);
    return { ok: false, reason: `Impossible de démarrer le GPS : ${String(e)}` };
  }
}

export async function stopTrip(): Promise<string | null> {
  const tripId = db.getMeta('active_trip');
  try {
    if (await Location.hasStartedLocationUpdatesAsync(TASK)) {
      await Location.stopLocationUpdatesAsync(TASK);
    }
  } catch {
    // déjà arrêté
  }
  if (tripId) {
    // dernier point lu = arrivée
    keepPoints(tripId, simplifyFlush(db.getMetaJSON<SimplifyState>('simplify', emptySimplifyState())));
    db.endTrip(tripId);
  }
  db.setMeta('active_trip', null);
  resetTrackingState(null);
  syncAll().catch(() => undefined);
  return tripId;
}

/** Relance l'enregistrement d'une sortie restée ouverte (appli fermée de force…). */
export async function resumeTrip(): Promise<boolean> {
  const tripId = db.getMeta('active_trip');
  if (!tripId) return false;
  const mode = (db.getMeta('regime') as Mode | null) ?? 'PECHE';
  try {
    await Location.startLocationUpdatesAsync(TASK, optionsFor(mode));
    return true;
  } catch {
    return false;
  }
}

export async function isRecordingRunning(): Promise<boolean> {
  try {
    return await Location.hasStartedLocationUpdatesAsync(TASK);
  } catch {
    return false;
  }
}

export function currentRegime(): Mode | null {
  return (db.getMeta('regime') as Mode | null) ?? null;
}

/** Heure du dernier point enregistré (pour l'affichage). */
export function lastKeptTs(): number | null {
  const v = Number(db.getMeta('last_kept_ts'));
  return v > 0 ? v : null;
}
