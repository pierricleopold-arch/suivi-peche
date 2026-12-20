// Envoi des données locales vers Supabase dès qu'il y a du réseau.
import * as Network from 'expo-network';
import { supabase } from './supabase';
import * as db from './db';

export type SyncResult = { ok: boolean; message: string; sent: number };

export type SharedWaypoint = {
  id: string;
  name: string;
  note: string | null;
  lat: number;
  lon: number;
  owner_email: string | null;
};

let running: Promise<SyncResult> | null = null;

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

export async function isOnline(): Promise<boolean> {
  try {
    const s = await Network.getNetworkStateAsync();
    return !!s.isConnected && s.isInternetReachable !== false;
  } catch {
    return false;
  }
}

/** Lance une synchro (une seule à la fois). */
export function syncAll(): Promise<SyncResult> {
  if (!running) {
    running = doSync().finally(() => {
      running = null;
    });
  }
  return running;
}

async function doSync(): Promise<SyncResult> {
  if (!supabase) return { ok: false, message: 'Supabase non configuré (.env)', sent: 0 };
  if (!(await isOnline())) return { ok: false, message: 'Pas de réseau', sent: 0 };
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return { ok: false, message: 'Non connecté', sent: 0 };

  let sent = 0;
  try {
    // 1. Sorties (créées, modifiées ou supprimées)
    for (const t of db.unsyncedTrips()) {
      if (t.deleted) {
        const { error } = await supabase.from('trips').delete().eq('id', t.id);
        if (error) throw error;
        db.purgeTrip(t.id);
      } else {
        const { error } = await supabase
          .from('trips')
          .upsert({ id: t.id, name: t.name, started_at: iso(t.started_at), ended_at: iso(t.ended_at) }, { onConflict: 'id' });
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

    // 4. Points partagés par les autres (gardés en cache pour la mer)
    await refreshSharedWaypoints();

    db.setMeta('last_sync', String(Date.now()));
    return { ok: true, message: sent ? `${sent} élément(s) envoyé(s)` : 'Tout est à jour', sent };
  } catch (e: unknown) {
    const msg = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e);
    db.setMeta('last_sync_error', msg);
    return { ok: false, message: `Erreur : ${msg}`, sent };
  }
}

async function refreshSharedWaypoints(): Promise<void> {
  if (!supabase) return;
  const { data: shares, error } = await supabase
    .from('shares')
    .select('waypoint_id, owner_email')
    .not('waypoint_id', 'is', null);
  if (error || !shares) return;
  const { data: userData } = await supabase.auth.getUser();
  const me = userData.user?.id;
  const ids = shares.map((s) => s.waypoint_id as string);
  if (ids.length === 0) {
    db.setMetaJSON('shared_waypoints', []);
    return;
  }
  const { data: wps } = await supabase.from('waypoints').select('id, name, note, lat, lon, user_id').in('id', ids);
  const emailById = new Map(shares.map((s) => [s.waypoint_id as string, s.owner_email as string | null]));
  const list: SharedWaypoint[] = (wps ?? [])
    .filter((w) => w.user_id !== me)
    .map((w) => ({ id: w.id, name: w.name, note: w.note, lat: w.lat, lon: w.lon, owner_email: emailById.get(w.id) ?? null }));
  db.setMetaJSON('shared_waypoints', list);
}

export function getSharedWaypoints(): SharedWaypoint[] {
  return db.getMetaJSON<SharedWaypoint[]>('shared_waypoints', []);
}

/** Partager une sortie ou un point avec un autre compte (par e-mail). */
export async function shareItem(email: string, item: { tripId?: string; waypointId?: string }): Promise<string> {
  if (!supabase) return 'Supabase non configuré';
  const r = await syncAll(); // l'élément doit exister en ligne avant d'être partagé
  if (!r.ok && r.message !== 'Tout est à jour') {
    if (!(await isOnline())) return 'Pas de réseau : réessaie au port.';
  }
  const { error } = await supabase.rpc('share_item', {
    p_email: email,
    p_trip_id: item.tripId ?? null,
    p_waypoint_id: item.waypointId ?? null,
  });
  return error ? `Erreur : ${error.message}` : `Partagé avec ${email}`;
}
