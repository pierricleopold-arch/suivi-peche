// Stockage local sur le téléphone (SQLite). Tout est enregistré ici d'abord,
// même sans réseau ; la synchronisation envoie ensuite vers Supabase.
import * as SQLite from 'expo-sqlite';
import * as Crypto from 'expo-crypto';
import type { TrackPoint, Waypoint } from './geo';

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
`);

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

// ---------------------------------------------------------------- sorties
export type TripRow = {
  id: string;
  name: string | null;
  started_at: number;
  ended_at: number | null;
  synced: number;
};

export function createTrip(): TripRow {
  const now = Date.now();
  const d = new Date(now);
  const name = `Sortie du ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
  const trip: TripRow = { id: uuid(), name, started_at: now, ended_at: null, synced: 0 };
  db.runSync(
    'INSERT INTO trips (id, name, started_at, ended_at, synced) VALUES (?, ?, ?, NULL, 0)',
    trip.id,
    trip.name,
    trip.started_at,
  );
  return trip;
}

export function endTrip(id: string): void {
  db.runSync('UPDATE trips SET ended_at = ?, synced = 0 WHERE id = ?', Date.now(), id);
}

export function renameTrip(id: string, name: string): void {
  db.runSync('UPDATE trips SET name = ?, synced = 0 WHERE id = ?', name, id);
}

/** Suppression : marquée ici, effacée en ligne à la prochaine synchro. */
export function deleteTrip(id: string): void {
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM points WHERE trip_id = ?', id);
    db.runSync('UPDATE trips SET deleted = 1, synced = 0 WHERE id = ?', id);
  });
}

export function listTrips(): (TripRow & { n_points: number; n_unsynced: number })[] {
  return db.getAllSync(
    `SELECT t.id, t.name, t.started_at, t.ended_at, t.synced,
            COUNT(p.id) AS n_points,
            COALESCE(SUM(CASE WHEN p.synced = 0 THEN 1 ELSE 0 END), 0) AS n_unsynced
       FROM trips t LEFT JOIN points p ON p.trip_id = t.id
      WHERE t.deleted = 0
      GROUP BY t.id
      ORDER BY t.started_at DESC`,
  );
}

export function getTrip(id: string): TripRow | null {
  return db.getFirstSync<TripRow>(
    'SELECT id, name, started_at, ended_at, synced FROM trips WHERE id = ? AND deleted = 0',
    id,
  );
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

// ---------------------------------------------------------------- pour la synchro
export function countUnsynced(): number {
  const r = db.getFirstSync<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM points WHERE synced = 0)
          + (SELECT COUNT(*) FROM trips WHERE synced = 0)
          + (SELECT COUNT(*) FROM waypoints WHERE synced = 0) AS n`,
  );
  return r?.n ?? 0;
}

export function unsyncedTrips() {
  return db.getAllSync<TripRow & { deleted: number }>(
    'SELECT id, name, started_at, ended_at, synced, deleted FROM trips WHERE synced = 0',
  );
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
