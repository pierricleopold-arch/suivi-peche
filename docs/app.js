import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import * as A from './analyse.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const $ = (s) => document.querySelector(s);
const show = (el, on = true) => el.classList.toggle('hidden', !on);
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  show(t);
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => show(t, false), 3500);
}

function download(fileName, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const safeName = (s) => (s || 'export').replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/\s+/g, '_') || 'export';

// ------------------------------------------------------------------ état
const state = {
  user: null,
  trips: [],
  shares: [],
  waypoints: [],
  selected: null,
  points: [],
  speeds: [],
  thresholds: loadThresholds(),
  emails: {}, // id -> e-mail (rempli seulement pour le compte administrateur)
};

function loadThresholds() {
  try {
    const t = JSON.parse(localStorage.getItem('seuils') || 'null');
    if (t && t.arretMax >= 0 && t.pecheMax > 0) return t;
  } catch { /* stockage indisponible */ }
  return { arretMax: 0.5, pecheMax: 5 };
}
function saveThresholds() {
  try { localStorage.setItem('seuils', JSON.stringify(state.thresholds)); } catch { /* pas grave */ }
}

// ------------------------------------------------------------------ démarrage
const configured = SUPABASE_URL.startsWith('https://') && !SUPABASE_URL.includes('xxxx') && SUPABASE_KEY.length > 20;
if (!configured) {
  show($('#setup'));
  throw new Error('config.js non rempli');
}
const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

sb.auth.onAuthStateChange((_event, session) => {
  const was = state.user?.id;
  state.user = session?.user ?? null;
  if (state.user && state.user.id !== was) enterApp();
  if (!state.user) {
    show($('#app'), false);
    show($('#login'));
  }
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-msg').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#password').value });
  if (error) $('#login-msg').textContent = 'Connexion impossible : ' + error.message;
});
$('#signup').addEventListener('click', async () => {
  const { data, error } = await sb.auth.signUp({ email: $('#email').value.trim(), password: $('#password').value });
  $('#login-msg').textContent = error
    ? 'Création impossible : ' + error.message
    : data.session ? '' : 'Compte créé : confirme-le avec le lien reçu par e-mail.';
});
$('#logout').addEventListener('click', () => sb.auth.signOut());

// ------------------------------------------------------------------ carte
const map = L.map('map', { zoomControl: true }).setView([48.35, -4.55], 9);
const bases = {
  'Plan (OpenStreetMap)': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }),
  'Océan (Esri)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 18, maxNativeZoom: 13, attribution: 'Esri, GEBCO, NOAA',
  }),
};
const seamarks = L.tileLayer('https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenSeaMap' });
bases['Plan (OpenStreetMap)'].addTo(map);
seamarks.addTo(map);
const trackLayer = L.layerGroup().addTo(map);
const wpLayer = L.layerGroup().addTo(map);
L.control.layers(bases, { 'Balisage (OpenSeaMap)': seamarks, 'Points': wpLayer }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
let hoverMarker = null;

map.on('click', (e) => {
  if (!state.points.length) return;
  const { index, distanceM } = A.nearestIndex(state.points, e.latlng.lat, e.latlng.lng);
  const metersPerPixel = 40075016 * Math.cos((e.latlng.lat * Math.PI) / 180) / 2 ** (map.getZoom() + 8);
  if (index < 0 || distanceM > metersPerPixel * 25) return;
  const p = state.points[index];
  const s = state.speeds[index];
  const mode = A.MODE_LABEL[A.modeFor(s, state.thresholds)];
  L.popup()
    .setLatLng([p.lat, p.lon])
    .setContent(`<b>${A.formatTime(p.ts)}</b> — ${s == null ? '?' : s.toFixed(1).replace('.', ',')} nd<br>${mode}<br><small>${A.formatLatLon(p.lat, p.lon)}</small>`)
    .openOn(map);
});

// ------------------------------------------------------------------ seuils
$('#t-arret').value = state.thresholds.arretMax;
$('#t-peche').value = state.thresholds.pecheMax;
for (const id of ['#t-arret', '#t-peche']) {
  $(id).addEventListener('change', () => {
    const a = parseFloat($('#t-arret').value);
    const p = parseFloat($('#t-peche').value);
    if (!(a >= 0) || !(p > a)) {
      toast('Seuils invalides : il faut 0 ≤ arrêt < pêche');
      return;
    }
    state.thresholds = { arretMax: a, pecheMax: p };
    saveThresholds();
    if (state.selected) renderTrip(false);
  });
}

// ------------------------------------------------------------------ onglets
document.querySelectorAll('.tab').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
    show($('#trips-panel'), b.dataset.tab === 'trips');
    show($('#points-panel'), b.dataset.tab === 'points');
  }),
);
$('#search').addEventListener('input', renderTripList);

