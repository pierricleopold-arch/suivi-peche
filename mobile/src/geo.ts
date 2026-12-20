// Fonctions de calcul pures (sans dépendance au téléphone) : distances,
// vitesses, modes de navigation, export GPX. Testables sur ordinateur.

export const METERS_PER_NM = 1852; // 1 mille nautique = 1852 m
export const MS_TO_KNOTS = 1.943844; // 1 m/s = 1,943844 nœuds

export type Mode = 'ARRET' | 'PECHE' | 'ROUTE';

/** Seuils de vitesse (en nœuds) pour classer un point. */
export const SPEED_THRESHOLDS = {
  arretMax: 0.5, // en dessous : à l'arrêt / au mouillage
  pecheMax: 5, // entre les deux : en pêche ; au-dessus : en route
};

export type TrackPoint = {
  ts: number; // date-heure en millisecondes (UTC)
  lat: number;
  lon: number;
  speed_kn: number | null;
  heading?: number | null;
  accuracy?: number | null;
};

export type Waypoint = {
  id: string;
  name: string;
  note?: string | null;
  lat: number;
  lon: number;
  created_at: number;
};

/** Distance en mètres entre deux positions (formule de haversine). */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371008.8; // rayon moyen de la Terre en mètres
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function modeForSpeed(speedKn: number | null, t = SPEED_THRESHOLDS): Mode {
  if (speedKn == null || speedKn < t.arretMax) return 'ARRET';
  if (speedKn <= t.pecheMax) return 'PECHE';
  return 'ROUTE';
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Vitesse d'un nouveau point en nœuds : celle donnée par le GPS si elle est valide,
 * sinon calculée à partir du point précédent (seulement si les deux positions sont précises).
 */
export function pointSpeedKn(
  gpsSpeedMs: number | null | undefined,
  prev: { ts: number; lat: number; lon: number; accuracy?: number | null } | null,
  cur: { ts: number; lat: number; lon: number; accuracy?: number | null },
): number | null {
  if (gpsSpeedMs != null && gpsSpeedMs >= 0) return gpsSpeedMs * MS_TO_KNOTS;
  if (!prev) return null;
  const dt = (cur.ts - prev.ts) / 1000;
  if (dt <= 0) return null;
  const precise = (a?: number | null) => a == null || a <= 30;
  if (!precise(prev.accuracy) || !precise(cur.accuracy)) return null;
  return (distanceM(prev.lat, prev.lon, cur.lat, cur.lon) / dt) * MS_TO_KNOTS;
}

// ---------------------------------------------------------------------------
// Régimes d'enregistrement : le téléphone prend plus ou moins de points selon
// la vitesse pour économiser la batterie.
// ---------------------------------------------------------------------------

export type RegimeSettings = {
  label: string;
  highAccuracy: boolean; // GPS précis (sinon précision ~100 m, moins gourmand)
  timeIntervalMs: number; // délai minimal entre deux points (Android)
  distanceIntervalM: number; // déplacement minimal entre deux points (Android + iPhone)
  maxAccuracyM: number; // on jette les points moins précis que ça
};

export const REGIMES: Record<Mode, RegimeSettings> = {
  ARRET: { label: 'Arrêt', highAccuracy: false, timeIntervalMs: 120_000, distanceIntervalM: 25, maxAccuracyM: 150 },
  PECHE: { label: 'Pêche', highAccuracy: true, timeIntervalMs: 20_000, distanceIntervalM: 10, maxAccuracyM: 50 },
  ROUTE: { label: 'Route', highAccuracy: true, timeIntervalMs: 30_000, distanceIntervalM: 150, maxAccuracyM: 50 },
};

/** Seuils avec hystérésis pour éviter de changer de régime à chaque vague. */
export const REGIME_SWITCH = {
  enterRouteKn: 5.5,
  leaveRouteKn: 4.5,
  enterArretKn: 0.4,
  leaveArretKn: 0.8,
  leaveArretDistanceM: 80, // si on a bougé de plus de 80 m depuis l'arrêt, on repart
  minSwitchIntervalMs: 60_000, // pas plus d'un changement par minute
};

/**
 * Choisit le régime suivant.
 * @param current régime actuel
 * @param recentSpeeds dernières vitesses connues (nœuds), la plus récente à la fin
 * @param movedFromAnchorM distance depuis l'endroit où l'on s'est arrêté (si régime ARRET)
 */
export function nextRegime(current: Mode, recentSpeeds: number[], movedFromAnchorM: number | null): Mode {
  const s = REGIME_SWITCH;
  const last3 = recentSpeeds.slice(-3);
  const m = last3.length >= 3 ? median(last3) : null;

  if (current === 'ARRET') {
    if (movedFromAnchorM != null && movedFromAnchorM > s.leaveArretDistanceM) return 'PECHE';
    if (m != null && m > s.leaveArretKn) return m >= s.enterRouteKn ? 'ROUTE' : 'PECHE';
    return 'ARRET';
  }
  if (m == null) return current;
  if (current === 'ROUTE') {
    if (m < s.enterArretKn) return 'ARRET';
    if (m < s.leaveRouteKn) return 'PECHE';
    return 'ROUTE';
  }
  // PECHE
  if (m >= s.enterRouteKn) return 'ROUTE';
  if (m < s.enterArretKn) return 'ARRET';
  return 'PECHE';
}

// ---------------------------------------------------------------------------
// Statistiques d'une sortie
// ---------------------------------------------------------------------------

export type TripStats = {
  durationMs: number;
  distanceNm: number;
  maxSpeedKn: number;
  avgSpeedKn: number;
  timeByMode: Record<Mode, number>; // ms passées dans chaque mode
  points: number;
};

export function computeStats(points: TrackPoint[], t = SPEED_THRESHOLDS): TripStats {
  const timeByMode: Record<Mode, number> = { ARRET: 0, PECHE: 0, ROUTE: 0 };
  let dist = 0;
  let maxSpeed = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const d = distanceM(a.lat, a.lon, b.lat, b.lon);
    const dt = b.ts - a.ts;
    dist += d;
    // vitesse du segment : moyenne des deux points, sinon distance / temps
    const segSpeed =
      a.speed_kn != null && b.speed_kn != null
        ? (a.speed_kn + b.speed_kn) / 2
        : dt > 0
          ? (d / (dt / 1000)) * MS_TO_KNOTS
          : null;
    if (dt > 0) timeByMode[modeForSpeed(segSpeed, t)] += dt;
    if (b.speed_kn != null && b.speed_kn > maxSpeed) maxSpeed = b.speed_kn;
  }
  const durationMs = points.length > 1 ? points[points.length - 1].ts - points[0].ts : 0;
  const distanceNm = dist / METERS_PER_NM;
  return {
    durationMs,
    distanceNm,
    maxSpeedKn: maxSpeed,
    avgSpeedKn: durationMs > 0 ? distanceNm / (durationMs / 3_600_000) : 0,
    timeByMode,
    points: points.length,
  };
}

