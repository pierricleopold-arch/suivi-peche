-- =====================================================================
--  Suivi pêche — mise à jour v0.2 de la base
--  À coller en entier dans Supabase > SQL Editor > Run (une seule fois ;
--  on peut le relancer sans risque).
--  Ajoute : pseudos et numéros, espèces gérées par l'admin, prises,
--  photos, recherche d'utilisateurs, partage de plusieurs éléments.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Administrateur (repris de admin.sql, pour que ce fichier suffise)
-- ---------------------------------------------------------------------
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.admins enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.admins where user_id = auth.uid()) $$;
grant execute on function public.is_admin() to authenticated;

-- ---------------------------------------------------------------------
-- 1. Profils : pseudo (visible par tous) et numéro (caché)
-- ---------------------------------------------------------------------
create or replace function public.normalize_phone(p text) returns text
language sql immutable
as $$
  select case
    when d = '' then null
    when d like '0033%' then '0' || substr(d, 5)
    when d like '33%' and length(d) = 11 then '0' || substr(d, 3)
    else d
  end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  pseudo      text not null check (char_length(pseudo) between 2 and 30),
  phone       text,
  created_at  timestamptz not null default now()
);
create unique index if not exists profiles_pseudo_unique on public.profiles (lower(pseudo));
create unique index if not exists profiles_phone_unique on public.profiles (phone) where phone is not null;
alter table public.profiles enable row level security;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (true);
-- tout le monde peut lire les pseudos, mais pas les numéros
revoke all on public.profiles from anon, authenticated;
grant select (id, pseudo) on public.profiles to authenticated;

-- Créer / modifier son profil
create or replace function public.set_my_profile(p_pseudo text, p_phone text default null)
returns text
language plpgsql security definer set search_path = public
as $$
declare
  v_me     uuid := auth.uid();
  v_pseudo text := trim(coalesce(p_pseudo, ''));
  v_phone  text := public.normalize_phone(p_phone);
begin
  if v_me is null then raise exception 'Non connecté'; end if;
  if char_length(v_pseudo) < 2 or char_length(v_pseudo) > 30 then
    raise exception 'Le pseudo doit faire entre 2 et 30 caractères';
  end if;
  if exists (select 1 from public.profiles where lower(pseudo) = lower(v_pseudo) and id <> v_me) then
    raise exception 'Ce pseudo est déjà pris';
  end if;
  if v_phone is not null and exists (select 1 from public.profiles where phone = v_phone and id <> v_me) then
    raise exception 'Ce numéro est déjà utilisé';
  end if;
  insert into public.profiles (id, pseudo, phone) values (v_me, v_pseudo, v_phone)
  on conflict (id) do update
    set pseudo = excluded.pseudo,
        phone  = coalesce(excluded.phone, public.profiles.phone);
  return 'ok';
end;
$$;
revoke all on function public.set_my_profile(text, text) from public, anon;
grant execute on function public.set_my_profile(text, text) to authenticated;

-- Mon profil (avec mon numéro)
create or replace function public.my_profile()
returns table (pseudo text, phone text)
language sql stable security definer set search_path = public
as $$ select p.pseudo, p.phone from public.profiles p where p.id = auth.uid() $$;
grant execute on function public.my_profile() to authenticated;

-- Pseudo libre ? (utilisable avant la création du compte)
create or replace function public.pseudo_available(p_pseudo text) returns boolean
language sql stable security definer set search_path = public
as $$ select not exists (select 1 from public.profiles where lower(pseudo) = lower(trim(p_pseudo))) $$;
grant execute on function public.pseudo_available(text) to anon, authenticated;

-- Chercher quelqu'un par pseudo (début du pseudo) ou par numéro (exact)
create or replace function public.find_users(q text)
returns table (id uuid, pseudo text)
language sql stable security definer set search_path = public
as $$
  select p.id, p.pseudo
    from public.profiles p
   where p.id <> auth.uid()
     and char_length(trim(coalesce(q, ''))) >= 2
     and (
       lower(p.pseudo) like replace(replace(lower(trim(q)), '%', ''), '_', '\_') || '%'
       or (length(regexp_replace(q, '\D', '', 'g')) >= 6 and p.phone = public.normalize_phone(q))
     )
   order by p.pseudo
   limit 10
$$;
revoke all on function public.find_users(text) from public, anon;
grant execute on function public.find_users(text) to authenticated;

-- Pour l'administrateur : tous les membres avec leur numéro
create or replace function public.admin_users()
returns table (id uuid, pseudo text, phone text, email text)
language sql stable security definer set search_path = public
as $$
  select u.id, p.pseudo, p.phone, u.email::text
    from auth.users u left join public.profiles p on p.id = u.id
   where public.is_admin()
$$;
grant execute on function public.admin_users() to authenticated;

