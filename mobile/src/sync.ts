// Échanges avec Supabase : envoi des données du téléphone, réception de ce
// qu'on m'a partagé, liste des espèces, partage, photos.
import * as Network from 'expo-network';
import { File } from 'expo-file-system';
import { supabase } from './supabase';
import * as db from './db';
import { parseCatches, type TrackPoint } from './geo';

export type SyncResult = { ok: boolean; message: string; sent: number };

export type SharedWaypoint = {
  id: string;
  name: string;
  note: string | null;
  lat: number;
  lon: number;
  owner_pseudo: string | null;
};

let running: Promise<SyncResult> | null = null;

// ---------------------------------------------------------------- état de l'envoi (pour l'affichage)
export type SyncStatus = { running: boolean; last: SyncResult | null; at: number | null };
let status: SyncStatus = { running: false, last: null, at: null };
const listeners = new Set<(s: SyncStatus) => void>();
function setStatus(s: Partial<SyncStatus>) {
  status = { ...status, ...s };
  for (const l of listeners) l(status);
}
export function getSyncStatus(): SyncStatus {
  return status;
}
/** S'abonner aux débuts / fins d'envoi. Renvoie la fonction pour se désabonner. */
export function onSyncStatus(cb: (s: SyncStatus) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());
const errMsg = (e: unknown) =>
  e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e);

export async function isOnline(): Promise<boolean> {
  try {
    const s = await Network.getNetworkStateAsync();
    return !!s.isConnected && s.isInternetReachable !== false;
  } catch {
    return false;
  }
}

async function myId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

/** Lance une synchro (une seule à la fois). */
export function syncAll(): Promise<SyncResult> {
  if (!running) {
    setStatus({ running: true });
    running = doSync()
      .then((r) => {
        setStatus({ running: false, last: r, at: Date.now() });
        return r;
      })
      .catch((e) => {
        const r = { ok: false, message: `Erreur : ${errMsg(e)}`, sent: 0 };
        setStatus({ running: false, last: r, at: Date.now() });
        return r;
      })
      .finally(() => {
        running = null;
      });
  }
  return running;
}

/** Réglages communs (seuils pêche/route, nouvelle version de l'appli) : lisibles même sans compte. */
export async function refreshConfig(): Promise<boolean> {
  if (!supabase || !(await isOnline())) return false;
  const { data, error } = await supabase
    .from('app_config')
    .select('arret_max_kn, peche_max_kn, latest_version, android_url, ios_url, update_message')
    .limit(1)
    .maybeSingle();
  if (error || !data) return false;
  const before = JSON.stringify(db.getAppConfig());
  db.setAppConfig(data as db.AppConfig);
  return before !== JSON.stringify(data);
}

