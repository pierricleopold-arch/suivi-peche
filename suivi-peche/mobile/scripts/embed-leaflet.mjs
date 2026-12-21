// Copie Leaflet (la bibliothèque de carte) dans le code de l'appli pour que
// la carte s'affiche même sans réseau en mer. À relancer seulement si on
// change de version de Leaflet :  node scripts/embed-leaflet.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'node_modules', 'leaflet', 'dist');
const js = fs.readFileSync(path.join(dist, 'leaflet.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
const css = fs.readFileSync(path.join(dist, 'leaflet.css'), 'utf8');

const out =
  '// Fichier généré par scripts/embed-leaflet.mjs — ne pas modifier à la main.\n' +
  '// Leaflet 1.9.4, (c) Volodymyr Agafonkin, licence BSD-2-Clause.\n' +
  `export const LEAFLET_JS = ${JSON.stringify(js)};\n` +
  `export const LEAFLET_CSS = ${JSON.stringify(css)};\n`;

fs.mkdirSync(path.join(root, 'src', 'map'), { recursive: true });
fs.writeFileSync(path.join(root, 'src', 'map', 'leafletAssets.ts'), out);
console.log('src/map/leafletAssets.ts écrit (' + out.length + ' caractères)');
