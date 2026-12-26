import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import * as A from './analyse.js?v=0.3';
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
// « ✓ Enregistré » affiché quelques secondes à côté d'un bouton Valider
function flash(sel) {
  const el = $(sel);
  show(el);
  clearTimeout(el._timer);
  el._timer = setTimeout(() => show(el, false), 2500);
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
  selectedSig: '',
  points: [],
  speeds: [],
  // seuils communs à toutes les applis (table app_config, réglés ici par l'admin)
  thresholds: { arretMax: 0.5, pecheMax: 8 },
  config: null, // ligne app_config (seuils + version de l'appli)
  counts: new Map(), // trip_id -> { points, photos } déjà arrivés sur le serveur
  centers: null, // trip_id -> centre des zones pêchées (carte des prises), chargé à la demande
  catchesOn: false,
  editing: false,
};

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

// ------------------------------------------------------------------ seuils (communs à tout le monde)
const thInputs = () => [parseFloat($('#t-arret').value), parseFloat($('#t-peche').value)];
function showThresholds() {
  $('#t-arret').value = state.thresholds.arretMax;
  $('#t-peche').value = state.thresholds.pecheMax;
  thresholdsDirty();
}
function thresholdsDirty() {
  const [a, p] = thInputs();
  const dirty = a !== state.thresholds.arretMax || p !== state.thresholds.pecheMax;
  show($('#t-save'), dirty && state.admin);
  return dirty;
}
async function saveThresholds() {
  if (!state.admin || !thresholdsDirty()) return;
  const [a, p] = thInputs();
  if (!(a >= 0) || !(p > a) || p > 60) {
    toast('Seuils invalides : il faut 0 ≤ arrêt < pêche (en nœuds)');
    return;
  }
  const { data, error } = await sb.from('app_config')
    .update({ arret_max_kn: a, peche_max_kn: p, updated_at: new Date().toISOString() })
    .eq('id', 1).select();
  if (error) return toast('Erreur : ' + error.message);
  if (!data?.length) return toast('Non enregistré : as-tu lancé supabase/v03.sql ? (ou ce compte n’est pas administrateur)');
  state.config = data[0];
  state.thresholds = { arretMax: a, pecheMax: p };
  showThresholds();
  flash('#t-ok');
  toast('✓ Seuils enregistrés pour tout le monde : les applis les reçoivent à leur prochaine synchronisation');
  if (state.selected) renderTrip(false);
  if (state.catchesOn) { state.centers = null; renderCatchMap(false); } // centres recalculés avec le nouveau seuil
}
for (const id of ['#t-arret', '#t-peche']) {
  $(id).addEventListener('input', thresholdsDirty);
  $(id).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveThresholds();
    if (e.key === 'Escape') showThresholds();
  });
}
$('#t-save').addEventListener('click', saveThresholds);
showThresholds(); // valeurs par défaut en attendant celles du serveur

// ------------------------------------------------------------------ onglets et filtres
document.querySelectorAll('.tab').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
    for (const t of ['trips', 'points', 'members', 'species', 'app']) show($(`#${t}-panel`), b.dataset.tab === t);
  }),
);
const onFilters = () => { renderTripList(); renderWaypoints(); if (state.catchesOn) renderCatchMap(false); };
for (const id of ['#search', '#f-member', '#f-from', '#f-to', '#f-species']) $(id).addEventListener('input', onFilters);
$('#f-reset').addEventListener('click', () => {
  for (const id of ['#search', '#f-member', '#f-from', '#f-to', '#f-species']) $(id).value = '';
  onFilters();
});

// ------------------------------------------------------------------ données
async function enterApp() {
  show($('#login'), false);
  show($('#app'));
  setTimeout(() => map.invalidateSize(), 50);
  const { data: isAdmin } = await sb.rpc('is_admin');
  state.admin = isAdmin === true;
  document.querySelectorAll('.admin-only').forEach((el) => show(el, state.admin));
  for (const id of ['#t-arret', '#t-peche']) $(id).disabled = !state.admin;
  $('#user-email').textContent = (state.admin ? '👑 ' : '') + state.user.email;
  if (!state.admin) toast('Ce compte n’est pas administrateur : seules ses sorties et celles qu’on lui a partagées sont visibles.');
  await loadAll();
}

const TRIP_COLS = 'id, name, description, started_at, ended_at, user_id, catches, expected_points, expected_photos';
const TRIP_COLS_V02 = 'id, name, started_at, ended_at, user_id, catches';

