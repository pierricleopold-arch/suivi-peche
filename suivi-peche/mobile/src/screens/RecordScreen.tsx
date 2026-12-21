// Écran principal : carte, bouton Démarrer/Arrêter, bouton « Marquer un point ».
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { COLORS } from '../config';
import * as db from '../db';
import { computeStats, distanceM, fmt1, formatDuration, formatTime, METERS_PER_NM, REGIMES, type TrackPoint } from '../geo';
import MapView, { type MapHandle, type MapPoint, type MapWaypoint } from '../map/MapView';
import { getSharedWaypoints } from '../sync';
import { currentRegime, isRecordingRunning, requestPermissions, resumeTrip, startTrip, stopTrip } from '../tracking';
import { Btn } from '../components/ui';
import WaypointModal from '../components/WaypointModal';
import type { TripRef } from '../components/TripSheet';

type Props = {
  viewTrip: TripRef | null; // sortie passée à afficher (choisie dans « Sorties »)
  onClearView: () => void;
  onTripEnded: (tripId: string) => void; // ouvre la fiche de la sortie (prises, photos)
  focus: { lat: number; lon: number; key: number } | null; // point à centrer (choisi dans « Points »)
  dataVersion: number; // change quand les points ont été modifiés ailleurs
  onDataChanged: () => void;
};

const toMap = (pts: TrackPoint[]): MapPoint[] => pts.map((p) => [p.lat, p.lon, p.speed_kn, p.ts]);