async function doSync(): Promise<SyncResult> {
  if (!supabase) return { ok: false, message: 'Supabase non configuré (.env)', sent: 0 };
  if (!(await isOnline())) return { ok: false, message: 'Pas de réseau', sent: 0 };
  const me = await myId();
  if (!me) return { ok: false, message: 'Non connecté', sent: 0 };

  let sent = 0;
  try {
    // 1. Sorties (créées, modifiées ou supprimées). Les nombres de points et de
    //    photos attendus permettent au site d'afficher « envoi incomplet ».
    db.markTripsWithPendingChildren();
    for (const t of db.unsyncedTrips()) {
      if (t.deleted) {
        // effacer d'abord les fichiers photo en ligne de cette sortie
        const { data: ph } = await supabase.from('photos').select('path').eq('trip_id', t.id).eq('user_id', me);
        if (ph && ph.length) await supabase.storage.from('photos').remove(ph.map((p) => p.path as string));
        const { error } = await supabase.from('trips').delete().eq('id', t.id);
        if (error) throw error;
        for (const p of db.unsyncedPhotos().filter((p) => p.trip_id === t.id)) {
          deleteLocalFile(p.local_uri);
          db.purgePhoto(p.id);
        }
        db.purgeTrip(t.id);
      } else {
        const { error } = await supabase.from('trips').upsert(
          {
            id: t.id,
            name: t.name,
            description: t.description,
            meta_edited_at: iso(t.meta_edited_at),
            started_at: iso(t.started_at),
            ended_at: iso(t.ended_at),
            catches: parseCatches(t.catches),
            expected_points: t.n_points,
            expected_photos: t.n_photos,
          },
          { onConflict: 'id' },
        );
        if (error) throw error;
        db.markTripSynced(t.id);
      }
      sent++;
    }

    // 2. Points de trace, par paquets de 500
    for (;;) {
      const batch = db.unsyncedPoints(500);
      if (batch.length === 0) break;
      const rows = batch.map((p) => ({
        id: p.id,
        trip_id: p.trip_id,
        ts: iso(p.ts),
        lat: p.lat,
        lon: p.lon,
        speed_kn: p.speed_kn,
        heading: p.heading,
        accuracy: p.accuracy,
      }));
      const { error } = await supabase.from('points').upsert(rows, { onConflict: 'id' });
      if (error) throw error;
      db.markPointsSynced(batch.map((p) => p.id));
      sent += batch.length;
    }

    // 3. Waypoints
    for (const w of db.unsyncedWaypoints()) {
      if (w.deleted) {
        const { error } = await supabase.from('waypoints').delete().eq('id', w.id);
        if (error) throw error;
        db.purgeWaypoint(w.id);
      } else {
        const tripId = w.trip_id && db.tripIsKnownOnline(w.trip_id) ? w.trip_id : null;
        const { error } = await supabase.from('waypoints').upsert(
          { id: w.id, trip_id: tripId, name: w.name, note: w.note, lat: w.lat, lon: w.lon, created_at: iso(w.created_at) },
          { onConflict: 'id' },
        );
        if (error) throw error;
        db.markWaypointSynced(w.id);
      }
      sent++;
    }

    // 4. Photos (envoi du fichier puis de sa fiche)
    for (const p of db.unsyncedPhotos()) {
      const path = `${me}/${p.trip_id}/${p.id}.jpg`;
      if (p.deleted) {
        if (p.synced) {
          await supabase.from('photos').delete().eq('id', p.id);
          await supabase.storage.from('photos').remove([path]);
        }
        deleteLocalFile(p.local_uri);
        db.purgePhoto(p.id);
        continue;
      }
      if (!db.tripIsKnownOnline(p.trip_id)) continue; // la sortie doit être en ligne d'abord
      const file = new File(p.local_uri);
      if (!file.exists) {
        db.purgePhoto(p.id);
        continue;
      }
      const bytes = await file.bytes();
      const up = await supabase.storage.from('photos').upload(path, bytes, { contentType: 'image/jpeg', upsert: false });
      if (up.error && !/exist|duplicate/i.test(up.error.message)) throw up.error;
      const { error } = await supabase
        .from('photos')
        .upsert({ id: p.id, trip_id: p.trip_id, path }, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
      db.markPhotoSynced(p.id);
      sent++;
    }

    // 5. Ce qui vient d'en ligne : noms/descriptions corrigés sur le site,
    //    espèces, réglages communs, ce qu'on m'a partagé
    await pullOwnDetails(me);
    await refreshSpecies();
    await refreshConfig();
    await refreshShared(me);

    db.setMeta('last_sync', String(Date.now()));
    db.setMeta('last_sync_error', null);
    return { ok: true, message: sent ? `${sent} élément(s) envoyé(s)` : 'Tout est à jour', sent };
  } catch (e: unknown) {
    let msg = errMsg(e);
    // colonne inconnue du serveur : le script de mise à jour de la base n'a pas été lancé
    if (/description|expected_p|meta_edited_at|app_config/.test(msg) && /column|schema cache|does not exist|relation/i.test(msg)) {
      msg = "la base en ligne n'est pas à jour : lance supabase/v03.sql dans Supabase (SQL Editor)";
    }
    db.setMeta('last_sync_error', msg);
    return { ok: false, message: `Erreur : ${msg}`, sent };
  }
}

function deleteLocalFile(uri: string) {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // déjà absent
  }
}

async function pullOwnDetails(me: string) {
  if (!supabase) return;
  const ids = db.ownTripIds();
  if (ids.length === 0) return;
  const { data } = await supabase.from('trips').select('id, name, description, meta_edited_at').eq('user_id', me).not('meta_edited_at', 'is', null);
  for (const t of data ?? []) {
    db.applyServerDetails(t.id as string, t.name as string | null, t.description as string | null, t.meta_edited_at ? Date.parse(t.meta_edited_at as string) : null);
  }
}

async function refreshSpecies() {
  if (!supabase) return;
  const { data, error } = await supabase.from('species').select('id, name').eq('active', true).order('position').order('name');
  if (!error && data && data.length) db.setMetaJSON('species', data);
}

async function pseudosOf(ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!supabase || ids.length === 0) return map;
  const { data } = await supabase.from('profiles').select('id, pseudo').in('id', [...new Set(ids)]);
  for (const p of data ?? []) map.set(p.id as string, p.pseudo as string);
  return map;
}

async function fetchAllPoints(tripId: string): Promise<TrackPoint[]> {
  const all: TrackPoint[] = [];
  if (!supabase) return all;
  const page = 1000; // Supabase renvoie 1000 lignes maximum par requête
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase
      .from('points')
      .select('ts, lat, lon, speed_kn')
      .eq('trip_id', tripId)
      .order('ts', { ascending: true })
      .range(from, from + page - 1);
    if (error) throw error;
    for (const p of data ?? []) all.push({ ts: Date.parse(p.ts as string), lat: p.lat, lon: p.lon, speed_kn: p.speed_kn });
    if (!data || data.length < page) break;
  }
  return all;
}

