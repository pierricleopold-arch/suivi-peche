// Calculs du site (mêmes règles que l'appli) : distances, modes, stats, exports.

export const METERS_PER_NM = 1852;
export const MS_TO_KNOTS = 1.943844;

export function distanceM(lat1, lon1, lat2, lon2) {
  const R = 6371008.8;
  const r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r;
  const dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** t = { arretMax, pecheMax } en nœuds */
export function modeFor(speedKn, t) {
  if (speedKn == null || speedKn < t.arretMax) return 'ARRET';
  if (speedKn <= t.pecheMax) return 'PECHE';
  return 'ROUTE';
}

export const MODE_LABEL = { ARRET: 'Arrêt', PECHE: 'Pêche', ROUTE: 'Route' };
export const MODE_COLOR = { ARRET: '#8A8F98', PECHE: '#F28C28', ROUTE: '#1F6FEB' };

/**
 * Vitesse lissée (médiane glissante sur 5 points) pour éviter qu'une vague
 * ou un point GPS aberrant ne change le mode.
 * points : [{ ts (ms), lat, lon, speed_kn }]
 */
export function smoothedSpeeds(points, window = 5) {
  const raw = points.map((p, i) => {
    if (p.speed_kn != null) return p.speed_kn;
    if (i === 0) return null;
    const q = points[i - 1];
    const dt = (p.ts - q.ts) / 1000;
    return dt > 0 ? (distanceM(q.lat, q.lon, p.lat, p.lon) / dt) * MS_TO_KNOTS : null;
  });
  const half = Math.floor(window / 2);
  return raw.map((_, i) => {
    const vals = raw.slice(Math.max(0, i - half), i + half + 1).filter((v) => v != null).sort((a, b) => a - b);
    if (!vals.length) return null;
    const m = Math.floor(vals.length / 2);
    return vals.length % 2 ? vals[m] : (vals[m - 1] + vals[m]) / 2;
  });
}

/** Découpe la trace en morceaux de même mode, pour les colorer sur la carte. */
export function segmentsByMode(points, speeds, t) {
  const segs = [];
  let cur = null;
  for (let i = 0; i < points.length; i++) {
    const m = modeFor(speeds[i], t);
    const ll = [points[i].lat, points[i].lon];
    if (!cur || cur.mode !== m) {
      const start = cur ? [cur.latlngs[cur.latlngs.length - 1], ll] : [ll];
      cur = { mode: m, latlngs: start };
      segs.push(cur);
    } else {
      cur.latlngs.push(ll);
    }
  }
  return segs;
}

export function computeStats(points, speeds, t) {
  const timeByMode = { ARRET: 0, PECHE: 0, ROUTE: 0 };
  const distByMode = { ARRET: 0, PECHE: 0, ROUTE: 0 };
  let dist = 0;
  let max = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const d = distanceM(a.lat, a.lon, b.lat, b.lon);
    const dt = b.ts - a.ts;
    const sa = speeds[i - 1];
    const sb = speeds[i];
    const seg = sa != null && sb != null ? (sa + sb) / 2 : sb ?? sa;
    const m = modeFor(seg, t);
    dist += d;
    if (dt > 0) timeByMode[m] += dt;
    distByMode[m] += d;
    if (sb != null && sb > max) max = sb;
  }
  const durationMs = points.length > 1 ? points[points.length - 1].ts - points[0].ts : 0;
  const distanceNm = dist / METERS_PER_NM;
  return {
    durationMs,
    distanceNm,
    maxSpeedKn: max,
    avgSpeedKn: durationMs > 0 ? distanceNm / (durationMs / 3600000) : 0,
    timeByMode,
    distNmByMode: {
      ARRET: distByMode.ARRET / METERS_PER_NM,
      PECHE: distByMode.PECHE / METERS_PER_NM,
      ROUTE: distByMode.ROUTE / METERS_PER_NM,
    },
    points: points.length,
  };
}

