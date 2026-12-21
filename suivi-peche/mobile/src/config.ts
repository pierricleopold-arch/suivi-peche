// Adresse et clé de ton projet Supabase : à mettre dans le fichier .env
// (voir .env.example). La clé "publishable" / "anon" peut être publique :
// la sécurité est assurée par les règles de la base (schema.sql).

export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
export const SUPABASE_KEY = process.env.EXPO_PUBLIC_SUPABASE_KEY ?? '';

// Adresse e-mail de base pour les comptes « par numéro » (voir auth.ts) :
// le compte du 06 12 34 56 78 devient  prenom.nom+tel0612345678@gmail.com
export const ACCOUNT_EMAIL = process.env.EXPO_PUBLIC_ACCOUNT_EMAIL ?? '';

export const isCloudConfigured = SUPABASE_URL.startsWith('https://') && SUPABASE_KEY.length > 20;

export const COLORS = {
  navy: '#0B3C5D',
  sea: '#1F6FEB',
  fishing: '#F28C28',
  stopped: '#8A8F98',
  start: '#1E8E3E',
  stop: '#D93025',
  bg: '#F4F6F8',
  card: '#FFFFFF',
  text: '#13202B',
  muted: '#5B6B7A',
  border: '#D5DCE3',
  shared: '#B04CE0',
};
