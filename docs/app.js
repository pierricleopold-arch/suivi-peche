import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import * as A from './analyse.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const $ = (s) => document.querySelector(s);
const show = (el, on = true) => el.classList.toggle('hidden', !on);
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = (v) => v.toFixed(1).replace('.', ',');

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
  admin: false,
  trips: [],
  waypoints: [],
  photos: [], // { id, trip_id, path }
  species: [],
  members: new Map(), // id -> { pseudo, phone, email }
  selected: null,
  points: [],
  speeds: [],
  thresholds: loadThresholds(),
};

function loadThresholds() {
  try {
    const t = JSON.parse(localStorage.getItem('seuils_v2') || 'null');
    if (t && t.arretMax >= 0 && t.pecheMax > 0) return t;
  } catch { /* stockage indisponible */ }
  return { arretMax: 0.5, pecheMax: 8 };
}
function saveThresholds() {
  try { localStorage.setItem('seuils_v2', JSON.stringify(state.thresholds)); } catch { /* pas grave */ }
}

const pseudoOf = (userId) => {
  const m = state.members.get(userId);
  return m?.pseudo || m?.email || m?.phone || 'membre';
};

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
  // (setTimeout : ne pas appeler Supabase directement dans ce rappel, cela peut le bloquer)
  if (state.user && state.user.id !== was) setTimeout(enterApp, 0);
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
const map = L.map('map', { zoomControl: true, preferCanvas: true }).setView([48.35, -4.55], 9);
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
const dotLayer = L.layerGroup().addTo(map);
const wpLayer = L.layerGroup().addTo(map);
L.control.layers(bases, { 'Balisage (OpenSeaMap)': seamarks, 'Points GPS de la trace': dotLayer, 'Points (waypoints)': wpLayer }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
let hoverMarker = null;

function pointPopup(i) {
  const p = state.points[i];
  const s = state.speeds[i];
  const mode = A.MODE_LABEL[A.modeFor(s, state.thresholds)];
  const d = new Date(p.ts).toLocaleTimeString('fr-FR');
  return `<b>${d}</b> — ${s == null ? '?' : f1(s)} nd<br>${mode}<br><small>${A.formatLatLon(p.lat, p.lon)}</small>`;
}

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

// ------------------------------------------------------------------ onglets et filtres
document.querySelectorAll('.tab').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
    for (const t of ['trips', 'points', 'members', 'species']) show($(`#${t}-panel`), b.dataset.tab === t);
  }),
);
for (const id of ['#search', '#f-member', '#f-from', '#f-to', '#f-species']) {
  $(id).addEventListener('input', () => { renderTripList(); renderWaypoints(); });
}
$('#f-reset').addEventListener('click', () => {
  for (const id of ['#search', '#f-member', '#f-from', '#f-to', '#f-species']) $(id).value = '';
  renderTripList();
  renderWaypoints();
});

// ------------------------------------------------------------------ données
async function enterApp() {
  show($('#login'), false);
  show($('#app'));
  setTimeout(() => map.invalidateSize(), 50);
  const { data: isAdmin } = await sb.rpc('is_admin');
  state.admin = isAdmin === true;
  document.querySelectorAll('.admin-only').forEach((el) => show(el, state.admin));
  $('#user-email').textContent = (state.admin ? '👑 ' : '') + state.user.email;
  if (!state.admin) toast('Ce compte n’est pas administrateur : seules ses sorties et celles qu’on lui a partagées sont visibles.');
  await loadAll();
}

async function loadAll() {
  const [trips, wps, photos, species] = await Promise.all([
    sb.from('trips').select('id, name, started_at, ended_at, user_id, catches').order('started_at', { ascending: false }),
    sb.from('waypoints').select('id, name, note, lat, lon, created_at, user_id').order('created_at', { ascending: false }),
    sb.from('photos').select('id, trip_id, path'),
    sb.from('species').select('id, name, position, active').order('position').order('name'),
  ]);
  for (const r of [trips, wps]) if (r.error) toast('Erreur : ' + r.error.message);

  // pseudos (et numéros pour l'administrateur)
  state.members = new Map();
  if (state.admin) {
    const { data } = await sb.rpc('admin_users');
    for (const u of data || []) state.members.set(u.id, { pseudo: u.pseudo, phone: u.phone, email: u.email });
  } else {
    const { data } = await sb.from('profiles').select('id, pseudo');
    for (const u of data || []) state.members.set(u.id, { pseudo: u.pseudo });
  }

  state.trips = (trips.data || []).map((t) => ({
    ...t,
    started_ms: Date.parse(t.started_at),
    ended_ms: t.ended_at ? Date.parse(t.ended_at) : null,
    catches: Array.isArray(t.catches) ? t.catches : [],
  }));
  state.waypoints = (wps.data || []).map((w) => ({ ...w, created_at: Date.parse(w.created_at) }));
  state.photos = photos.data || [];
  state.species = species.data || [];

  fillFilters();
  renderTripList();
  renderWaypoints();
  renderMembers();
  renderSpecies();
}