// ------------------------------------------------------------------ données
async function enterApp() {
  show($('#login'), false);
  show($('#app'));
  $('#user-email').textContent = state.user.email;
  setTimeout(() => map.invalidateSize(), 50);
  await loadAll();
}

async function loadAll() {
  const [trips, shares, wps] = await Promise.all([
    sb.from('trips').select('id, name, started_at, ended_at, user_id').order('started_at', { ascending: false }),
    sb.from('shares').select('*'),
    sb.from('waypoints').select('id, name, note, lat, lon, created_at, user_id').order('created_at', { ascending: false }),
  ]);
  for (const r of [trips, shares, wps]) if (r.error) toast('Erreur : ' + r.error.message);
  state.trips = (trips.data || []).map((t) => ({ ...t, started_ms: Date.parse(t.started_at), ended_ms: t.ended_at ? Date.parse(t.ended_at) : null }));
  state.shares = shares.data || [];
  const em = await sb.rpc('user_emails');
  state.emails = Object.fromEntries((em.data || []).map((u) => [u.id, u.email]));
  state.waypoints = (wps.data || []).map((w) => ({ ...w, created_at: Date.parse(w.created_at) }));
  renderTripList();
  renderWaypoints();
}

function ownerEmailOfTrip(t) {
  const s = state.shares.find((x) => x.trip_id === t.id && x.shared_with === state.user.id);
  return s?.owner_email ?? state.emails[t.user_id] ?? 'quelqu’un';
}

function renderTripList() {
  const q = $('#search').value.trim().toLowerCase();
  const ul = $('#trip-list');
  ul.innerHTML = '';
  const list = state.trips.filter((t) => !q || (t.name || '').toLowerCase().includes(q) || A.formatDateTime(t.started_ms).includes(q));
  if (!list.length) {
    ul.innerHTML = '<li class="muted" style="cursor:default">Aucune sortie. Elles apparaissent ici après la synchronisation de l’appli.</li>';
    return;
  }
  for (const t of list) {
    const li = document.createElement('li');
    if (state.selected?.id === t.id) li.classList.add('active');
    const mine = t.user_id === state.user.id;
    const dur = t.ended_ms ? A.formatDuration(t.ended_ms - t.started_ms) : 'en cours / non terminée';
    li.innerHTML = `<div class="t-name">${escapeHtml(t.name || 'Sortie')}${mine ? '' : `<span class="tag">${escapeHtml(ownerEmailOfTrip(t))}</span>`}</div>
      <div class="t-sub">${A.formatDateTime(t.started_ms)} · ${dur}</div>`;
    li.addEventListener('click', () => selectTrip(t.id));
    ul.appendChild(li);
  }
}

async function fetchAllPoints(tripId) {
  const all = [];
  const page = 1000; // Supabase renvoie 1000 lignes maximum par requête
  for (let from = 0; ; from += page) {
    const { data, error } = await sb
      .from('points')
      .select('ts, lat, lon, speed_kn, heading, accuracy')
      .eq('trip_id', tripId)
      .order('ts', { ascending: true })
      .range(from, from + page - 1);
    if (error) throw error;
    all.push(...data);
    if (data.length < page) break;
  }
  return all.map((p) => ({ ...p, ts: Date.parse(p.ts) }));
}

