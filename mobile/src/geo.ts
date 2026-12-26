// Fonctions de calcul pures (sans dépendance au téléphone) : distances,
// vitesses, modes de navigation, simplification de trace, export GPX.
// Testables sur ordinateur.

export const METERS_PER_NM = 1852; // 1 mille nautique = 1852 m
export const MS_TO_KNOTS = 1.943844; // 1 m/s = 1,943844 nœuds

export type Mode = 'ARRET' | 'PECHE' | 'ROUTE';
export type Thresholds = { arretMax: number; pecheMax: number };

/** Seuils par défaut (en nœuds). La vitesse max de pêche se règle dans l'onglet Compte. */
export const DEFAULT_THRESHOLDS: Thresholds = {
  arretMax: 0.5, // en dessous : à l'arrêt / dérive lente
  pecheMax: 8, // entre les deux : en pêche (traîne) ; au-dessus : en route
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

/** Prise d'une espèce sur une sortie. */
export type Catch = { id: number; name: string; n: number | null; kg: number | null };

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

export function modeForSpeed(speedKn: number | null, t: Thresholds = DEFAULT_THRESHOLDS): Mode {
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
// Régimes GPS (réglage « batterie maximale ») : le GPS lit la position au plus
// toutes les 15 s, et on ne GARDE que les points utiles (virages, voir plus bas).
// ---------------------------------------------------------------------------

export type RegimeSettings = {
  label: string;
  highAccuracy: boolean; // GPS précis (sinon précision ~100 m, moins gourmand)
  timeIntervalMs: number; // délai minimal entre deux lectures (Android)
  distanceIntervalM: number; // déplacement minimal entre deux lectures (Android + iPhone)
  maxAccuracyM: number; // on ignore les lectures moins précises que ça
  turnToleranceM: number; // écart à la ligne droite au-delà duquel on garde un point
  maxGapMs: number; // on garde quand même un point au moins toutes les… (pour la vitesse)
};

export const REGIMES: Record<Mode, RegimeSettings> = {
  ARRET: { label: 'Arrêt', highAccuracy: false, timeIntervalMs: 60_000, distanceIntervalM: 25, maxAccuracyM: 150, turnToleranceM: 25, maxGapMs: 10 * 60_000 },
  PECHE: { label: 'Pêche', highAccuracy: true, timeIntervalMs: 15_000, distanceIntervalM: 20, maxAccuracyM: 50, turnToleranceM: 10, maxGapMs: 3 * 60_000 },
  ROUTE: { label: 'Route', highAccuracy: true, timeIntervalMs: 15_000, distanceIntervalM: 60, maxAccuracyM: 50, turnToleranceM: 25, maxGapMs: 5 * 60_000 },
};

export const REGIME_SWITCH = {
  enterArretKn: 0.4,
  leaveArretKn: 0.8,
  leaveArretDistanceM: 80, // si on a bougé de plus de 80 m depuis l'arrêt, on repart
  routeMarginUpKn: 1.5, // passe en route au-dessus de (vitesse max pêche + 1,5 nd)
  routeMarginDownKn: 0.5, // revient en pêche sous (vitesse max pêche − 0,5 nd)
  minSwitchIntervalMs: 60_000, // pas plus d'un changement par minute
};

/**
 * Choisit le régime suivant (avec hystérésis pour ne pas changer à chaque vague).
 * @param recentSpeeds dernières vitesses connues (nœuds), la plus récente à la fin
 * @param movedFromAnchorM distance depuis l'endroit où l'on s'est arrêté (si régime ARRET)
 */
export function nextRegime(
  current: Mode,
  recentSpeeds: number[],
  movedFromAnchorM: number | null,
  t: Thresholds = DEFAULT_THRESHOLDS,
): Mode {
  const s = REGIME_SWITCH;
  const enterRoute = t.pecheMax + s.routeMarginUpKn;
  const leaveRoute = t.pecheMax - s.routeMarginDownKn;
  const last3 = recentSpeeds.slice(-3);
  const m = last3.length >= 3 ? median(last3) : null;

  if (current === 'ARRET') {
    if (movedFromAnchorM != null && movedFromAnchorM > s.leaveArretDistanceM) return 'PECHE';
    if (m != null && m > s.leaveArretKn) return m >= enterRoute ? 'ROUTE' : 'PECHE';
    return 'ARRET';
  }
  if (m == null) return current;
  if (current === 'ROUTE') {
    if (m < s.enterArretKn) return 'ARRET';
    if (m < leaveRoute) return 'PECHE';
    return 'ROUTE';
  }
  if (m >= enterRoute) return 'ROUTE';
  if (m < s.enterArretKn) return 'ARRET';
  return 'PECHE';
}

// ---------------------------------------------------------------------------
// Simplification « au fil de l'eau » : peu de points en ligne droite, un point
// à chaque changement de direction. On garde le dernier point lu tant que les
// points lus depuis le dernier point gardé restent proches de la ligne droite
// (écart < tolérance). Dès qu'un point s'en écarte, on garde le point d'avant
// (c'est le virage).
// ---------------------------------------------------------------------------

export type SimplifyState = { anchor: TrackPoint | null; buffer: TrackPoint[] };
export const emptySimplifyState = (): SimplifyState => ({ anchor: null, buffer: [] });

/** Écart (m) entre le point p et le segment a→b, en projection locale. */
export function offsetFromSegmentM(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
  p: { lat: number; lon: number },
): number {
  const kx = 111320 * Math.cos((a.lat * Math.PI) / 180);
  const ky = 110540;
  const bx = (b.lon - a.lon) * kx;
  const by = (b.lat - a.lat) * ky;
  const px = (p.lon - a.lon) * kx;
  const py = (p.lat - a.lat) * ky;
  const len2 = bx * bx + by * by;
  const t = len2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
  return Math.hypot(px - t * bx, py - t * by);
}

/** Ajoute un point lu ; renvoie les points à enregistrer (0, 1 ou 2). */
export function simplifyPush(
  state: SimplifyState,
  p: TrackPoint,
  toleranceM: number,
  maxGapMs: number,
): { state: SimplifyState; keep: TrackPoint[] } {
  if (!state.anchor) return { state: { anchor: p, buffer: [] }, keep: [p] };
  const keep: TrackPoint[] = [];
  let anchor = state.anchor;
  let buffer = state.buffer;

  // 1. Virage ? un point intermédiaire s'écarte de la ligne anchor → p
  if (buffer.length > 0) {
    let maxOff = 0;
    for (const q of buffer) maxOff = Math.max(maxOff, offsetFromSegmentM(anchor, p, q));
    if (maxOff > toleranceM) {
      const corner = buffer[buffer.length - 1];
      keep.push(corner);
      anchor = corner;
      buffer = [];
    }
  }
  // 2. Trop longtemps sans point gardé : on garde celui-ci
  if (p.ts - anchor.ts >= maxGapMs || buffer.length >= 200) {
    keep.push(p);
    return { state: { anchor: p, buffer: [] }, keep };
  }
  return { state: { anchor, buffer: [...buffer, p] }, keep };
}

/** Garde de force le point p (changement de mode, fin de sortie…). */
export function simplifyForce(state: SimplifyState, p: TrackPoint): { state: SimplifyState; keep: TrackPoint[] } {
  if (state.anchor && state.anchor.ts === p.ts) return { state: { anchor: p, buffer: [] }, keep: [] };
  return { state: { anchor: p, buffer: [] }, keep: [p] };
}

/** Fin de sortie : renvoie le dernier point lu s'il n'a pas été gardé. */
export function simplifyFlush(state: SimplifyState): TrackPoint[] {
  return state.buffer.length ? [state.buffer[state.buffer.length - 1]] : [];
}

// ---------------------------------------------------------------------------
// Statistiques d'une sortie
// ---------------------------------------------------------------------------

export type Farthest = { point: TrackPoint; distanceNm: number; index: number };

/** Point le plus éloigné du point de départ de la sortie. */
export function farthestFromStart(points: TrackPoint[]): Farthest | null {
  if (points.length < 2) return null;
  const s = points[0];
  let best = 0;
  let bestD = -1;
  for (let i = 1; i < points.length; i++) {
    const d = distanceM(s.lat, s.lon, points[i].lat, points[i].lon);
    if (d > bestD) {
      bestD = d;
      best = i;
    }
  }
  return { point: points[best], distanceNm: bestD / METERS_PER_NM, index: best };
}

export type TripStats = {
  durationMs: number;
  distanceNm: number;
  maxSpeedKn: number;
  avgSpeedKn: number;
  timeByMode: Record<Mode, number>; // ms passées dans chaque mode
  points: number;
  farthest: Farthest | null;
};

export function computeStats(points: TrackPoint[], t: Thresholds = DEFAULT_THRESHOLDS): TripStats {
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
    farthest: farthestFromStart(points),
  };
}

// ---------------------------------------------------------------------------
// Prises
// ---------------------------------------------------------------------------

export function parseCatches(json: string | null | undefined): Catch[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((c) => c && typeof c.name === 'string') : [];
  } catch {
    return [];
  }
}

