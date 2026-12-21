// Comptes : connexion par numéro de téléphone + mot de passe, avec un pseudo.
// Pas de SMS : le numéro sert juste d'identifiant.
import { ACCOUNT_EMAIL } from './config';
import * as db from './db';
import { normalizePhone, phoneToLogin } from './geo';
import { supabase } from './supabase';

export type Profile = { pseudo: string; phone: string | null };

const errText = (m: string) => {
  if (/already registered|already been registered|already exists/i.test(m)) return 'Ce numéro a déjà un compte : utilise « Se connecter ».';
  if (/invalid login credentials/i.test(m)) return 'Numéro ou mot de passe incorrect.';
  if (/password should be at least/i.test(m)) return 'Le mot de passe doit faire au moins 6 caractères.';
  if (/email not confirmed/i.test(m)) return 'Compte non confirmé : désactive « Confirm email » dans Supabase (voir le guide).';
  return m;
};

function loginFor(identifier: string): string | null {
  const id = identifier.trim();
  if (id.includes('@')) return id.toLowerCase();
  if (normalizePhone(id).length < 6) return null;
  if (!ACCOUNT_EMAIL.includes('@')) return null;
  return phoneToLogin(id, ACCOUNT_EMAIL);
}

export async function signIn(identifier: string, password: string): Promise<string | null> {
  if (!supabase) return 'Supabase non configuré';
  const email = loginFor(identifier);
  if (!email) return ACCOUNT_EMAIL.includes('@') ? 'Numéro invalide.' : 'EXPO_PUBLIC_ACCOUNT_EMAIL manque dans le fichier .env';
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return errText(error.message);
  await refreshMyProfile();
  return null;
}

export async function signUp(pseudo: string, phone: string, password: string): Promise<string | null> {
  if (!supabase) return 'Supabase non configuré';
  const p = pseudo.trim();
  if (p.length < 2 || p.length > 30) return 'Le pseudo doit faire entre 2 et 30 caractères.';
  if (normalizePhone(phone).length < 6) return 'Numéro de téléphone invalide.';
  if (password.length < 6) return 'Le mot de passe doit faire au moins 6 caractères.';
  if (!ACCOUNT_EMAIL.includes('@')) return 'EXPO_PUBLIC_ACCOUNT_EMAIL manque dans le fichier .env';

  const { data: free, error: e1 } = await supabase.rpc('pseudo_available', { p_pseudo: p });
  if (e1) return errText(e1.message);
  if (free === false) return 'Ce pseudo est déjà pris.';

  const { data, error } = await supabase.auth.signUp({
    email: phoneToLogin(phone, ACCOUNT_EMAIL),
    password,
    options: { data: { pseudo: p, phone: normalizePhone(phone) } },
  });
  if (error) return errText(error.message);
  if (!data.session) return 'Compte créé mais pas connecté : désactive « Confirm email » dans Supabase (voir le guide), puis connecte-toi.';
  return setMyProfile(p, phone);
}

export async function setMyProfile(pseudo: string, phone: string | null): Promise<string | null> {
  if (!supabase) return 'Supabase non configuré';
  const { error } = await supabase.rpc('set_my_profile', { p_pseudo: pseudo.trim(), p_phone: phone ? normalizePhone(phone) : null });
  if (error) return errText(error.message);
  await refreshMyProfile();
  return null;
}

/** Lit mon profil en ligne et le garde en mémoire (pour l'afficher hors réseau). */
export async function refreshMyProfile(): Promise<Profile | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc('my_profile');
  if (error) return getCachedProfile();
  const row = (data as Profile[] | null)?.[0] ?? null;
  db.setMetaJSON('my_profile', row);
  return row;
}

export function getCachedProfile(): Profile | null {
  return db.getMetaJSON<Profile | null>('my_profile', null);
}

export async function signOut(): Promise<void> {
  await supabase?.auth.signOut();
  db.setMeta('my_profile', null);
  db.clearSharedData();
}
