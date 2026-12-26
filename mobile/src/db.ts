// Stockage local sur le téléphone (SQLite). Tout est enregistré ici d'abord,
// même sans réseau ; la synchronisation envoie ensuite vers Supabase.
import * as SQLite from 'expo-sqlite';
import * as Crypto from 'expo-crypto';
import { DEFAULT_THRESHOLDS, parseCatches, type Catch, type Thresholds, type TrackPoint, type Waypoint } from './geo';

const db = SQLite.openDatabaseSync('peche.db');

db.execSync(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS trips (
    id TEXT PRIMARY KEY,
    name TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    synced INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS points (
    id TEXT PRIMARY KEY,
    trip_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    speed_kn REAL,
    heading REAL,
    accuracy REAL,
    synced INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS points_trip ON points (trip_id, ts);
  CREATE INDEX IF NOT EXISTS points_unsynced ON points (synced);
  CREATE TABLE IF NOT EXISTS waypoints (
    id TEXT PRIMARY KEY,
    trip_id TEXT,
    name TEXT NOT NULL,
    note TEXT,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    created_at INTEGER NOT NULL,
    synced INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

  -- v0.2 : photos des sorties (fichier gardé dans le téléphone + copie en ligne)
  CREATE TABLE IF NOT EXISTS photos (
    id TEXT PRIMARY KEY,
    trip_id TEXT NOT NULL,
    local_uri TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    synced INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS photos_trip ON photos (trip_id);

  -- v0.2 : sorties que d'autres utilisateurs m'ont partagées (copie pour la mer)
  CREATE TABLE IF NOT EXISTS shared_trips (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    owner_pseudo TEXT,
    name TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    catches TEXT NOT NULL DEFAULT '[]',
    points_loaded_for INTEGER
  );
  CREATE TABLE IF NOT EXISTS shared_points (
    trip_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    speed_kn REAL
  );
  CREATE INDEX IF NOT EXISTS shared_points_trip ON shared_points (trip_id, ts);
  CREATE TABLE IF NOT EXISTS shared_photos (id TEXT PRIMARY KEY, trip_id TEXT NOT NULL, path TEXT NOT NULL);
`);

// Colonnes ajoutées aux bases déjà existantes (v0.2 : prises ; v0.3 : description)
const tripCols = db.getAllSync<{ name: string }>('PRAGMA table_info(trips)').map((c) => c.name);
if (!tripCols.includes('catches')) db.execSync(`ALTER TABLE trips ADD COLUMN catches TEXT NOT NULL DEFAULT '[]'`);
if (!tripCols.includes('description')) db.execSync('ALTER TABLE trips ADD COLUMN description TEXT');
if (!tripCols.includes('meta_edited_at')) db.execSync('ALTER TABLE trips ADD COLUMN meta_edited_at INTEGER');
const sharedCols = db.getAllSync<{ name: string }>('PRAGMA table_info(shared_trips)').map((c) => c.name);
if (!sharedCols.includes('description')) db.execSync('ALTER TABLE shared_trips ADD COLUMN description TEXT');

export const uuid = () => Crypto.randomUUID();

// ---------------------------------------------------------------- meta (clé/valeur)
export function getMeta(key: string): string | null {
  const row = db.getFirstSync<{ value: string | null }>('SELECT value FROM meta WHERE key = ?', key);
  return row?.value ?? null;
}
export function setMeta(key: string, value: string | null): void {
  if (value == null) db.runSync('DELETE FROM meta WHERE key = ?', key);
  else db.runSync('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, value);
}
export function getMetaJSON<T>(key: string, fallback: T): T {
  const v = getMeta(key);
  if (!v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}
export function setMetaJSON(key: string, value: unknown): void {
  setMeta(key, JSON.stringify(value));
}

// ---------------------------------------------------------------- réglages communs
// Les seuils pêche / route sont réglés par l'administrateur sur le site (même
// valeur pour tout le monde) ; l'appli garde la dernière valeur reçue.
export type AppConfig = {
  arret_max_kn: number;
  peche_max_kn: number;
  latest_version: string | null;
  android_url: string | null;
  ios_url: string | null;
  update_message: string | null;
};
export function getAppConfig(): AppConfig | null {
  return getMetaJSON<AppConfig | null>('app_config', null);
}
export function setAppConfig(c: AppConfig): void {
  setMetaJSON('app_config', c);
}
export function getThresholds(): Thresholds {
  const c = getAppConfig();
  const a = Number(c?.arret_max_kn);
  const p = Number(c?.peche_max_kn);
  return {
    arretMax: Number.isFinite(a) && a >= 0 ? a : DEFAULT_THRESHOLDS.arretMax,
    pecheMax: Number.isFinite(p) && p > 0 ? p : DEFAULT_THRESHOLDS.pecheMax,
  };
}

export type Species = { id: number; name: string };
const DEFAULT_SPECIES: Species[] = [
  { id: 1, name: 'Thon' },
  { id: 2, name: 'Bonite' },
  { id: 3, name: 'Wahoo' },
  { id: 4, name: 'Marlin' },
];
/** Liste des espèces (gérée par l'administrateur, gardée en mémoire pour la mer). */
export function getSpecies(): Species[] {
  const list = getMetaJSON<Species[]>('species', []);
  return list.length ? list : DEFAULT_SPECIES;
}

// ---------------------------------------------------------------- sorties
export type TripRow = {
  id: string;
  name: string | null;
  description: string | null;
  started_at: number;
  ended_at: number | null;
  synced: number;
  catches: string;
  meta_edited_at: number | null;
};

export function createTrip(): TripRow {
  const now = Date.now();
  const d = new Date(now);
  const name = `Sortie du ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
  const trip: TripRow = { id: uuid(), name, description: null, started_at: now, ended_at: null, synced: 0, catches: '[]', meta_edited_at: null };
  db.runSync(
    'INSERT INTO trips (id, name, started_at, ended_at, synced, catches) VALUES (?, ?, ?, NULL, 0, ?)',
    trip.id,
    trip.name,
    trip.started_at,
    '[]',
  );
  return trip;
}

export function endTrip(id: string): void {
  db.runSync('UPDATE trips SET ended_at = ?, synced = 0 WHERE id = ?', Date.now(), id);
}

/** Nom + description, avec l'heure de modification (la plus récente gagne face au site). */
export function setTripDetails(id: string, name: string, description: string | null): void {
  const prev = db.getFirstSync<{ meta_edited_at: number | null }>('SELECT meta_edited_at FROM trips WHERE id = ?', id);
  const edited = Math.max(Date.now(), (prev?.meta_edited_at ?? 0) + 1);
  db.runSync(
    'UPDATE trips SET name = ?, description = ?, meta_edited_at = ?, synced = 0 WHERE id = ?',
    name,
    description,
    edited,
    id,
  );
}

/** Nom / description corrigés sur le site : on les récupère s'ils sont plus récents. */
export function applyServerDetails(id: string, name: string | null, description: string | null, editedMs: number | null): boolean {
  if (editedMs == null) return false;
  const cur = db.getFirstSync<{ meta_edited_at: number | null }>('SELECT meta_edited_at FROM trips WHERE id = ? AND deleted = 0', id);
  if (!cur || (cur.meta_edited_at ?? 0) >= editedMs) return false;
  db.runSync('UPDATE trips SET name = ?, description = ?, meta_edited_at = ? WHERE id = ?', name, description, editedMs, id);
  return true;
}

export function setTripCatches(id: string, catches: Catch[]): void {
  db.runSync('UPDATE trips SET catches = ?, synced = 0 WHERE id = ?', JSON.stringify(catches), id);
}

/** Suppression : marquée ici, effacée en ligne à la prochaine synchro. */
export function deleteTrip(id: string): void {
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM points WHERE trip_id = ?', id);
    db.runSync('UPDATE photos SET deleted = 1 WHERE trip_id = ?', id);
    db.runSync('UPDATE trips SET deleted = 1, synced = 0 WHERE id = ?', id);
  });
}

export type TripListRow = TripRow & { n_points: number; n_unsynced: number; n_photos: number };

export function listTrips(): TripListRow[] {
  return db.getAllSync(
    `SELECT t.id, t.name, t.description, t.started_at, t.ended_at, t.synced, t.catches, t.meta_edited_at,
            (SELECT COUNT(*) FROM points p WHERE p.trip_id = t.id) AS n_points,
            (SELECT COUNT(*) FROM points p WHERE p.trip_id = t.id AND p.synced = 0) AS n_unsynced,
            (SELECT COUNT(*) FROM photos f WHERE f.trip_id = t.id AND f.deleted = 0) AS n_photos
       FROM trips t
      WHERE t.deleted = 0
      ORDER BY t.started_at DESC`,
  );
}

export function getTrip(id: string): TripRow | null {
  return db.getFirstSync<TripRow>(
    'SELECT id, name, description, started_at, ended_at, synced, catches, meta_edited_at FROM trips WHERE id = ? AND deleted = 0',
    id,
  );
}

/** Ce qui reste à envoyer en ligne pour une sortie. */
export function tripUploadState(id: string): { trip: boolean; points: number; photos: number } {
  const t = db.getFirstSync<{ synced: number }>('SELECT synced FROM trips WHERE id = ?', id);
  const p = db.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM points WHERE trip_id = ? AND synced = 0', id);
  const f = db.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM photos WHERE trip_id = ? AND (synced = 0 OR deleted = 1)', id);
  return { trip: !!t && t.synced === 0, points: p?.n ?? 0, photos: f?.n ?? 0 };
}

export function getTripCatches(id: string): Catch[] {
  return parseCatches(getTrip(id)?.catches);
}

// ---------------------------------------------------------------- points de trace
export function insertPoint(tripId: string, p: TrackPoint): void {
  db.runSync(
    'INSERT INTO points (id, trip_id, ts, lat, lon, speed_kn, heading, accuracy, synced) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)',
    uuid(),
    tripId,
    p.ts,
    p.lat,
    p.lon,
    p.speed_kn,
    p.heading ?? null,
    p.accuracy ?? null,
  );
}

export function getTripPoints(tripId: string, sinceTs = 0): TrackPoint[] {
  return db.getAllSync<TrackPoint>(
    'SELECT ts, lat, lon, speed_kn, heading, accuracy FROM points WHERE trip_id = ? AND ts > ? ORDER BY ts',
    tripId,
    sinceTs,
  );
}

export function getLastPoint(tripId: string): TrackPoint | null {
  return db.getFirstSync<TrackPoint>(
    'SELECT ts, lat, lon, speed_kn, heading, accuracy FROM points WHERE trip_id = ? ORDER BY ts DESC LIMIT 1',
    tripId,
  );
}

// ---------------------------------------------------------------- waypoints
export function addWaypoint(w: { name: string; note?: string; lat: number; lon: number; tripId?: string | null }): Waypoint {
  const wp: Waypoint = { id: uuid(), name: w.name, note: w.note ?? null, lat: w.lat, lon: w.lon, created_at: Date.now() };
  db.runSync(
    'INSERT INTO waypoints (id, trip_id, name, note, lat, lon, created_at, synced) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
    wp.id,
    w.tripId ?? null,
    wp.name,
    wp.note ?? null,
    wp.lat,
    wp.lon,
    wp.created_at,
  );
  return wp;
}

export function updateWaypoint(id: string, name: string, note: string | null): void {
  db.runSync('UPDATE waypoints SET name = ?, note = ?, synced = 0 WHERE id = ?', name, note, id);
}

export function deleteWaypoint(id: string): void {
  db.runSync('UPDATE waypoints SET deleted = 1, synced = 0 WHERE id = ?', id);
}

export function listWaypoints(): (Waypoint & { synced: number })[] {
  return db.getAllSync(
    'SELECT id, name, note, lat, lon, created_at, synced FROM waypoints WHERE deleted = 0 ORDER BY created_at DESC',
  );
}

// ---------------------------------------------------------------- photos
export type PhotoRow = { id: string; trip_id: string; local_uri: string; created_at: number; synced: number };

export function addPhoto(tripId: string, id: string, localUri: string): void {
  db.runSync(
    'INSERT INTO photos (id, trip_id, local_uri, created_at, synced) VALUES (?, ?, ?, ?, 0)',
    id,
    tripId,
    localUri,
    Date.now(),
  );
}
export function listPhotos(tripId: string): PhotoRow[] {
  return db.getAllSync('SELECT id, trip_id, local_uri, created_at, synced FROM photos WHERE trip_id = ? AND deleted = 0 ORDER BY created_at', tripId);
}
export function deletePhoto(id: string): void {
  db.runSync('UPDATE photos SET deleted = 1 WHERE id = ?', id);
}
export function unsyncedPhotos() {
  return db.getAllSync<PhotoRow & { deleted: number }>(
    'SELECT id, trip_id, local_uri, created_at, synced, deleted FROM photos WHERE synced = 0 OR deleted = 1',
  );
}
export function markPhotoSynced(id: string) {
  db.runSync('UPDATE photos SET synced = 1 WHERE id = ?', id);
}
export function purgePhoto(id: string) {
  db.runSync('DELETE FROM photos WHERE id = ?', id);
}

// ---------------------------------------------------------------- sorties partagées avec moi
export type SharedTripRow = {
  id: string;
  owner_id: string;
  owner_pseudo: string | null;
  name: string | null;
  started_at: number;
  ended_at: number | null;
  catches: string;
  description: string | null;
  points_loaded_for: number | null;
};

export function listSharedTrips(): (SharedTripRow & { n_points: number; n_photos: number })[] {
  return db.getAllSync(
    `SELECT s.*, (SELECT COUNT(*) FROM shared_points p WHERE p.trip_id = s.id) AS n_points,
            (SELECT COUNT(*) FROM shared_photos f WHERE f.trip_id = s.id) AS n_photos
       FROM shared_trips s ORDER BY s.started_at DESC`,
  );
}
export function getSharedTrip(id: string): SharedTripRow | null {
  return db.getFirstSync<SharedTripRow>('SELECT * FROM shared_trips WHERE id = ?', id);
}
export function getSharedTripPoints(id: string): TrackPoint[] {
  return db.getAllSync<TrackPoint>('SELECT ts, lat, lon, speed_kn FROM shared_points WHERE trip_id = ? ORDER BY ts', id);
}
export function listSharedPhotos(tripId: string): { id: string; path: string }[] {
  return db.getAllSync('SELECT id, path FROM shared_photos WHERE trip_id = ?', tripId);
}

/** Remplace la copie locale des sorties partagées par ce qui est en ligne. */
export function replaceSharedTrips(
  trips: Omit<SharedTripRow, 'points_loaded_for'>[],
  photos: { id: string; trip_id: string; path: string }[],
): string[] {
  const needPoints: string[] = [];
  db.withTransactionSync(() => {
    const keep = new Set(trips.map((t) => t.id));
    for (const old of db.getAllSync<{ id: string }>('SELECT id FROM shared_trips')) {
      if (!keep.has(old.id)) {
        db.runSync('DELETE FROM shared_trips WHERE id = ?', old.id);
        db.runSync('DELETE FROM shared_points WHERE trip_id = ?', old.id);
      }
    }
    for (const t of trips) {
      const prev = db.getFirstSync<{ points_loaded_for: number | null }>('SELECT points_loaded_for FROM shared_trips WHERE id = ?', t.id);
      db.runSync(
        `INSERT OR REPLACE INTO shared_trips (id, owner_id, owner_pseudo, name, started_at, ended_at, catches, description, points_loaded_for)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        t.id,
        t.owner_id,
        t.owner_pseudo,
        t.name,
        t.started_at,
        t.ended_at,
        t.catches,
        t.description,
        prev?.points_loaded_for ?? null,
      );
      // points à (re)charger si jamais chargés ou si la sortie était encore en cours
      if (prev?.points_loaded_for == null || prev.points_loaded_for !== (t.ended_at ?? -1)) needPoints.push(t.id);
    }
    db.runSync('DELETE FROM shared_photos');
    for (const p of photos) db.runSync('INSERT OR REPLACE INTO shared_photos (id, trip_id, path) VALUES (?, ?, ?)', p.id, p.trip_id, p.path);
  });
  return needPoints;
}

export function replaceSharedPoints(tripId: string, endedAt: number | null, pts: TrackPoint[]): void {
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM shared_points WHERE trip_id = ?', tripId);
    for (const p of pts) {
      db.runSync('INSERT INTO shared_points (trip_id, ts, lat, lon, speed_kn) VALUES (?, ?, ?, ?, ?)', tripId, p.ts, p.lat, p.lon, p.speed_kn);
    }
    db.runSync('UPDATE shared_trips SET points_loaded_for = ? WHERE id = ?', endedAt ?? -1, tripId);
  });
}

export function clearSharedData(): void {
  db.execSync('DELETE FROM shared_trips; DELETE FROM shared_points; DELETE FROM shared_photos;');
  setMeta('shared_waypoints', null);
}

// ---------------------------------------------------------------- pour la synchro
export function countUnsynced(): number {
  const r = db.getFirstSync<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM points WHERE synced = 0)
          + (SELECT COUNT(*) FROM trips WHERE synced = 0)
          + (SELECT COUNT(*) FROM waypoints WHERE synced = 0)
          + (SELECT COUNT(*) FROM photos WHERE synced = 0 OR deleted = 1) AS n`,
  );
  return r?.n ?? 0;
}

/** Les sorties dont des points ou photos restent à envoyer sont renvoyées aussi (nombres attendus à jour). */
export function markTripsWithPendingChildren(): void {
  db.runSync(
    `UPDATE trips SET synced = 0
      WHERE deleted = 0 AND synced = 1
        AND (EXISTS (SELECT 1 FROM points p WHERE p.trip_id = trips.id AND p.synced = 0)
          OR EXISTS (SELECT 1 FROM photos f WHERE f.trip_id = trips.id AND f.deleted = 0 AND f.synced = 0))`,
  );
}

export function unsyncedTrips() {
  return db.getAllSync<TripRow & { deleted: number; n_points: number; n_photos: number }>(
    `SELECT t.id, t.name, t.description, t.started_at, t.ended_at, t.synced, t.deleted, t.catches, t.meta_edited_at,
            (SELECT COUNT(*) FROM points p WHERE p.trip_id = t.id) AS n_points,
            (SELECT COUNT(*) FROM photos f WHERE f.trip_id = t.id AND f.deleted = 0) AS n_photos
       FROM trips t WHERE t.synced = 0`,
  );
}

export function ownTripIds(): string[] {
  return db.getAllSync<{ id: string }>('SELECT id FROM trips WHERE deleted = 0').map((r) => r.id);
}
export function markTripSynced(id: string) {
  db.runSync('UPDATE trips SET synced = 1 WHERE id = ?', id);
}
export function purgeTrip(id: string) {
  db.runSync('DELETE FROM trips WHERE id = ?', id);
}

export function unsyncedPoints(limit: number) {
  return db.getAllSync<{
    id: string;
    trip_id: string;
    ts: number;
    lat: number;
    lon: number;
    speed_kn: number | null;
    heading: number | null;
    accuracy: number | null;
  }>(
    `SELECT p.id, p.trip_id, p.ts, p.lat, p.lon, p.speed_kn, p.heading, p.accuracy
       FROM points p JOIN trips t ON t.id = p.trip_id
      WHERE p.synced = 0 AND t.synced = 1 AND t.deleted = 0
      ORDER BY p.ts LIMIT ?`,
    limit,
  );
}
export function markPointsSynced(ids: string[]) {
  if (ids.length === 0) return;
  db.withTransactionSync(() => {
    for (const id of ids) db.runSync('UPDATE points SET synced = 1 WHERE id = ?', id);
  });
}

export function unsyncedWaypoints() {
  return db.getAllSync<{
    id: string;
    trip_id: string | null;
    name: string;
    note: string | null;
    lat: number;
    lon: number;
    created_at: number;
    deleted: number;
  }>('SELECT id, trip_id, name, note, lat, lon, created_at, deleted FROM waypoints WHERE synced = 0');
}
export function markWaypointSynced(id: string) {
  db.runSync('UPDATE waypoints SET synced = 1 WHERE id = ?', id);
}
export function purgeWaypoint(id: string) {
  db.runSync('DELETE FROM waypoints WHERE id = ?', id);
}
export function tripIsKnownOnline(id: string): boolean {
  const r = db.getFirstSync<{ synced: number; deleted: number }>('SELECT synced, deleted FROM trips WHERE id = ?', id);
  return !!r && r.synced === 1 && r.deleted === 0;
}