async function selectTrip(id) {
  const t = state.trips.find((x) => x.id === id);
  if (!t) return;
  state.selected = t;
  renderTripList();
  show($('#details'));
  $('#d-name').textContent = t.name || 'Sortie';
  $('#d-sub').textContent = 'Chargement…';
  try {
    state.points = await fetchAllPoints(id);
  } catch (e) {
    toast('Erreur : ' + e.message);
    state.points = [];
  }
  renderTrip(true);
  setTimeout(() => map.invalidateSize(), 50);
}

function renderTrip(fit) {
  const t = state.selected;
  const pts = state.points;
  const th = state.thresholds;
  state.speeds = A.smoothedSpeeds(pts);
  const sp = state.speeds;

  // carte
  trackLayer.clearLayers();
  for (const seg of A.segmentsByMode(pts, sp, th)) {
    L.polyline(seg.latlngs, { color: A.MODE_COLOR[seg.mode], weight: 4, opacity: 0.9 }).addTo(trackLayer);
  }
  if (pts.length) {
    L.circleMarker([pts[0].lat, pts[0].lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#1E8E3E', fillOpacity: 1 }).bindTooltip('Départ').addTo(trackLayer);
    const last = pts[pts.length - 1];
    L.circleMarker([last.lat, last.lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#D93025', fillOpacity: 1 }).bindTooltip('Arrivée').addTo(trackLayer);
    if (fit) map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lon])), { padding: [30, 30] });
  }

  // en-tête et stats
  const st = A.computeStats(pts, sp, th);
  const mine = t.user_id === state.user.id;
  $('#d-sub').textContent = `${A.formatDateTime(t.started_ms)}${mine ? '' : ' · ' + ownerEmailOfTrip(t)} · ${st.points} points`;
  const f1 = (v) => v.toFixed(1).replace('.', ',');
  $('#d-stats').innerHTML = [
    ['Durée', A.formatDuration(st.durationMs), ''],
    ['Distance', `${f1(st.distanceNm)} NM`, ''],
    ['Vitesse moy.', `${f1(st.avgSpeedKn)} nd`, ''],
    ['Vitesse max', `${f1(st.maxSpeedKn)} nd`, ''],
    ['En pêche', `${A.formatDuration(st.timeByMode.PECHE)} · ${f1(st.distNmByMode.PECHE)} NM`, 'peche'],
    ['En route', `${A.formatDuration(st.timeByMode.ROUTE)} · ${f1(st.distNmByMode.ROUTE)} NM`, 'route'],
    ['À l’arrêt', A.formatDuration(st.timeByMode.ARRET), 'arret'],
  ].map(([l, v, c]) => `<div class="stat ${c}"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');

  // actions
  const act = $('#d-actions');
  act.innerHTML = '';
  const btn = (label, cls, fn) => {
    const b = document.createElement('button');
    b.className = 'btn small ' + cls;
    b.textContent = label;
    b.addEventListener('click', fn);
    act.appendChild(b);
  };
  btn('GPX', '', () => download(`${safeName(t.name)}.gpx`, A.toGPX({ name: t.name || 'Sortie', points: pts }), 'application/gpx+xml'));
  btn('CSV (Excel)', '', () => download(`${safeName(t.name)}.csv`, '\ufeff' + A.toCSV(pts, sp, th), 'text/csv;charset=utf-8'));
  if (mine) {
    btn('Partager', '', () => shareItem({ tripId: t.id }));
    btn('Supprimer', 'danger', () => deleteTrip(t));
  }

  // partages en cours
  const sh = state.shares.filter((s) => s.trip_id === t.id && s.owner_id === state.user.id);
  const box = $('#d-shares');
  box.innerHTML = sh.length ? 'Partagée avec : ' : '';
  sh.forEach((s) => {
    const span = document.createElement('span');
    span.innerHTML = `${escapeHtml(s.shared_with_email)} <a href="#" title="Retirer le partage">✕</a> &nbsp; `;
    span.querySelector('a').addEventListener('click', async (e) => {
      e.preventDefault();
      const { error } = await sb.from('shares').delete().eq('id', s.id);
      if (error) return toast('Erreur : ' + error.message);
      await loadAll();
      renderTrip(false);
    });
    box.appendChild(span);
  });

  drawChart(pts, sp, th);
}

// ------------------------------------------------------------------ graphique de vitesse
function drawChart(pts, sp, th) {
  const el = $('#chart');
  el.innerHTML = '';
  if (pts.length < 2) return;
  const W = el.clientWidth || 800;
  const H = el.clientHeight || 130;
  const padL = 34, padB = 18, padT = 6;
  const t0 = pts[0].ts, t1 = pts[pts.length - 1].ts;
  const vmax = Math.max(th.pecheMax + 2, ...sp.filter((v) => v != null)) * 1.05;
  const x = (ts) => padL + ((ts - t0) / (t1 - t0 || 1)) * (W - padL - 4);
  const y = (v) => padT + (1 - v / vmax) * (H - padT - padB);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const add = (tag, attrs) => {
    const n = document.createElementNS(ns, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    svg.appendChild(n);
    return n;
  };
  // axes et seuils
  for (let v = 0; v <= vmax; v += vmax > 20 ? 5 : 2) {
    add('line', { x1: padL, x2: W, y1: y(v), y2: y(v), stroke: '#E3E8ED' });
    add('text', { x: padL - 6, y: y(v) + 4, 'text-anchor': 'end', 'font-size': 10, fill: '#5B6B7A' }).textContent = v;
  }
  for (const [v, c] of [[th.arretMax, A.MODE_COLOR.ARRET], [th.pecheMax, A.MODE_COLOR.PECHE]]) {
    add('line', { x1: padL, x2: W, y1: y(v), y2: y(v), stroke: c, 'stroke-dasharray': '4 4' });
  }
  const hours = Math.max(1, Math.round((t1 - t0) / 3600000 / 6));
  const firstHour = Math.ceil(t0 / 3600000) * 3600000;
  for (let ts = firstHour; ts <= t1; ts += hours * 3600000) {
    add('text', { x: x(ts), y: H - 4, 'text-anchor': 'middle', 'font-size': 10, fill: '#5B6B7A' }).textContent = A.formatTime(ts);
  }
  add('text', { x: 4, y: 12, 'font-size': 10, fill: '#5B6B7A' }).textContent = 'nd';
  // courbe colorée par mode
  for (let i = 1; i < pts.length; i++) {
    if (sp[i] == null || sp[i - 1] == null) continue;
    add('line', {
      x1: x(pts[i - 1].ts), y1: y(sp[i - 1]), x2: x(pts[i].ts), y2: y(sp[i]),
      stroke: A.MODE_COLOR[A.modeFor((sp[i] + sp[i - 1]) / 2, th)], 'stroke-width': 2,
    });
  }
  const cursor = add('line', { y1: padT, y2: H - padB, stroke: '#13202B', 'stroke-width': 1, visibility: 'hidden' });
  el.appendChild(svg);
  const tip = document.createElement('div');
  tip.className = 'tip hidden';
  el.appendChild(tip);

  svg.addEventListener('mousemove', (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const ts = t0 + ((px - padL) / (W - padL - 4)) * (t1 - t0);
    let i = pts.findIndex((p) => p.ts >= ts);
    if (i < 0) i = pts.length - 1;
    const p = pts[i];
    cursor.setAttribute('x1', x(p.ts));
    cursor.setAttribute('x2', x(p.ts));
    cursor.setAttribute('visibility', 'visible');
    tip.textContent = `${A.formatTime(p.ts)} · ${sp[i] == null ? '?' : sp[i].toFixed(1).replace('.', ',')} nd · ${A.MODE_LABEL[A.modeFor(sp[i], th)]}`;
    tip.style.left = Math.min(r.width - 170, Math.max(0, e.clientX - r.left + 8)) + 'px';
    show(tip);
    if (!hoverMarker) hoverMarker = L.circleMarker([p.lat, p.lon], { radius: 7, color: '#13202B', weight: 2, fillColor: '#fff', fillOpacity: 1 }).addTo(map);
    else hoverMarker.setLatLng([p.lat, p.lon]);
  });
  svg.addEventListener('mouseleave', () => {
    cursor.setAttribute('visibility', 'hidden');
    show(tip, false);
    if (hoverMarker) { map.removeLayer(hoverMarker); hoverMarker = null; }
  });
}
window.addEventListener('resize', () => state.selected && drawChart(state.points, state.speeds, state.thresholds));

// ------------------------------------------------------------------ partage et suppression
async function shareItem({ tripId = null, waypointId = null }) {
  const email = prompt('E-mail du compte avec qui partager :');
  if (!email) return;
  const { error } = await sb.rpc('share_item', { p_email: email.trim(), p_trip_id: tripId, p_waypoint_id: waypointId });
  if (error) return toast('Erreur : ' + error.message);
  toast('Partagé avec ' + email.trim());
  await loadAll();
  if (state.selected) renderTrip(false);
}

async function deleteTrip(t) {
  if (!confirm(`Supprimer « ${t.name} » en ligne ?\n(La copie sur le téléphone n’est pas effacée.)`)) return;
  const { error } = await sb.from('trips').delete().eq('id', t.id);
  if (error) return toast('Erreur : ' + error.message);
  state.selected = null;
  state.points = [];
  trackLayer.clearLayers();
  show($('#details'), false);
  await loadAll();
}

// ------------------------------------------------------------------ points (waypoints)
function renderWaypoints() {
  wpLayer.clearLayers();
  const ul = $('#wp-list');
  ul.innerHTML = '';
  if (!state.waypoints.length) ul.innerHTML = '<li class="muted" style="cursor:default">Aucun point.</li>';
  for (const w of state.waypoints) {
    const mine = w.user_id === state.user.id;
    const owner = mine ? '' : state.shares.find((s) => s.waypoint_id === w.id)?.owner_email ?? state.emails[w.user_id] ?? '?';
    L.circleMarker([w.lat, w.lon], { radius: 7, color: '#13202B', weight: 2, fillColor: mine ? '#FFD400' : '#B04CE0', fillOpacity: 1 })
      .bindTooltip(escapeHtml(w.name), { permanent: true, direction: 'right', offset: [8, 0], className: 'wp-label' })
      .bindPopup(`<b>${escapeHtml(w.name)}</b><br>${A.formatLatLon(w.lat, w.lon)}${w.note ? '<br>' + escapeHtml(w.note) : ''}`)
      .addTo(wpLayer);

    const li = document.createElement('li');
    li.innerHTML = `<div class="t-name">${escapeHtml(w.name)}${mine ? '' : `<span class="tag">de ${escapeHtml(owner)}</span>`}</div>
      <div class="t-sub">${A.formatLatLon(w.lat, w.lon)}</div>
      ${w.note ? `<div class="t-sub">${escapeHtml(w.note)}</div>` : ''}`;
    li.addEventListener('click', () => map.setView([w.lat, w.lon], 15));
    if (mine) {
      const actions = document.createElement('div');
      actions.className = 'wp-actions';
      const b1 = document.createElement('button');
      b1.className = 'btn small';
      b1.textContent = 'Partager';
      b1.addEventListener('click', (e) => { e.stopPropagation(); shareItem({ waypointId: w.id }); });
      const b2 = document.createElement('button');
      b2.className = 'btn small danger';
      b2.textContent = 'Supprimer';
      b2.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm(`Supprimer le point « ${w.name} » en ligne ?`)) return;
        const { error } = await sb.from('waypoints').delete().eq('id', w.id);
        if (error) return toast('Erreur : ' + error.message);
        await loadAll();
      });
      actions.append(b1, b2);
      li.appendChild(actions);
    }
    ul.appendChild(li);
  }
}

$('#export-wps').addEventListener('click', () => {
  const mine = state.waypoints.filter((w) => w.user_id === state.user.id);
  download('Mes_points.gpx', A.toGPX({ name: 'Mes points', waypoints: mine }), 'application/gpx+xml');
});

// première session déjà ouverte ?
sb.auth.getSession().then(({ data }) => {
  if (!data.session) show($('#login'));
});