export function formatDuration(ms) {
  const totalMin = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`;
}

export function formatDateTime(ms) {
  return new Date(ms).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatTime(ms) {
  return new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export function formatLatLon(lat, lon) {
  const f = (v, pos, neg) => {
    const a = Math.abs(v);
    const deg = Math.floor(a);
    const min = (a - deg) * 60;
    return `${deg}°${min.toFixed(3).replace('.', ',')}' ${v >= 0 ? pos : neg}`;
  };
  return `${f(lat, 'N', 'S')}  ${f(lon, 'E', 'W')}`;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toGPX({ name, desc = '', points = [], waypoints = [] }) {
  const d = desc ? `<desc>${esc(desc)}</desc>` : '';
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Suivi peche" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${esc(name)}</name>${d}</metadata>`,
  ];
  for (const w of waypoints) {
    out.push(`  <wpt lat="${w.lat.toFixed(7)}" lon="${w.lon.toFixed(7)}"><time>${new Date(w.created_at).toISOString()}</time><name>${esc(w.name)}</name>${w.note ? `<desc>${esc(w.note)}</desc>` : ''}</wpt>`);
  }
  if (points.length) {
    out.push(`  <trk><name>${esc(name)}</name>${d}<trkseg>`);
    for (const p of points) {
      out.push(`    <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}"><time>${new Date(p.ts).toISOString()}</time>${p.speed_kn != null ? `<extensions><speed_kn>${Number(p.speed_kn).toFixed(2)}</speed_kn></extensions>` : ''}</trkpt>`);
    }
    out.push('  </trkseg></trk>');
  }
  out.push('</gpx>');
  return out.join('\n');
}

/** CSV (séparateur « ; » et virgule décimale : s'ouvre directement dans Excel en français). */
export function toCSV(points, speeds, t) {
  const num = (v, d) => (v == null ? '' : Number(v).toFixed(d).replace('.', ','));
  const rows = ['date_heure_utc;latitude;longitude;vitesse_gps_nd;vitesse_lissee_nd;cap_deg;precision_m;mode'];
  points.forEach((p, i) => {
    rows.push([
      new Date(p.ts).toISOString(),
      num(p.lat, 7),
      num(p.lon, 7),
      num(p.speed_kn, 2),
      num(speeds[i], 2),
      p.heading == null ? '' : Math.round(p.heading),
      p.accuracy == null ? '' : Math.round(p.accuracy),
      MODE_LABEL[modeFor(speeds[i], t)],
    ].join(';'));
  });
  return rows.join('\r\n');
}

/** Point de la trace le plus proche d'une position (pour l'info-bulle). */
export function nearestIndex(points, lat, lon) {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d = distanceM(lat, lon, points[i].lat, points[i].lon);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return { index: best, distanceM: bestD };
}

/** Point le plus éloigné du point de départ. */
export function farthestFromStart(points) {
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
  return { index: best, point: points[best], distanceNm: bestD / METERS_PER_NM };
}

/** Prises : ne garde que les espèces avec un nombre ou un poids. */
export function cleanCatches(list) {
  return (Array.isArray(list) ? list : []).filter((c) => (c.n != null && c.n > 0) || (c.kg != null && c.kg > 0));
}

export function catchesSummary(list) {
  return cleanCatches(list)
    .map((c) => [c.n > 0 ? c.n : '', c.name, c.kg > 0 ? `(${String(c.kg).replace('.', ',')} kg)` : ''].filter(Boolean).join(' '))
    .join(' · ');
}

// ---- v0.3 : carte des prises (mêmes règles que l'appli)
/** Poids pris (kg) : toutes espèces, ou une seule si speciesName est donné. */
export function catchWeight(list, speciesName) {
  return cleanCatches(list)
    .filter((c) => !speciesName || c.name === speciesName)
    .reduce((s, c) => s + (c.kg > 0 ? c.kg : 0), 0);
}
/** Rayon du rond (px) : surface proportionnelle au poids (36 px pour le plus gros, 6 px minimum). */
export function catchRadius(kg, maxKg) {
  if (!(kg > 0) || !(maxKg > 0)) return 7;
  return Math.max(6, 36 * Math.sqrt(kg / maxKg));
}
export const kgText = (kg) => `${String(Math.round(kg * 10) / 10).replace('.', ',')} kg`;
