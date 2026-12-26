// Page HTML de la carte, affichée dans une WebView. Leaflet est intégré
// (pas besoin de réseau pour afficher la carte, seulement pour les fonds).
import { LEAFLET_CSS, LEAFLET_JS } from './leafletAssets';

const MAP_SCRIPT = `
(function () {
  var COLORS = { ARRET: '#8A8F98', PECHE: '#F28C28', ROUTE: '#1F6FEB' };
  var TH = { arretMax: 0.5, pecheMax: 8 };
  function modeFor(s) { if (s == null || s < TH.arretMax) return 'ARRET'; if (s <= TH.pecheMax) return 'PECHE'; return 'ROUTE'; }
  var LABEL = { ARRET: 'Arrêt', PECHE: 'Pêche', ROUTE: 'Route' };
  function post(msg) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(msg)); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function hhmmss(ts) { var d = new Date(ts); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
  function kn(v) { return v == null ? '?' : v.toFixed(1).replace('.', ','); }

  var map = L.map('map', { zoomControl: false, tapHold: true, attributionControl: true, preferCanvas: true }).setView([48.35, -4.55], 10);
  map.attributionControl.setPrefix(false);

  var bases = {
    osm: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap', referrerPolicy: 'strict-origin-when-cross-origin'
    }),
    ocean: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 18, maxNativeZoom: 13, attribution: 'Esri, GEBCO, NOAA'
    })
  };
  var seamarks = L.tileLayer('https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '&copy; OpenSeaMap'
  });
  var currentBase = 'osm';
  bases.osm.addTo(map);
  seamarks.addTo(map);

  var trackLayer = L.layerGroup().addTo(map);
  var dotLayer = L.layerGroup().addTo(map);
  var markLayer = L.layerGroup().addTo(map);
  var wpLayer = L.layerGroup().addTo(map);
  var catchLayer = L.layerGroup();
  var posMarker = null, accCircle = null;
  var follow = true;
  var lastPt = null, lastMode = null, currentLine = null, allPts = [], raw = [];

  // Point GPS cliquable : heure + vitesse
  function addDot(p) {
    var m = modeFor(p[2]);
    var dot = L.circleMarker([p[0], p[1]], { radius: 4, color: '#FFFFFF', weight: 1.5, fillColor: COLORS[m], fillOpacity: 1 }).addTo(dotLayer);
    dot.on('click', function () {
      L.popup({ closeButton: true, autoPan: false })
        .setLatLng([p[0], p[1]])
        .setContent('<b>' + (p[3] ? hhmmss(p[3]) : '') + '</b><br>' + kn(p[2]) + ' nd · ' + LABEL[modeFor(p[2])])
        .openOn(map);
    });
  }

  function appendTrack(pts) {
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      var ll = [p[0], p[1]];
      var m = modeFor(p[2]);
      if (!currentLine || m !== lastMode) {
        currentLine = L.polyline(lastPt ? [lastPt, ll] : [ll], { color: COLORS[m], weight: 4, opacity: 0.85, interactive: false }).addTo(trackLayer);
        lastMode = m;
      } else {
        currentLine.addLatLng(ll);
      }
      if (raw.length === 0) {
        L.circleMarker(ll, { radius: 7, color: '#FFFFFF', weight: 2, fillColor: '#1E8E3E', fillOpacity: 1 })
          .bindTooltip('Départ ' + (p[3] ? hhmmss(p[3]).slice(0, 5) : ''), { direction: 'top' }).addTo(markLayer);
      }
      addDot(p);
      lastPt = ll;
      allPts.push(ll);
      raw.push(p);
    }
  }
  function setTrack(pts) {
    trackLayer.clearLayers(); dotLayer.clearLayers(); markLayer.clearLayers();
    lastPt = null; lastMode = null; currentLine = null; allPts = []; raw = [];
    appendTrack(pts || []);
  }
  function setThresholds(a, p) {
    TH.arretMax = a; TH.pecheMax = p;
    var keep = raw.slice(); setTrack(keep);
  }
  function setFarthest(lat, lon, label) {
    if (lat == null) return;
    var icon = L.divIcon({ className: 'far-icon', html: '★', iconSize: [26, 26], iconAnchor: [13, 13] });
    L.marker([lat, lon], { icon: icon, zIndexOffset: 1000, interactive: false }).bindTooltip(label, { permanent: true, direction: 'right', offset: [12, 0], className: 'far-label' }).addTo(markLayer);
  }
  function fit() {
    if (allPts.length > 1) map.fitBounds(L.latLngBounds(allPts), { padding: [50, 50], maxZoom: 16 });
    else if (allPts.length === 1) map.setView(allPts[0], 14);
  }
  function setPosition(lat, lon, acc) {
    var ll = [lat, lon];
    if (!posMarker) {
      accCircle = L.circle(ll, { radius: acc || 10, color: '#1F6FEB', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(map);
      posMarker = L.circleMarker(ll, { radius: 8, color: '#FFFFFF', weight: 3, fillColor: '#1F6FEB', fillOpacity: 1, interactive: false }).addTo(map);
      if (follow) map.setView(ll, Math.max(map.getZoom(), 13));
    } else {
      posMarker.setLatLng(ll);
      accCircle.setLatLng(ll); accCircle.setRadius(acc || 10);
      if (follow) map.panTo(ll);
    }
  }
  function setWaypoints(list) {
    wpLayer.clearLayers();
    (list || []).forEach(function (w) {
      var mk = L.circleMarker([w.lat, w.lon], {
        radius: 8, color: '#13202B', weight: 2, fillColor: w.shared ? '#B04CE0' : '#FFD400', fillOpacity: 1
      }).addTo(wpLayer);
      mk.bindTooltip(w.name, { permanent: true, direction: 'right', offset: [8, 0], className: 'wp-label' });
      mk.on('click', function () { post({ type: 'waypoint', id: w.id }); });
    });
  }
  // Carte des prises : un rond par sortie, surface proportionnelle au poids
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function setCatches(list) {
    catchLayer.clearLayers();
    var many = (list || []).length > 25;
    // les plus gros d'abord : les petits ronds restent dessus, donc touchables
    (list || []).slice().sort(function (a, b) { return b.r - a.r; }).forEach(function (c) {
      var mk = L.circleMarker([c.lat, c.lon], {
        radius: c.r, color: '#13202B', weight: 1.5, fillColor: c.color, fillOpacity: c.kg > 0 ? 0.55 : 0.2, dashArray: c.kg > 0 ? null : '3 3'
      }).addTo(catchLayer);
      if (!many && c.kg > 0) mk.bindTooltip(c.kgText, { permanent: true, direction: 'center', className: 'catch-label' });
      mk.on('click', function () {
        L.popup({ autoPan: true })
          .setLatLng([c.lat, c.lon])
          .setContent('<b>' + esc(c.title) + '</b><br>' + esc(c.sub) + '<br>' + esc(c.detail) +
                      '<br><a href="#" class="open-trip" data-trip="' + esc(c.id) + '" data-shared="' + (c.shared ? '1' : '0') + '">Ouvrir la sortie</a>')
          .openOn(map);
      });
    });
  }
  function showCatches(on, fitAll) {
    if (on) {
      catchLayer.addTo(map);
      var b = [];
      catchLayer.eachLayer(function (l) { b.push(l.getLatLng()); });
      if (fitAll && b.length) map.fitBounds(L.latLngBounds(b), { paddingTopLeft: [40, 160], paddingBottomRight: [120, 210], maxZoom: 13 }); // place laissée aux boutons de l'écran
    } else map.removeLayer(catchLayer);
  }

  function centerOn(lat, lon, zoom) { follow = false; map.setView([lat, lon], zoom || 15); }
  function setFollow(v) {
    follow = !!v;
    if (follow && posMarker) map.setView(posMarker.getLatLng(), Math.max(map.getZoom(), 13));
  }
  function setBase(name) {
    if (!bases[name] || name === currentBase) return;
    map.removeLayer(bases[currentBase]);
    bases[name].addTo(map);
    bases[name].bringToBack();
    currentBase = name;
  }
  function setSeamarks(on) { if (on) seamarks.addTo(map); else map.removeLayer(seamarks); }

  // lien « Ouvrir la sortie » dans les bulles de la carte des prises
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('.open-trip') : null;
    if (!a) return;
    e.preventDefault();
    map.closePopup();
    post({ type: 'trip', id: a.getAttribute('data-trip'), shared: a.getAttribute('data-shared') === '1' });
  });

  map.on('dragstart', function () { if (follow) { follow = false; post({ type: 'follow', value: false }); } });
  map.on('contextmenu', function (e) { post({ type: 'longpress', lat: e.latlng.lat, lon: e.latlng.lng }); });

  window.app = {
    setTrack: setTrack, appendTrack: appendTrack, fit: fit, setPosition: setPosition,
    setWaypoints: setWaypoints, centerOn: centerOn, setFollow: setFollow,
    setBase: setBase, setSeamarks: setSeamarks, setThresholds: setThresholds, setFarthest: setFarthest,
    setCatches: setCatches, showCatches: showCatches,
    _map: map
  };
  post({ type: 'ready' });
})();
`;