/** Récupère les sorties et points que d'autres m'ont partagés (copie gardée pour la mer). */
async function refreshShared(me: string) {
  if (!supabase) return;
  const { data: trips, error } = await supabase
    .from('trips')
    .select('id, user_id, name, description, started_at, ended_at, catches')
    .neq('user_id', me);
  if (error) throw error;
  const { data: wps } = await supabase.from('waypoints').select('id, user_id, name, note, lat, lon').neq('user_id', me);
  const pseudos = await pseudosOf([...(trips ?? []).map((t) => t.user_id as string), ...(wps ?? []).map((w) => w.user_id as string)]);

  const tripIds = (trips ?? []).map((t) => t.id as string);
  const { data: photos } = tripIds.length
    ? await supabase.from('photos').select('id, trip_id, path').in('trip_id', tripIds)
    : { data: [] as { id: string; trip_id: string; path: string }[] };

  const rows = (trips ?? []).map((t) => ({
    id: t.id as string,
    owner_id: t.user_id as string,
    owner_pseudo: pseudos.get(t.user_id as string) ?? null,
    name: t.name as string | null,
    started_at: Date.parse(t.started_at as string),
    ended_at: t.ended_at ? Date.parse(t.ended_at as string) : null,
    catches: JSON.stringify(t.catches ?? []),
    description: (t.description as string | null) ?? null,
  }));
  const needPoints = db.replaceSharedTrips(rows, (photos ?? []) as { id: string; trip_id: string; path: string }[]);
  for (const id of needPoints) {
    const t = rows.find((r) => r.id === id);
    db.replaceSharedPoints(id, t?.ended_at ?? null, await fetchAllPoints(id));
  }

  const list: SharedWaypoint[] = (wps ?? []).map((w) => ({
    id: w.id as string,
    name: w.name as string,
    note: w.note as string | null,
    lat: w.lat as number,
    lon: w.lon as number,
    owner_pseudo: pseudos.get(w.user_id as string) ?? null,
  }));
  db.setMetaJSON('shared_waypoints', list);
}

export function getSharedWaypoints(): SharedWaypoint[] {
  return db.getMetaJSON<SharedWaypoint[]>('shared_waypoints', []);
}

// ---------------------------------------------------------------- partage

export type UserHit = { id: string; pseudo: string };

/** Cherche un utilisateur par début de pseudo ou par numéro. */
export async function findUsers(q: string): Promise<UserHit[]> {
  if (!supabase || q.trim().length < 2) return [];
  const { data, error } = await supabase.rpc('find_users', { q: q.trim() });
  if (error) throw error;
  return (data ?? []) as UserHit[];
}

/** Partage plusieurs sorties et points d'un coup. */
export async function shareItems(target: UserHit, items: { tripIds: string[]; waypointIds: string[] }): Promise<string> {
  if (!supabase) return 'Supabase non configuré';
  if (!(await isOnline())) return 'Pas de réseau : réessaie au port.';
  const r = await syncAll(); // les éléments doivent exister en ligne avant d'être partagés
  if (!r.ok) return `Synchro impossible avant partage : ${r.message}`;
  const { data, error } = await supabase.rpc('share_items', {
    p_target: target.id,
    p_trip_ids: items.tripIds,
    p_waypoint_ids: items.waypointIds,
  });
  if (error) return `Erreur : ${error.message}`;
  const n = Number(data ?? 0);
  const total = items.tripIds.length + items.waypointIds.length;
  return n === total
    ? `Partagé avec ${target.pseudo} (${n} élément${n > 1 ? 's' : ''})`
    : `Partagé avec ${target.pseudo} : ${n} nouveau(x), ${total - n} déjà partagé(s)`;
}

export type ShareRow = { id: string; shared_with: string; pseudo: string };

/** Avec qui cette sortie (ou ce point) est-elle partagée ? */
export async function listShares(item: { tripId?: string; waypointId?: string }): Promise<ShareRow[]> {
  if (!supabase || !(await isOnline())) return [];
  const me = await myId();
  let q = supabase.from('shares').select('id, shared_with').eq('owner_id', me ?? '');
  q = item.tripId ? q.eq('trip_id', item.tripId) : q.eq('waypoint_id', item.waypointId ?? '');
  const { data } = await q;
  const pseudos = await pseudosOf((data ?? []).map((s) => s.shared_with as string));
  return (data ?? []).map((s) => ({
    id: s.id as string,
    shared_with: s.shared_with as string,
    pseudo: pseudos.get(s.shared_with as string) ?? '?',
  }));
}

export async function unshare(shareId: string): Promise<string | null> {
  if (!supabase) return 'Supabase non configuré';
  const { error } = await supabase.from('shares').delete().eq('id', shareId);
  return error ? error.message : null;
}

/** Adresses temporaires (1 h) pour afficher des photos en ligne. */
export async function signedPhotoUrls(paths: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!supabase || paths.length === 0 || !(await isOnline())) return map;
  const { data } = await supabase.storage.from('photos').createSignedUrls(paths, 3600);
  for (const d of data ?? []) if (d.signedUrl && d.path) map.set(d.path, d.signedUrl);
  return map;
}