function fillFilters() {
  const counts = new Map();
  for (const t of state.trips) counts.set(t.user_id, (counts.get(t.user_id) || 0) + 1);
  const sel = $('#f-member');
  const cur = sel.value;
  sel.innerHTML = '<option value="">Tous les membres</option>' +
    [...counts.keys()]
      .sort((a, b) => pseudoOf(a).localeCompare(pseudoOf(b), 'fr'))
      .map((id) => `<option value="${id}">${escapeHtml(pseudoOf(id))} (${counts.get(id)})</option>`)
      .join('');
  sel.value = cur;

  const names = new Set(state.species.map((s) => s.name));
  for (const t of state.trips) for (const c of A.cleanCatches(t.catches)) names.add(c.name);
  const sp = $('#f-species');
  const curS = sp.value;
  sp.innerHTML = '<option value="">Toutes les prises</option><option value="*">Avec au moins une prise</option>' +
    [...names].sort((a, b) => a.localeCompare(b, 'fr')).map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
  sp.value = curS;
}

function tripMatches(t) {
  const q = $('#search').value.trim().toLowerCase();
  const member = $('#f-member').value;
  const from = $('#f-from').value ? Date.parse($('#f-from').value + 'T00:00:00') : null;
  const to = $('#f-to').value ? Date.parse($('#f-to').value + 'T23:59:59') : null;
  const sp = $('#f-species').value;
  if (q && !(t.name || '').toLowerCase().includes(q)) return false;
  if (member && t.user_id !== member) return false;
  if (from && t.started_ms < from) return false;
  if (to && t.started_ms > to) return false;
  const caught = A.cleanCatches(t.catches);
  if (sp === '*' && caught.length === 0) return false;
  if (sp && sp !== '*' && !caught.some((c) => c.name === sp)) return false;
  return true;
}