-- ---------------------------------------------------------------------
-- 2. Espèces (liste commune, gérée par l'administrateur sur le site)
-- ---------------------------------------------------------------------
create table if not exists public.species (
  id          integer generated by default as identity primary key,
  name        text not null check (char_length(trim(name)) between 1 and 40),
  position    integer not null default 0,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create unique index if not exists species_name_unique on public.species (lower(name));
alter table public.species enable row level security;

drop policy if exists species_select on public.species;
create policy species_select on public.species for select to authenticated using (true);
drop policy if exists species_insert on public.species;
create policy species_insert on public.species for insert to authenticated with check (public.is_admin());
drop policy if exists species_update on public.species;
create policy species_update on public.species for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists species_delete on public.species;
create policy species_delete on public.species for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.species to authenticated;

insert into public.species (name, position) values
  ('Thon', 1), ('Bonite', 2), ('Wahoo', 3), ('Marlin', 4)
on conflict do nothing;

-- ---------------------------------------------------------------------
-- 3. Prises d'une sortie : [{ "id": 1, "name": "Thon", "n": 3, "kg": 24.5 }, …]
-- ---------------------------------------------------------------------
alter table public.trips add column if not exists catches jsonb not null default '[]'::jsonb;

-- ---------------------------------------------------------------------
-- 4. L'administrateur voit tout (lecture seule)
-- ---------------------------------------------------------------------
drop policy if exists trips_select on public.trips;
create policy trips_select on public.trips for select to authenticated
  using (user_id = auth.uid() or public.is_admin()
         or exists (select 1 from public.shares s where s.trip_id = trips.id and s.shared_with = auth.uid()));

drop policy if exists points_select on public.points;
create policy points_select on public.points for select to authenticated
  using (user_id = auth.uid() or public.is_admin()
         or exists (select 1 from public.shares s where s.trip_id = points.trip_id and s.shared_with = auth.uid()));

drop policy if exists waypoints_select on public.waypoints;
create policy waypoints_select on public.waypoints for select to authenticated
  using (user_id = auth.uid() or public.is_admin()
         or exists (select 1 from public.shares s where s.waypoint_id = waypoints.id and s.shared_with = auth.uid()));

-- ---------------------------------------------------------------------
-- 5. Photos des sorties (fichiers dans Storage, dossier = id du propriétaire)
-- ---------------------------------------------------------------------
create table if not exists public.photos (
  id          uuid primary key,
  trip_id     uuid not null references public.trips (id) on delete cascade,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  path        text not null unique,
  created_at  timestamptz not null default now()
);
create index if not exists photos_trip_idx on public.photos (trip_id);
alter table public.photos enable row level security;

drop policy if exists photos_select on public.photos;
create policy photos_select on public.photos for select to authenticated
  using (user_id = auth.uid() or public.is_admin()
         or exists (select 1 from public.shares s where s.trip_id = photos.trip_id and s.shared_with = auth.uid()));
drop policy if exists photos_insert on public.photos;
create policy photos_insert on public.photos for insert to authenticated
  with check (user_id = auth.uid()
              and exists (select 1 from public.trips t where t.id = photos.trip_id and t.user_id = auth.uid()));
drop policy if exists photos_delete on public.photos;
create policy photos_delete on public.photos for delete to authenticated using (user_id = auth.uid());
grant select, insert, delete on public.photos to authenticated;

insert into storage.buckets (id, name, public) values ('photos', 'photos', false)
on conflict (id) do nothing;

drop policy if exists photos_upload_own on storage.objects;
create policy photos_upload_own on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists photos_read on storage.objects;
create policy photos_read on storage.objects for select to authenticated
  using (bucket_id = 'photos'
         and ((storage.foldername(name))[1] = auth.uid()::text
              or exists (select 1 from public.photos p where p.path = storage.objects.name)));
drop policy if exists photos_delete_own on storage.objects;
create policy photos_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------------
-- 6. Partager plusieurs sorties et points d'un coup avec un utilisateur
-- ---------------------------------------------------------------------
create or replace function public.share_items(
  p_target       uuid,
  p_trip_ids     uuid[] default '{}',
  p_waypoint_ids uuid[] default '{}'
) returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_me uuid := auth.uid();
  v_n  integer := 0;
  v_k  integer;
begin
  if v_me is null then raise exception 'Non connecté'; end if;
  if p_target is null or p_target = v_me then raise exception 'Destinataire invalide'; end if;
  if not exists (select 1 from auth.users where id = p_target) then raise exception 'Utilisateur introuvable'; end if;

  insert into public.shares (owner_id, shared_with, trip_id)
  select v_me, p_target, t.id from public.trips t
   where t.id = any (coalesce(p_trip_ids, '{}')) and t.user_id = v_me
  on conflict do nothing;
  get diagnostics v_k = row_count; v_n := v_n + v_k;

  insert into public.shares (owner_id, shared_with, waypoint_id)
  select v_me, p_target, w.id from public.waypoints w
   where w.id = any (coalesce(p_waypoint_ids, '{}')) and w.user_id = v_me
  on conflict do nothing;
  get diagnostics v_k = row_count; v_n := v_n + v_k;

  return v_n;
end;
$$;
revoke all on function public.share_items(uuid, uuid[], uuid[]) from public, anon;
grant execute on function public.share_items(uuid, uuid[], uuid[]) to authenticated;

-- ---------------------------------------------------------------------
-- 7. Droits d'accès (au cas où le projet ne les donne pas automatiquement)
-- ---------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete
  on public.trips, public.points, public.waypoints, public.shares
  to authenticated;

select 'Mise à jour v0.2 OK' as resultat;