export default function RecordScreen({ viewTrip, onClearView, onTripEnded, focus, dataVersion, onDataChanged }: Props) {
  const viewTripId = viewTrip?.id ?? null;
  const map = useRef<MapHandle>(null);
  const mapReady = useRef(false);
  const [recording, setRecording] = useState(false);
  const [tripId, setTripId] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [distanceNm, setDistanceNm] = useState(0);
  const [nPoints, setNPoints] = useState(0);
  const [speedKn, setSpeedKn] = useState<number | null>(null);
  const [regime, setRegime] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [follow, setFollow] = useState(true);
  const [base, setBase] = useState<'osm' | 'ocean'>('osm');
  const [seamarks, setSeamarks] = useState(true);
  const [wp, setWp] = useState<{ lat: number; lon: number; name: string } | null>(null);
  const lastTs = useRef(0);
  const lastPt = useRef<TrackPoint | null>(null);
  const lastFix = useRef<Location.LocationObject | null>(null);
  const watch = useRef<Location.LocationSubscription | null>(null);

  // ------------------------------------------------------------- affichage de la carte
  const pushWaypoints = useCallback(() => {
    const own: MapWaypoint[] = db.listWaypoints().map((w) => ({ id: w.id, name: w.name, lat: w.lat, lon: w.lon }));
    const shared: MapWaypoint[] = getSharedWaypoints().map((w) => ({ id: w.id, name: w.name, lat: w.lat, lon: w.lon, shared: true }));
    map.current?.setWaypoints([...own, ...shared]);
  }, []);

  const redrawActiveTrack = useCallback((id: string | null) => {
    lastTs.current = 0;
    lastPt.current = null;
    if (!id) {
      map.current?.setTrack([]);
      setDistanceNm(0);
      setNPoints(0);
      return;
    }
    const pts = db.getTripPoints(id);
    map.current?.setTrack(toMap(pts));
    const st = computeStats(pts);
    setDistanceNm(st.distanceNm);
    setNPoints(pts.length);
    if (pts.length) {
      lastTs.current = pts[pts.length - 1].ts;
      lastPt.current = pts[pts.length - 1];
    }
  }, []);

  const showViewedTrip = useCallback(() => {
    if (!viewTrip) return;
    const pts = viewTrip.shared ? db.getSharedTripPoints(viewTrip.id) : db.getTripPoints(viewTrip.id);
    map.current?.setTrack(toMap(pts));
    const far = computeStats(pts, db.getThresholds()).farthest;
    if (far) map.current?.setFarthest(far.point.lat, far.point.lon, `${fmt1(far.distanceNm)} NM à ${formatTime(far.point.ts)}`);
    map.current?.fit();
  }, [viewTrip]);

  const onMapReady = useCallback(() => {
    mapReady.current = true;
    map.current?.setBase(base);
    map.current?.setSeamarks(seamarks);
    const th = db.getThresholds();
    map.current?.setThresholds(th.arretMax, th.pecheMax);
    pushWaypoints();
    if (viewTripId) {
      showViewedTrip();
    } else {
      redrawActiveTrack(tripId);
    }
    if (lastFix.current) {
      const c = lastFix.current.coords;
      map.current?.setPosition(c.latitude, c.longitude, c.accuracy);
    }
  }, [base, seamarks, pushWaypoints, viewTripId, tripId, redrawActiveTrack, showViewedTrip]);

  // ------------------------------------------------------------- position en direct (point bleu)
  const startWatch = useCallback(async () => {
    if (watch.current) return;
    const perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted') return;
    watch.current = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, distanceInterval: 5, timeInterval: 3000 },
      (loc) => {
        lastFix.current = loc;
        const c = loc.coords;
        if (mapReady.current) map.current?.setPosition(c.latitude, c.longitude, c.accuracy);
        if (c.speed != null && c.speed >= 0) setSpeedKn(c.speed * 1.943844);
      },
    );
  }, []);

  useEffect(() => {
    startWatch();
    return () => {
      watch.current?.remove();
      watch.current = null;
    };
  }, [startWatch]);

  // ------------------------------------------------------------- reprise au lancement
  const resumeChecked = useRef(false);
  useEffect(() => {
    if (resumeChecked.current) return;
    resumeChecked.current = true;
    (async () => {
      const id = db.getMeta('active_trip');
      if (!id) return;
      const trip = db.getTrip(id);
      const running = await isRecordingRunning();
      setTripId(id);
      setStartedAt(trip?.started_at ?? Date.now());
      if (running) {
        setRecording(true);
        if (mapReady.current) redrawActiveTrack(id);
      } else {
        Alert.alert('Sortie non terminée', "L'enregistrement s'est arrêté (appli fermée ?). Que veux-tu faire ?", [
          {
            text: 'Terminer la sortie',
            style: 'destructive',
            onPress: async () => {
              await stopTrip();
              setRecording(false);
              setTripId(null);
              onDataChanged();
            },
          },
          {
            text: 'Reprendre',
            onPress: async () => {
              const ok = await resumeTrip();
              setRecording(ok);
              if (mapReady.current) redrawActiveTrack(id);
              if (!ok) Alert.alert('Échec', 'Impossible de relancer le GPS.');
            },
          },
        ]);
      }
    })();
  }, [redrawActiveTrack, onDataChanged]);

  // ------------------------------------------------------------- mise à jour pendant l'enregistrement
  useEffect(() => {
    if (!recording || !tripId) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      setRegime(currentRegime());
      const fresh = db.getTripPoints(tripId, lastTs.current);
      if (fresh.length === 0) return;
      let add = 0;
      let prev = lastPt.current;
      for (const p of fresh) {
        if (prev) add += distanceM(prev.lat, prev.lon, p.lat, p.lon);
        prev = p;
      }
      lastPt.current = prev;
      lastTs.current = fresh[fresh.length - 1].ts;
      setDistanceNm((d) => d + add / METERS_PER_NM);
      setNPoints((n) => n + fresh.length);
      if (!viewTripId) map.current?.appendTrack(toMap(fresh));
    }, 4000);
    return () => clearInterval(timer);
  }, [recording, tripId, viewTripId]);

  // ------------------------------------------------------------- réactions aux autres écrans
  useEffect(() => {
    if (!mapReady.current) return;
    if (viewTripId) {
      setFollow(false);
      map.current?.setFollow(false);
      showViewedTrip();
    } else {
      redrawActiveTrack(tripId);
    }
  }, [viewTripId, tripId, redrawActiveTrack, showViewedTrip]);

  useEffect(() => {
    if (!mapReady.current) return;
    pushWaypoints();
    const th = db.getThresholds();
    map.current?.setThresholds(th.arretMax, th.pecheMax);
  }, [dataVersion, pushWaypoints]);

  useEffect(() => {
    if (focus && mapReady.current) {
      map.current?.centerOn(focus.lat, focus.lon, 15);
      setFollow(false);
    }
  }, [focus]);

  // ------------------------------------------------------------- actions
  const doStart = async (background: boolean) => {
    const r = await startTrip(background);
    if (!r.ok) {
      Alert.alert('Démarrage impossible', r.reason);
      return;
    }
    onClearView();
    setTripId(r.tripId);
    setStartedAt(Date.now());
    setRecording(true);
    setRegime('PECHE');
    redrawActiveTrack(r.tripId);
    startWatch();
    setFollow(true);
    map.current?.setFollow(true);
    onDataChanged();
  };

  const onStart = async () => {
    const perms = await requestPermissions();
    if (!perms.foreground) {
      Alert.alert('Localisation refusée', "L'appli a besoin du GPS pour enregistrer la trace.", [
        { text: 'Annuler', style: 'cancel' },
        { text: 'Ouvrir les réglages', onPress: () => Linking.openSettings() },
      ]);
      return;
    }
    if (!perms.background) {
      const how =
        Platform.OS === 'ios'
          ? 'Réglages > Suivi pêche > Position > « Toujours ».'
          : 'Paramètres > Applis > Suivi pêche > Autorisations > Position > « Toujours autoriser ».';
      Alert.alert(
        'Autorisation « Toujours » conseillée',
        `Sans elle, la trace risque de s'arrêter quand l'écran est verrouillé.\n\n${how}`,
        [
          { text: 'Ouvrir les réglages', onPress: () => Linking.openSettings() },
          { text: 'Démarrer quand même', onPress: () => doStart(false) },
        ],
      );
      return;
    }
    doStart(true);
  };

  const onStop = () => {
    Alert.alert('Terminer la sortie ?', undefined, [
      { text: 'Continuer', style: 'cancel' },
      {
        text: 'Terminer',
        style: 'destructive',
        onPress: async () => {
          const id = await stopTrip();
          setRecording(false);
          setTripId(null);
          setRegime(null);
          if (id) onTripEnded(id);
          onDataChanged();
        },
      },
    ]);
  };

  const onMark = async () => {
    let lat: number | undefined;
    let lon: number | undefined;
    if (lastFix.current && Date.now() - lastFix.current.timestamp < 60_000) {
      lat = lastFix.current.coords.latitude;
      lon = lastFix.current.coords.longitude;
    } else {
      try {
        const perm = await Location.requestForegroundPermissionsAsync();
        if (perm.status !== 'granted') return;
        const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
        lat = loc.coords.latitude;
        lon = loc.coords.longitude;
        startWatch();
      } catch {
        Alert.alert('Position inconnue', "Pas de position GPS pour l'instant. Réessaie dans quelques secondes.");
        return;
      }
    }
    const d = new Date();
    setWp({ lat, lon, name: `Point ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` });
  };

  const saveWp = (name: string, note: string | null) => {
    if (!wp) return;
    db.addWaypoint({ name, note: note ?? undefined, lat: wp.lat, lon: wp.lon, tripId: recording ? tripId : null });
    setWp(null);
    pushWaypoints();
    onDataChanged();
  };

  const viewedTrip = viewTrip ? (viewTrip.shared ? db.getSharedTrip(viewTrip.id) : db.getTrip(viewTrip.id)) : null;
  const regimeLabel = regime && regime in REGIMES ? REGIMES[regime as keyof typeof REGIMES].label : null;

  return (
    <View style={styles.container}>
      <MapView
        ref={map}
        onReady={onMapReady}
        onFollowChange={setFollow}
        onLongPress={(lat, lon) => setWp({ lat, lon, name: 'Nouveau point' })}
      />

      {/* Bandeau d'état */}
      <View style={styles.topCard} pointerEvents="box-none">
        {viewedTrip ? (
          <View style={styles.viewBanner}>
            <Text style={styles.viewText} numberOfLines={1}>
              Affichage : {viewedTrip.name}
            </Text>
            <Pressable onPress={onClearView} hitSlop={12}>
              <Text style={styles.viewClose}>✕</Text>
            </Pressable>
          </View>
        ) : null}
        <View style={styles.statusRow}>
          <View style={[styles.dot, { backgroundColor: recording ? COLORS.stop : COLORS.stopped }]} />
          <Text style={styles.status}>
            {recording ? `ENREGISTREMENT${regimeLabel ? ' · ' + regimeLabel : ''}` : 'Prêt'}
          </Text>
        </View>
        <View style={styles.stats}>
          <Stat label="Durée" value={recording && startedAt ? formatDuration(now - startedAt) : '—'} />
          <Stat label="Distance" value={recording ? `${distanceNm.toFixed(1)} NM` : '—'} />
          <Stat label="Vitesse" value={speedKn != null ? `${speedKn.toFixed(1)} nd` : '—'} />
          <Stat label="Points" value={recording ? String(nPoints) : '—'} />
        </View>
      </View>

      {/* Boutons de carte */}
      <View style={styles.mapButtons}>
        <Pressable
          style={[styles.pill, follow && styles.pillOn]}
          onPress={() => {
            setFollow(true);
            map.current?.setFollow(true);
          }}
        >
          <Text style={[styles.pillText, follow && styles.pillTextOn]}>◎ Centrer</Text>
        </Pressable>
        <Pressable
          style={styles.pill}
          onPress={() => {
            const b = base === 'osm' ? 'ocean' : 'osm';
            setBase(b);
            map.current?.setBase(b);
          }}
        >
          <Text style={styles.pillText}>{base === 'osm' ? 'Fond : plan' : 'Fond : océan'}</Text>
        </Pressable>
        <Pressable
          style={[styles.pill, seamarks && styles.pillOn]}
          onPress={() => {
            setSeamarks(!seamarks);
            map.current?.setSeamarks(!seamarks);
          }}
        >
          <Text style={[styles.pillText, seamarks && styles.pillTextOn]}>Balises</Text>
        </Pressable>
        {viewTripId || recording ? (
          <Pressable style={styles.pill} onPress={() => map.current?.fit()}>
            <Text style={styles.pillText}>⤢ Trace</Text>
          </Pressable>
        ) : null}
      </View>

      {/* Gros boutons du bas */}
      <View style={styles.bottom}>
        <Btn label="📍  MARQUER UN POINT" big color={COLORS.navy} onPress={onMark} style={{ marginBottom: 10 }} />
        {recording ? (
          <Btn label="■  ARRÊTER LA SORTIE" big color={COLORS.stop} onPress={onStop} />
        ) : (
          <Btn label="▶  DÉMARRER LA SORTIE" big color={COLORS.start} onPress={onStart} />
        )}
      </View>

      <WaypointModal
        visible={!!wp}
        title="Nouveau point"
        lat={wp?.lat ?? 0}
        lon={wp?.lon ?? 0}
        initialName={wp?.name ?? ''}
        onSave={saveWp}
        onCancel={() => setWp(null)}
      />
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topCard: {
    position: 'absolute',
    top: 8,
    left: 8,
    right: 8,
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: 14,
    padding: 10,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  viewBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.navy,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 8,
  },
  viewText: { color: '#fff', fontWeight: '700', flex: 1 },
  viewClose: { color: '#fff', fontSize: 18, fontWeight: '800', paddingLeft: 10 },
  statusRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 6 },
  dot: { width: 12, height: 12, borderRadius: 6, marginRight: 8 },
  status: { fontSize: 15, fontWeight: '800', color: COLORS.text },
  stats: { flexDirection: 'row' },
  stat: { flex: 1, alignItems: 'center' },
  statValue: { fontSize: 19, fontWeight: '800', color: COLORS.text, fontVariant: ['tabular-nums'] },
  statLabel: { fontSize: 11, color: COLORS.muted, marginTop: 1 },
  mapButtons: { position: 'absolute', right: 10, top: 132, gap: 8, alignItems: 'flex-end' },
  pill: {
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  pillOn: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  pillText: { fontSize: 13, fontWeight: '700', color: COLORS.text },
  pillTextOn: { color: '#fff' },
  bottom: { position: 'absolute', left: 12, right: 12, bottom: 12 },
});