// ---------------------------------------------------------------------------
// Mise en forme
// ---------------------------------------------------------------------------

export function formatDuration(ms: number): string {
  const totalMin = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
}

export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Coordonnées façon carte marine : 48°21,456' N  4°29,812' W */
export function formatLatLon(lat: number, lon: number): string {
  const f = (v: number, pos: string, neg: string) => {
    const a = Math.abs(v);
    const deg = Math.floor(a);
    const min = (a - deg) * 60;
    return `${deg}°${min.toFixed(3).replace('.', ',')}' ${v >= 0 ? pos : neg}`;
  };
  return `${f(lat, 'N', 'S')}  ${f(lon, 'E', 'W')}`;
}

// ---------------------------------------------------------------------------
// Export GPX (lisible par Navionics, OpenCPN, Google Earth…)
// ---------------------------------------------------------------------------

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function toGPX(opts: { name: string; points?: TrackPoint[]; waypoints?: Waypoint[] }): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    '<gpx version="1.1" creator="Suivi peche" xmlns="http://www.topografix.com/GPX/1/1">',
  );
  lines.push(`  <metadata><name>${esc(opts.name)}</name></metadata>`);
  for (const w of opts.waypoints ?? []) {
    lines.push(`  <wpt lat="${w.lat.toFixed(7)}" lon="${w.lon.toFixed(7)}">`);
    lines.push(`    <time>${new Date(w.created_at).toISOString()}</time>`);
    lines.push(`    <name>${esc(w.name)}</name>`);
    if (w.note) lines.push(`    <desc>${esc(w.note)}</desc>`);
    lines.push('  </wpt>');
  }
  if (opts.points && opts.points.length > 0) {
    lines.push(`  <trk><name>${esc(opts.name)}</name><trkseg>`);
    for (const p of opts.points) {
      lines.push(
        `    <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}"><time>${new Date(p.ts).toISOString()}</time>` +
          (p.speed_kn != null ? `<extensions><speed_kn>${p.speed_kn.toFixed(2)}</speed_kn></extensions>` : '') +
          '</trkpt>',
      );
    }
    lines.push('  </trkseg></trk>');
  }
  lines.push('</gpx>');
  return lines.join('\n');
}