async function loadAll() {
  let [trips, wps, photos, species, cfg, counts] = await Promise.all([
    sb.from('trips').select(TRIP_COLS).order('started_at', { ascending: false }),
    sb.from('waypoints').select('id, name, note, lat, lon, created_at, user_id').order('created_at', { ascending: false }),
    sb.from('photos').select('id, trip_id, path'),
    sb.from('species').select('id, name, position, active').order('position').order('name'),
    sb.from('app_config').select('*').eq('id', 1).maybeSingle(),
    sb.rpc('trip_counts'),
  ]);
  if (trips.error && /description|expected_/.test(trips.error.message)) {
    // base pas encore mise à jour : on affiche quand même les sorties
    trips = await sb.from('trips').select(TRIP_COLS_V02).order('started_at', { ascending: false });
    toast('La base n’est pas à jour : lance supabase/v03.sql dans Supabase.');
  }
  for (const r of [trips, wps]) if (r.error) toast('Erreur : ' + r.error.message);

  // réglages communs (sans écraser une saisie en cours)
  if (cfg.data) {
    const thDirty = thresholdsDirty();
    const appDirty = appFormDirty();
    state.config = cfg.data;
    state.thresholds = { arretMax: Number(cfg.data.arret_max_kn), pecheMax: Number(cfg.data.peche_max_kn) };
    if (!thDirty) showThresholds();
    if (!appDirty) fillAppForm();
  }
  state.counts = new Map((counts.data || []).map((c) => [c.trip_id, { points: Number(c.n_points), photos: Number(c.n_photos) }]));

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
  if (q && !`${t.name || ''} ${t.description || ''}`.toLowerCase().includes(q)) return false;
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
    const up = uploadState(t);
    li.innerHTML = `<div class="t-name">${escapeHtml(t.name || 'Sortie')}<span class="tag member">@${escapeHtml(pseudoOf(t.user_id))}</span></div>
      <div class="t-sub">${A.formatDateTime(t.started_ms)} · ${dur}${nPh ? ` · 📷 ${nPh}` : ''}</div>
      ${prises ? `<div class="t-catch">🐟 ${escapeHtml(prises)}</div>` : ''}
      ${t.description ? `<div class="t-desc">${escapeHtml(t.description)}</div>` : ''}
      ${up ? `<div class="t-upload" title="Le téléphone n’a pas encore tout envoyé ; ça se complète à sa prochaine synchronisation">${escapeHtml(up)}</div>` : ''}`;
    li.addEventListener('click', () => selectTrip(t.id));
    ul.appendChild(li);
  }
}