/** Ne garde que les espèces avec un nombre ou un poids. */
export function cleanCatches(list: Catch[]): Catch[] {
  return list.filter((c) => (c.n != null && c.n > 0) || (c.kg != null && c.kg > 0));
}

export function catchesSummary(list: Catch[]): string {
  return cleanCatches(list)
    .map((c) => {
      const parts: string[] = [];
      if (c.n != null && c.n > 0) parts.push(`${c.n}`);
      parts.push(c.name);
      if (c.kg != null && c.kg > 0) parts.push(`(${String(c.kg).replace('.', ',')} kg)`);
      return parts.join(' ');
    })
    .join(' · ');
}

/** Lit un nombre tapé (virgule ou point acceptés). */
export function parseNumberInput(s: string): number | null {
  const t = s.replace(',', '.').replace(/[^0-9.]/g, '');
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

// ---------------------------------------------------------------------------
// Comptes : numéro de téléphone
// ---------------------------------------------------------------------------

/** Garde les chiffres ; +33 6… et 0033 6… deviennent 06… */
export function normalizePhone(p: string): string {
  let d = p.replace(/\D/g, '');
  if (d.startsWith('0033')) d = '0' + d.slice(4);
  else if (d.startsWith('33') && d.length === 11) d = '0' + d.slice(2);
  return d;
}

/**
 * Identifiant technique du compte à partir du numéro : adresse « + » de la
 * boîte de l'administrateur (ex. pierric.leopold+tel0612345678@gmail.com).
 * Aucun e-mail n'est envoyé si « Confirm email » est désactivé dans Supabase.
 */
export function phoneToLogin(phone: string, baseEmail: string): string {
  const [user, domain] = baseEmail.trim().toLowerCase().split('@');
  return `${user}+tel${normalizePhone(phone)}@${domain}`;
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

const pad2 = (n: number) => String(n).padStart(2, '0');

export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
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

export const fmt1 = (v: number) => v.toFixed(1).replace('.', ',');

// ---------------------------------------------------------------------------
// Export GPX (lisible par Navionics, OpenCPN, Google Earth…)
// ---------------------------------------------------------------------------

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function toGPX(opts: { name: string; points?: TrackPoint[]; waypoints?: Waypoint[]; description?: string }): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<gpx version="1.1" creator="Suivi peche" xmlns="http://www.topografix.com/GPX/1/1">');
  lines.push(`  <metadata><name>${esc(opts.name)}</name>${opts.description ? `<desc>${esc(opts.description)}</desc>` : ''}</metadata>`);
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

// ---------------------------------------------------------------------------
// Carte des prises
// ---------------------------------------------------------------------------

/**
 * Centre des zones pêchées : moyenne des positions pondérée par le temps passé
 * en pêche ou à l'arrêt (vitesse ≤ seuil pêche). Même calcul que sur le site.
 * Si la sortie n'a que de la route : centre de toute la trace.
 */
export function fishingCenter(points: TrackPoint[], t: Thresholds = DEFAULT_THRESHOLDS): { lat: number; lon: number; minutes: number } | null {
  if (points.length === 0) return null;
  let sw = 0;
  let sLat = 0;
  let sLon = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dt = (b.ts - a.ts) / 1000;
    if (dt <= 0) continue;
    const v = a.speed_kn != null && b.speed_kn != null ? (a.speed_kn + b.speed_kn) / 2 : (b.speed_kn ?? a.speed_kn);
    if (v != null && v > t.pecheMax) continue;
    sw += dt;
    sLat += ((a.lat + b.lat) / 2) * dt;
    sLon += ((a.lon + b.lon) / 2) * dt;
  }
  if (sw > 0) return { lat: sLat / sw, lon: sLon / sw, minutes: sw / 60 };
  const n = points.length;
  return { lat: points.reduce((s, p) => s + p.lat, 0) / n, lon: points.reduce((s, p) => s + p.lon, 0) / n, minutes: 0 };
}

/** Poids pris (kg) : toutes espèces, ou une seule si speciesName est donné. */
export function catchWeight(list: Catch[], speciesName?: string | null): number {
  return cleanCatches(list)
    .filter((c) => !speciesName || c.name === speciesName)
    .reduce((s, c) => s + (c.kg ?? 0), 0);
}

/** Rayon du rond (px) : surface proportionnelle au poids (36 px pour le plus gros, 6 px minimum pour rester visible). */
export function catchRadius(kg: number, maxKg: number): number {
  if (!(kg > 0) || !(maxKg > 0)) return 7;
  return Math.max(6, 36 * Math.sqrt(kg / maxKg));
}

/** Compare deux versions « 0.3.0 » : > 0 si a est plus récente que b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