export const MAP_HTML = `<!DOCTYPE html>
<html><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>${LEAFLET_CSS}</style>
<style>
  html, body, #map { margin: 0; padding: 0; height: 100%; width: 100%; background: #AAD3DF; }
  .wp-label, .far-label { background: rgba(255,255,255,0.92); border: 1px solid #13202B; border-radius: 4px;
              padding: 1px 5px; font: 600 12px -apple-system, Roboto, sans-serif; box-shadow: none; }
  .wp-label:before, .far-label:before { display: none; }
  .far-icon { color: #F2B705; font-size: 26px; line-height: 26px; text-align: center;
              text-shadow: 0 0 3px #13202B, 0 0 2px #13202B; }
  .leaflet-popup-content { font: 14px -apple-system, Roboto, sans-serif; margin: 8px 12px; }
  .leaflet-popup-content a { font-weight: 700; color: #1F6FEB; }
  .catch-label { background: transparent; border: none; box-shadow: none; font: 800 11px -apple-system, Roboto, sans-serif;
                 color: #13202B; text-shadow: 0 0 3px #fff, 0 0 3px #fff; }
  .catch-label:before { display: none; }
  .leaflet-control-attribution { font-size: 9px; }
</style>
</head><body>
<div id="map"></div>
<script>${LEAFLET_JS}</script>
<script>${MAP_SCRIPT}</script>
</body></html>`;