function renderTripList() {
  const ul = $('#trip-list');
  ul.innerHTML = '';
  const list = state.trips.filter(tripMatches);
  $('#trip-count').textContent = `${list.length} sortie(s) sur ${state.trips.length}`;
  if (!list.length) {
    ul.innerHTML = '<li class="muted" style="cursor:default">Aucune sortie pour ces filtres. Les sorties arrivent ici après la synchronisation des téléphones.</li>';
    return;
  }
  for (const t of list) {
    const li = document.createElement('li');
    if (state.selected?.id === t.id) li.classList.add('active');
    const dur = t.ended_ms ? A.formatDuration(t.ended_ms - t.started_ms) : 'en cours / non terminée';
    const prises = A.catchesSummary(t.catches);
    const nPh = state.photos.filter((p) => p.trip_id === t.id).length;
    li.innerHTML = `<div class="t-name">${escapeHtml(t.name || 'Sortie')}<span class="tag member">@${escapeHtml(pseudoOf(t.user_id))}</span></div>
      <div class="t-sub">${A.formatDateTime(t.started_ms)} · ${dur}${nPh ? ` · 📷 ${nPh}` : ''}</div>
      ${prises ? `<div class="t-catch">🐟 ${escapeHtml(prises)}</div>` : ''}`;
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
  $('#d-photos').innerHTML = '';
  try {
    state.points = await fetchAllPoints(id);
  } catch (e) {
    toast('Erreur : ' + e.message);
    state.points = [];
  }
  renderTrip(true);
  renderPhotos(t);
  setTimeout(() => map.invalidateSize(), 50);
}

function closeTrip() {
  state.selected = null;
  state.points = [];
  state.speeds = [];
  trackLayer.clearLayers();
  dotLayer.clearLayers();
  if (hoverMarker) { map.removeLayer(hoverMarker); hoverMarker = null; }
  map.closePopup();
  show($('#details'), false);
  renderTripList();
  setTimeout(() => map.invalidateSize(), 50);
}
$('#d-close').addEventListener('click', closeTrip);

function renderTrip(fit) {
  const t = state.selected;
  const pts = state.points;
  const th = state.thresholds;
  state.speeds = A.smoothedSpeeds(pts);
  const sp = state.speeds;

  // carte : trace colorée + chaque point GPS cliquable
  trackLayer.clearLayers();
  dotLayer.clearLayers();
  for (const seg of A.segmentsByMode(pts, sp, th)) {
    L.polyline(seg.latlngs, { color: A.MODE_COLOR[seg.mode], weight: 4, opacity: 0.85, interactive: false }).addTo(trackLayer);
  }
  pts.forEach((p, i) => {
    L.circleMarker([p.lat, p.lon], { radius: 4, color: '#fff', weight: 1.5, fillColor: A.MODE_COLOR[A.modeFor(sp[i], th)], fillOpacity: 1 })
      .on('click', (e) => L.popup().setLatLng(e.latlng).setContent(pointPopup(i)).openOn(map))
      .addTo(dotLayer);
  });
  const far = A.farthestFromStart(pts);
  if (pts.length) {
    L.circleMarker([pts[0].lat, pts[0].lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#1E8E3E', fillOpacity: 1 }).bindTooltip('Départ ' + A.formatTime(pts[0].ts)).addTo(trackLayer);
    const last = pts[pts.length - 1];
    L.circleMarker([last.lat, last.lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#D93025', fillOpacity: 1 }).bindTooltip('Arrivée ' + A.formatTime(last.ts)).addTo(trackLayer);
    if (far) {
      L.marker([far.point.lat, far.point.lon], { icon: L.divIcon({ className: 'far-icon', html: '★', iconSize: [26, 26], iconAnchor: [13, 13] }), zIndexOffset: 1000, interactive: false })
        .bindTooltip(`Le plus loin : ${f1(far.distanceNm)} NM à ${A.formatTime(far.point.ts)}`, { permanent: true, direction: 'right', offset: [12, 0], className: 'far-label' })
        .addTo(trackLayer);
    }
    if (fit) map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lon])), { padding: [30, 30] });
  }

  // en-tête et stats
  const st = A.computeStats(pts, sp, th);
  $('#d-sub').textContent = `@${pseudoOf(t.user_id)} · ${A.formatDateTime(t.started_ms)} · ${st.points} points GPS`;
  $('#d-stats').innerHTML = [
    ['Durée', A.formatDuration(st.durationMs), ''],
    ['Distance', `${f1(st.distanceNm)} NM`, ''],
    ['Le plus loin', far ? `${f1(far.distanceNm)} NM (${A.formatTime(far.point.ts)})` : '—', 'far'],
    ['Vitesse moy.', `${f1(st.avgSpeedKn)} nd`, ''],
    ['Vitesse max', `${f1(st.maxSpeedKn)} nd`, ''],
    ['En pêche', `${A.formatDuration(st.timeByMode.PECHE)} · ${f1(st.distNmByMode.PECHE)} NM`, 'peche'],
    ['En route', `${A.formatDuration(st.timeByMode.ROUTE)} · ${f1(st.distNmByMode.ROUTE)} NM`, 'route'],
    ['À l’arrêt', A.formatDuration(st.timeByMode.ARRET), 'arret'],
  ].map(([l, v, c]) => `<div class="stat ${c}"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');

  // prises
  const caught = A.cleanCatches(t.catches);
  $('#d-catches').innerHTML = caught.length
    ? `<table class="catch-table"><tr><th>Espèce</th><th>Nombre</th><th>Poids</th></tr>${caught
        .map((c) => `<tr><td>${escapeHtml(c.name)}</td><td class="num">${c.n ?? '—'}</td><td class="num">${c.kg != null ? String(c.kg).replace('.', ',') + ' kg' : '—'}</td></tr>`)
        .join('')}</table>`
    : '<p class="muted small-text">Aucune prise renseignée.</p>';

  // exports
  const act = $('#d-actions');
  act.innerHTML = '';
  const btn = (label, fn) => {
    const b = document.createElement('button');
    b.className = 'btn small';
    b.textContent = label;
    b.addEventListener('click', fn);
    act.appendChild(b);
  };
  btn('GPX', () => download(`${safeName(t.name)}.gpx`, A.toGPX({ name: t.name || 'Sortie', points: pts }), 'application/gpx+xml'));
  btn('CSV (Excel)', () => download(`${safeName(t.name)}.csv`, '\ufeff' + A.toCSV(pts, sp, th), 'text/csv;charset=utf-8'));

  drawChart(pts, sp, th);
}

async function renderPhotos(t) {
  const box = $('#d-photos');
  const list = state.photos.filter((p) => p.trip_id === t.id);
  box.innerHTML = list.length ? '<span class="muted small-text">Chargement des photos…</span>' : '';
  if (!list.length) return;
  const { data, error } = await sb.storage.from('photos').createSignedUrls(list.map((p) => p.path), 3600);
  if (state.selected?.id !== t.id) return;
  box.innerHTML = '';
  if (error) {
    box.innerHTML = `<span class="muted small-text">Photos indisponibles : ${escapeHtml(error.message)}</span>`;
    return;
  }
  for (const d of data || []) {
    if (!d.signedUrl) continue;
    const img = document.createElement('img');
    img.src = d.signedUrl;
    img.loading = 'lazy';
    img.addEventListener('click', () => {
      $('#lightbox-img').src = d.signedUrl;
      show($('#lightbox'));
    });
    box.appendChild(img);
  }
}
const closeLightbox = () => { show($('#lightbox'), false); $('#lightbox-img').src = ''; };
$('#lightbox-close').addEventListener('click', closeLightbox);
$('#lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') closeLightbox(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('#lightbox').classList.contains('hidden')) closeLightbox();
  else if (state.selected) closeTrip();
});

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
  for (let i = 1; i < pts.length; i++) {
    if (sp[i] == null || sp[i - 1] == null) continue;
    add('line', {
      x1: x(pts[i - 1].ts), y1: y(sp[i - 1]), x2: x(pts[i].ts), y2: y(sp[i]),
      stroke: A.MODE_COLOR[A.modeFor((sp[i] + sp[i - 1]) / 2, th)], 'stroke-width': 2,
    });
  }
  for (let i = 0; i < pts.length; i++) if (sp[i] != null) add('circle', { cx: x(pts[i].ts), cy: y(sp[i]), r: 2, fill: '#13202B', opacity: 0.5 });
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
    tip.textContent = `${new Date(p.ts).toLocaleTimeString('fr-FR')} · ${sp[i] == null ? '?' : f1(sp[i])} nd · ${A.MODE_LABEL[A.modeFor(sp[i], th)]}`;
    tip.style.left = Math.min(r.width - 190, Math.max(0, e.clientX - r.left + 8)) + 'px';
    show(tip);
    if (!hoverMarker) hoverMarker = L.circleMarker([p.lat, p.lon], { radius: 8, color: '#13202B', weight: 2, fillColor: '#fff', fillOpacity: 1 }).addTo(map);
    else hoverMarker.setLatLng([p.lat, p.lon]);
  });
  svg.addEventListener('mouseleave', () => {
    cursor.setAttribute('visibility', 'hidden');
    show(tip, false);
    if (hoverMarker) { map.removeLayer(hoverMarker); hoverMarker = null; }
  });
}
window.addEventListener('resize', () => state.selected && drawChart(state.points, state.speeds, state.thresholds));

// ------------------------------------------------------------------ points (waypoints)
function visibleWaypoints() {
  const member = $('#f-member').value;
  return state.waypoints.filter((w) => !member || w.user_id === member);
}

function renderWaypoints() {
  wpLayer.clearLayers();
  const ul = $('#wp-list');
  ul.innerHTML = '';
  const list = visibleWaypoints();
  if (!list.length) ul.innerHTML = '<li class="muted" style="cursor:default">Aucun point.</li>';
  for (const w of list) {
    const who = pseudoOf(w.user_id);
    L.circleMarker([w.lat, w.lon], { radius: 7, color: '#13202B', weight: 2, fillColor: '#FFD400', fillOpacity: 1 })
      .bindTooltip(escapeHtml(w.name), { permanent: true, direction: 'right', offset: [8, 0], className: 'wp-label' })
      .bindPopup(`<b>${escapeHtml(w.name)}</b> — @${escapeHtml(who)}<br>${A.formatLatLon(w.lat, w.lon)}${w.note ? '<br>' + escapeHtml(w.note) : ''}`)
      .addTo(wpLayer);
    const li = document.createElement('li');
    li.innerHTML = `<div class="t-name">${escapeHtml(w.name)}<span class="tag member">@${escapeHtml(who)}</span></div>
      <div class="t-sub">${A.formatLatLon(w.lat, w.lon)} · ${A.formatDateTime(w.created_at)}</div>
      ${w.note ? `<div class="t-sub">${escapeHtml(w.note)}</div>` : ''}`;
    li.addEventListener('click', () => map.setView([w.lat, w.lon], 15));
    ul.appendChild(li);
  }
}

$('#export-wps').addEventListener('click', () => {
  download('Points.gpx', A.toGPX({ name: 'Points', waypoints: visibleWaypoints() }), 'application/gpx+xml');
});

// ------------------------------------------------------------------ membres (administrateur)
function renderMembers() {
  const ul = $('#member-list');
  ul.innerHTML = '';
  const counts = new Map();
  for (const t of state.trips) counts.set(t.user_id, (counts.get(t.user_id) || 0) + 1);
  const ids = [...state.members.keys()].filter((id) => id !== state.user.id);
  ids.sort((a, b) => pseudoOf(a).localeCompare(pseudoOf(b), 'fr'));
  if (!ids.length) ul.innerHTML = '<li class="muted" style="cursor:default">Aucun membre pour l’instant.</li>';
  for (const id of ids) {
    const m = state.members.get(id);
    const li = document.createElement('li');
    li.innerHTML = `<div class="t-name">@${escapeHtml(m.pseudo || '(sans pseudo)')}</div>
      <div class="t-sub">${m.phone ? '📞 ' + escapeHtml(m.phone) + ' · ' : ''}${counts.get(id) || 0} sortie(s)</div>`;
    li.title = 'Voir ses sorties';
    li.addEventListener('click', () => {
      $('#f-member').value = id;
      document.querySelector('.tab[data-tab=trips]').click();
      renderTripList();
      renderWaypoints();
    });
    ul.appendChild(li);
  }
}

// ------------------------------------------------------------------ espèces (administrateur)
function renderSpecies() {
  const ul = $('#species-list');
  ul.innerHTML = '';
  state.species.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = 'species-item' + (s.active ? '' : ' off');
    li.innerHTML = `<button class="icon-btn" data-a="up" title="Monter" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button class="icon-btn" data-a="down" title="Descendre" ${i === state.species.length - 1 ? 'disabled' : ''}>↓</button>
      <input type="text" value="${escapeHtml(s.name)}" maxlength="40" />
      <button class="icon-btn" data-a="toggle">${s.active ? 'Masquer' : 'Afficher'}</button>`;
    li.querySelector('input').addEventListener('change', async (e) => {
      const name = e.target.value.trim();
      if (!name) return renderSpecies();
      await speciesUpdate(s.id, { name });
    });
    li.querySelector('[data-a=toggle]').addEventListener('click', () => speciesUpdate(s.id, { active: !s.active }));
    li.querySelector('[data-a=up]').addEventListener('click', () => speciesMove(i, -1));
    li.querySelector('[data-a=down]').addEventListener('click', () => speciesMove(i, 1));
    ul.appendChild(li);
  });
}

async function speciesUpdate(id, patch) {
  const { error } = await sb.from('species').update(patch).eq('id', id);
  if (error) return toast('Erreur : ' + error.message);
  await reloadSpecies();
}

async function speciesMove(i, dir) {
  const list = [...state.species];
  const j = i + dir;
  [list[i], list[j]] = [list[j], list[i]];
  for (let k = 0; k < list.length; k++) {
    if (list[k].position !== k + 1) {
      const { error } = await sb.from('species').update({ position: k + 1 }).eq('id', list[k].id);
      if (error) return toast('Erreur : ' + error.message);
    }
  }
  await reloadSpecies();
}

async function reloadSpecies() {
  const { data } = await sb.from('species').select('id, name, position, active').order('position').order('name');
  state.species = data || [];
  renderSpecies();
  fillFilters();
}

$('#species-add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#species-name').value.trim();
  if (!name) return;
  const pos = Math.max(0, ...state.species.map((s) => s.position)) + 1;
  const { error } = await sb.from('species').insert({ name, position: pos });
  if (error) return toast(error.message.includes('duplicate') ? 'Cette espèce existe déjà.' : 'Erreur : ' + error.message);
  $('#species-name').value = '';
  toast(`${name} ajoutée pour tout le monde`);
  await reloadSpecies();
});

// première session déjà ouverte ?
sb.auth.getSession().then(({ data }) => {
  if (!data.session) show($('#login'));
});