// Photos ou points annoncés par le téléphone mais pas encore arrivés
function uploadState(t) {
  const c = state.counts.get(t.id) || { points: 0, photos: 0 };
  const parts = [];
  if (t.expected_photos != null && c.photos < t.expected_photos) parts.push(`${c.photos}/${t.expected_photos} photo${t.expected_photos > 1 ? 's' : ''}`);
  if (t.expected_points != null && c.points < t.expected_points) parts.push(`${c.points}/${t.expected_points} points`);
  return parts.length ? `⏳ envoi incomplet (${parts.join(', ')})` : null;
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
  if (state.selected?.id !== id && !(await confirmLeaveEdit())) return;
  state.selected = t;
  state.selectedSig = tripSig(t);
  renderTripList();
  show($('#details'));
  renderHead();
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

async function closeTrip() {
  if (!(await confirmLeaveEdit())) return;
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
  $('#d-sub').textContent = `@${pseudoOf(t.user_id)} · ${A.formatDateTime(t.started_ms)}${t.ended_ms ? '' : ' · en cours / non terminée'} · ${st.points} points GPS`;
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
  btn('GPX', () => download(`${safeName(t.name)}.gpx`, A.toGPX({ name: t.name || 'Sortie', desc: gpxDesc(t), points: pts }), 'application/gpx+xml'));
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
  if (e.key !== 'Escape' || !$('#ask').classList.contains('hidden')) return;
  if (!$('#lightbox').classList.contains('hidden')) closeLightbox();
  else if (e.target.closest?.('#d-form')) confirmLeaveEdit();
  else if (e.target.closest?.('input, textarea, select')) return; // Échap dans un autre champ : rien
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
      <button class="btn small valid hidden" data-a="save" title="Enregistrer le nouveau nom">✓ Valider</button>
      <button class="icon-btn" data-a="toggle">${s.active ? 'Masquer' : 'Afficher'}</button>`;
    const input = li.querySelector('input');
    const saveBtn = li.querySelector('[data-a=save]');
    const dirty = () => input.value.trim() !== s.name;
    input.addEventListener('input', () => {
      li.classList.toggle('dirty', dirty());
      show(saveBtn, dirty() && input.value.trim() !== '');
    });
    const save = async () => {
      const name = input.value.trim();
      if (!name || !dirty()) return;
      if (await speciesUpdate(s.id, { name })) toast(`✓ Enregistré : « ${name} »`);
    };
    saveBtn.addEventListener('click', save);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') save();
      if (e.key === 'Escape') {
        input.value = s.name;
        input.dispatchEvent(new Event('input'));
      }
    });
    li.querySelector('[data-a=toggle]').addEventListener('click', async () => {
      if (await speciesUpdate(s.id, { active: !s.active })) toast(`✓ Enregistré : ${s.name} ${s.active ? 'masquée' : 'affichée'}`);
    });
    li.querySelector('[data-a=up]').addEventListener('click', () => speciesMove(i, -1));
    li.querySelector('[data-a=down]').addEventListener('click', () => speciesMove(i, 1));
    ul.appendChild(li);
  });
}

async function speciesUpdate(id, patch) {
  const { error } = await sb.from('species').update(patch).eq('id', id);
  if (error) {
    toast(error.message.includes('duplicate') ? 'Cette espèce existe déjà.' : 'Erreur : ' + error.message);
    return false;
  }
  await reloadSpecies();
  return true;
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
  toast('✓ Ordre enregistré');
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

// ------------------------------------------------------------------ nom et description (v0.3)
const canEdit = (t) => state.admin || t.user_id === state.user?.id;
const gpxDesc = (t) => [t.description, A.catchesSummary(t.catches) && 'Prises : ' + A.catchesSummary(t.catches)].filter(Boolean).join('\n');
// ce qui, s'il change, mérite de redessiner la fiche ouverte
const tripSig = (t) => {
  const c = state.counts.get(t.id) || {};
  return JSON.stringify([t.name, t.description, t.catches, t.ended_at, t.expected_points, t.expected_photos, c.points, c.photos]);
};

function renderHead() {
  const t = state.selected;
  if (!t) return;
  $('#d-name').textContent = t.name || 'Sortie';
  $('#d-desc').textContent = t.description || '';
  show($('#d-desc'), !!t.description);
  show($('#d-edit'), canEdit(t));
  const up = uploadState(t);
  $('#d-upload').textContent = up ? `${up} — le téléphone n’a pas encore tout envoyé, ça se complète à sa prochaine synchronisation` : '';
  show($('#d-upload'), !!up);
}

function startEdit() {
  const t = state.selected;
  if (!t || !canEdit(t)) return;
  state.editing = true;
  $('#d-name-in').value = t.name || '';
  $('#d-desc-in').value = t.description || '';
  show($('#d-view'), false);
  show($('#d-form'));
  $('#d-name-in').focus();
}
function stopEdit() {
  state.editing = false;
  show($('#d-form'), false);
  show($('#d-view'));
}
const editDirty = () =>
  state.editing && !!state.selected &&
  ($('#d-name-in').value.trim() !== (state.selected.name || '') || $('#d-desc-in').value.trim() !== (state.selected.description || ''));

async function saveEdit() {
  const t = state.selected;
  if (!t) return false;
  const name = $('#d-name-in').value.trim();
  const description = $('#d-desc-in').value.trim();
  const { error } = await sb.rpc('update_trip_details', { p_trip: t.id, p_name: name, p_description: description });
  if (error) {
    toast('Erreur : ' + error.message + (error.message.includes('function') ? ' (as-tu lancé supabase/v03.sql ?)' : ''));
    return false;
  }
  if (name) t.name = name;
  t.description = description || null;
  state.selectedSig = tripSig(t);
  stopEdit();
  renderHead();
  renderTripList();
  if (state.catchesOn) renderCatchMap(false);
  toast('✓ Enregistré — visible dans les applis à leur prochaine synchronisation');
  return true;
}

// Fenêtre « Enregistrer les modifications ? » → 'save' | 'discard' | 'cancel'
function askSave() {
  return new Promise((resolve) => {
    const box = $('#ask');
    show(box);
    box.querySelector('[data-r=save]').focus();
    const done = (r) => {
      show(box, false);
      box.onclick = null;
      document.removeEventListener('keydown', onKey, true);
      resolve(r);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done('cancel');
      }
    };
    document.addEventListener('keydown', onKey, true);
    box.onclick = (e) => {
      const r = e.target.dataset?.r;
      if (r) done(r);
      else if (e.target === box) done('cancel');
    };
  });
}

/** Avant de quitter la fiche : true si on peut continuer. */
async function confirmLeaveEdit() {
  if (!state.editing) return true;
  if (!editDirty()) {
    stopEdit();
    return true;
  }
  const r = await askSave();
  if (r === 'save') return saveEdit();
  if (r === 'discard') {
    stopEdit();
    return true;
  }
  return false;
}

$('#d-edit').addEventListener('click', startEdit);
$('#d-cancel').addEventListener('click', () => confirmLeaveEdit());
$('#d-form').addEventListener('submit', (e) => {
  e.preventDefault();
  saveEdit();
});
$('#d-desc-in').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveEdit();
});
window.addEventListener('beforeunload', (e) => {
  const speciesDirty = !!document.querySelector('.species-item.dirty');
  if (editDirty() || speciesDirty || thresholdsDirty() || appFormDirty()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ------------------------------------------------------------------ onglet Appli (administrateur) : nouvelle version à installer
const APP_FIELDS = [
  ['latest_version', '#a-version'],
  ['android_url', '#a-android'],
  ['ios_url', '#a-ios'],
  ['update_message', '#a-msg'],
];
function fillAppForm() {
  const c = state.config || {};
  for (const [k, sel] of APP_FIELDS) $(sel).value = c[k] || '';
  $('#a-info').textContent = c.updated_at ? `Réglages modifiés pour la dernière fois le ${A.formatDateTime(Date.parse(c.updated_at))}.` : '';
  appFormDirty();
}
function appFormDirty() {
  const c = state.config || {};
  const dirty = APP_FIELDS.some(([k, sel]) => $(sel).value.trim() !== (c[k] || ''));
  $('#a-save').disabled = !dirty;
  return dirty;
}
for (const [, sel] of APP_FIELDS) $(sel).addEventListener('input', appFormDirty);
$('#app-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = $('#a-version').value.trim();
  if (v && !/^\d+(\.\d+){0,3}$/.test(v)) return toast('Version invalide : écris par exemple 0.4.0');
  const android = $('#a-android').value.trim();
  const ios = $('#a-ios').value.trim();
  if ([android, ios].some((u) => u && !/^https:\/\/\S+$/.test(u))) return toast('Les liens doivent commencer par https://');
  if (v && !android && !ios) return toast('Ajoute le lien de téléchargement, sinon l’appli ne peut pas afficher le message.');
  const patch = {
    latest_version: v || null,
    android_url: android || null,
    ios_url: ios || null,
    update_message: $('#a-msg').value.trim() || null,
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await sb.from('app_config').update(patch).eq('id', 1).select();
  if (error) return toast('Erreur : ' + error.message);
  if (!data?.length) return toast('Non enregistré : as-tu lancé supabase/v03.sql ? (ou ce compte n’est pas administrateur)');
  state.config = data[0];
  fillAppForm();
  flash('#a-ok');
  toast(v ? `✓ Enregistré — les applis plus anciennes que ${v} afficheront le lien` : '✓ Enregistré — plus de message de nouvelle version');
});

// ------------------------------------------------------------------ actualiser (bouton + toutes les minutes)
let refreshing = false;
let lastRefresh = Date.now();
async function refresh(manual) {
  if (refreshing || !state.user) return;
  refreshing = true;
  lastRefresh = Date.now();
  $('#refresh').classList.add('spin');
  try {
    const sel = state.selected?.id;
    const oldPhotos = sel ? state.photos.filter((p) => p.trip_id === sel).length : 0;
    await loadAll();
    if (sel && state.selected?.id === sel) {
      const t = state.trips.find((x) => x.id === sel);
      if (!t) {
        state.editing = false;
        await closeTrip();
        toast('La sortie affichée a été supprimée.');
      } else {
        state.selected = t;
        const sig = tripSig(t);
        if (manual || sig !== state.selectedSig) {
          // quelque chose a changé (points, photos, prises, nom…) : on redessine la fiche
          state.selectedSig = sig;
          const c = state.counts.get(sel);
          if (manual || !c || c.points !== state.points.length) state.points = await fetchAllPoints(sel);
          if (!state.editing) renderHead();
          renderTrip(false);
          const nPh = state.photos.filter((p) => p.trip_id === sel).length;
          if (manual || nPh !== oldPhotos) renderPhotos(t);
        }
      }
    }
    if (state.catchesOn) {
      state.centers = null; // de nouveaux points ont pu arriver
      await renderCatchMap(false);
    }
    if (manual) toast('✓ À jour');
  } catch (e) {
    if (manual) toast('Erreur : ' + e.message);
  } finally {
    refreshing = false;
    $('#refresh').classList.remove('spin');
  }
}
$('#refresh').addEventListener('click', () => refresh(true));
setInterval(() => {
  if (document.visibilityState === 'visible' && Date.now() - lastRefresh > 55_000) refresh(false);
}, 15_000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - lastRefresh > 20_000) refresh(false);
});

// ------------------------------------------------------------------ carte des prises (v0.3)
// Un rond par sortie avec des prises, au centre des zones pêchées (pêche + arrêt),
// surface proportionnelle au poids de l'espèce choisie dans le filtre, sinon au poids total.
const TOTAL_COLOR = '#E63946';
const SPECIES_COLORS = ['#E63946', '#2A9D8F', '#8E44AD', '#E9A23B', '#1D3557', '#6A994E', '#D62828', '#457B9D'];
const speciesColor = (name) => {
  const i = state.species.findIndex((s) => s.name === name);
  return SPECIES_COLORS[(i < 0 ? name.length : i) % SPECIES_COLORS.length];
};
const catchLayer = L.layerGroup();
const catchLegend = L.control({ position: 'bottomleft' });
catchLegend.onAdd = () => L.DomUtil.create('div', 'catch-legend');

async function loadCenters() {
  const { data, error } = await sb.rpc('trip_fishing_centers');
  if (error) {
    toast('Carte des prises indisponible : ' + error.message + ' (as-tu lancé supabase/v03.sql ?)');
    return false;
  }
  state.centers = new Map((data || []).map((c) => [c.trip_id, c]));
  return true;
}

async function renderCatchMap(fit) {
  if (!state.catchesOn) return;
  if (!state.centers && !(await loadCenters())) return;
  catchLayer.clearLayers();
  const sp = $('#f-species').value;
  const species = sp && sp !== '*' ? sp : null;
  const items = [];
  for (const t of state.trips.filter(tripMatches)) {
    const caught = A.cleanCatches(t.catches);
    const shown = species ? caught.filter((c) => c.name === species) : caught;
    const ctr = state.centers.get(t.id);
    if (!shown.length || !ctr) continue;
    items.push({ t, lat: ctr.lat, lon: ctr.lon, kg: A.catchWeight(caught, species), shown });
  }
  const maxKg = Math.max(0, ...items.map((i) => i.kg));
  const color = species ? speciesColor(species) : TOTAL_COLOR;
  items.sort((a, b) => b.kg - a.kg); // les petits ronds par-dessus
  for (const it of items) {
    const m = L.circleMarker([it.lat, it.lon], {
      radius: A.catchRadius(it.kg, maxKg),
      color: '#13202B',
      weight: 1.5,
      fillColor: color,
      fillOpacity: it.kg > 0 ? 0.55 : 0.2,
      dashArray: it.kg > 0 ? null : '3 3',
    });
    if (it.kg > 0 && items.length <= 40) m.bindTooltip(A.kgText(it.kg), { permanent: true, direction: 'center', className: 'catch-label' });
    const t = it.t;
    const box = document.createElement('div');
    box.innerHTML = `<b>${escapeHtml(t.name || 'Sortie')}</b><br>@${escapeHtml(pseudoOf(t.user_id))} · ${A.formatDateTime(t.started_ms)}<br>🐟 ${escapeHtml(A.catchesSummary(it.shown))}${it.kg > 0 ? '' : ' (poids non renseigné)'}${t.description ? `<br><i>${escapeHtml(t.description)}</i>` : ''}<br>`;
    const a = document.createElement('a');
    a.href = '#';
    a.textContent = 'Ouvrir la sortie';
    a.addEventListener('click', (e) => {
      e.preventDefault();
      map.closePopup();
      selectTrip(t.id);
    });
    box.appendChild(a);
    m.bindPopup(box);
    m.addTo(catchLayer);
  }
  const legend = catchLegend.getContainer();
  if (legend) {
    legend.textContent = items.length
      ? `🐟 ${items.length} sortie(s) · surface du rond proportionnelle au poids ${species ? 'de ' + species : 'total'} · placé au centre des zones pêchées (pêche + arrêt)`
      : '🐟 Aucune prise pour ces filtres';
  }
  if (fit && items.length) map.fitBounds(L.latLngBounds(items.map((i) => [i.lat, i.lon])), { padding: [70, 70], maxZoom: 12 });
}

$('#catch-toggle').addEventListener('click', async () => {
  state.catchesOn = !state.catchesOn;
  $('#catch-toggle').classList.toggle('on', state.catchesOn);
  if (state.catchesOn) {
    catchLayer.addTo(map);
    catchLegend.addTo(map);
    await renderCatchMap(true);
  } else {
    map.removeLayer(catchLayer);
    catchLegend.remove();
  }
});
