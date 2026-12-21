-- =====================================================================
--  Suivi de pêche — schéma de la base Supabase
--  À coller en entier dans Supabase > SQL Editor > New query > Run
--  (on peut le relancer sans risque : tout est en "if not exists")
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Sorties (une sortie = une trace, du bouton Démarrer au bouton Arrêter)
-- ---------------------------------------------------------------------
create table if not exists public.trips (
  id          uuid primary key,                       -- généré par le téléphone
  user_id     uuid not null default auth.uid()
              references auth.users (id) on delete cascade,
  name        text,
  started_at  timestamptz not null,
  ended_at    timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists trips_user_idx on public.trips (user_id, started_at desc);

-- ---------------------------------------------------------------------
-- 2. Points GPS de la trace
-- ---------------------------------------------------------------------
create table if not exists public.points (
  id        uuid primary key,                         -- généré par le téléphone
  trip_id   uuid not null references public.trips (id) on delete cascade,
  user_id   uuid not null default auth.uid()
            references auth.users (id) on delete cascade,
  ts        timestamptz not null,                     -- date et heure du point (UTC)
  lat       double precision not null,
  lon       double precision not null,
  speed_kn  real,                                     -- vitesse en nœuds
  heading   real,                                     -- cap en degrés (0 = nord)
  accuracy  real                                      -- précision GPS en mètres
);
create index if not exists points_trip_idx on public.points (trip_id, ts);

-- ---------------------------------------------------------------------
-- 3. Points enregistrés à la main (waypoints : coin de pêche, épave…)
-- ---------------------------------------------------------------------
create table if not exists public.waypoints (
  id          uuid primary key,                       -- généré par le téléphone
  user_id     uuid not null default auth.uid()
              references auth.users (id) on delete cascade,
  trip_id     uuid references public.trips (id) on delete set null,
  name        text not null default 'Point',
  note        text,
  lat         double precision not null,
  lon         double precision not null,
  created_at  timestamptz not null default now()
);
create index if not exists waypoints_user_idx on public.waypoints (user_id);

-- ---------------------------------------------------------------------
-- 4. Partages entre utilisateurs (une ligne = une sortie OU un point partagé)
-- ---------------------------------------------------------------------
create table if not exists public.shares (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null references auth.users (id) on delete cascade,
  owner_email        text,
  shared_with        uuid not null references auth.users (id) on delete cascade,
  shared_with_email  text,
  trip_id            uuid references public.trips (id) on delete cascade,
  waypoint_id        uuid references public.waypoints (id) on delete cascade,
  created_at         timestamptz not null default now(),
  constraint one_item check ((trip_id is null) <> (waypoint_id is null))
);
create unique index if not exists shares_trip_unique
  on public.shares (trip_id, shared_with) where trip_id is not null;
create unique index if not exists shares_wp_unique
  on public.shares (waypoint_id, shared_with) where waypoint_id is not null;
create index if not exists shares_with_idx on public.shares (shared_with);

-- ---------------------------------------------------------------------
-- 5. Sécurité : chacun ne voit que ses données + ce qu'on lui a partagé
-- ---------------------------------------------------------------------
alter table public.trips     enable row level security;
alter table public.points    enable row level security;
alter table public.waypoints enable row level security;
alter table public.shares    enable row level security;

-- Sorties
drop policy if exists trips_select on public.trips;
create policy trips_select on public.trips for select to authenticated
  using (
    user_id = auth.uid()
    or exists (select 1 from public.shares s
               where s.trip_id = trips.id and s.shared_with = auth.uid())
  );
drop policy if exists trips_insert on public.trips;
create policy trips_insert on public.trips for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists trips_update on public.trips;
create policy trips_update on public.trips for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists trips_delete on public.trips;
create policy trips_delete on public.trips for delete to authenticated
  using (user_id = auth.uid());

-- Points de trace
drop policy if exists points_select on public.points;
create policy points_select on public.points for select to authenticated
  using (
    user_id = auth.uid()
    or exists (select 1 from public.shares s
               where s.trip_id = points.trip_id and s.shared_with = auth.uid())
  );
drop policy if exists points_insert on public.points;
create policy points_insert on public.points for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.trips t
                where t.id = points.trip_id and t.user_id = auth.uid())
  );
drop policy if exists points_update on public.points;
create policy points_update on public.points for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists points_delete on public.points;
create policy points_delete on public.points for delete to authenticated
  using (user_id = auth.uid());

-- Waypoints
drop policy if exists waypoints_select on public.waypoints;
create policy waypoints_select on public.waypoints for select to authenticated
  using (
    user_id = auth.uid()
    or exists (select 1 from public.shares s
               where s.waypoint_id = waypoints.id and s.shared_with = auth.uid())
  );
drop policy if exists waypoints_insert on public.waypoints;
create policy waypoints_insert on public.waypoints for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists waypoints_update on public.waypoints;
create policy waypoints_update on public.waypoints for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists waypoints_delete on public.waypoints;
create policy waypoints_delete on public.waypoints for delete to authenticated
  using (user_id = auth.uid());

-- Partages : on voit ceux qu'on a faits et ceux qu'on reçoit ;
-- on les crée uniquement via la fonction share_item() ci-dessous.
drop policy if exists shares_select on public.shares;
create policy shares_select on public.shares for select to authenticated
  using (owner_id = auth.uid() or shared_with = auth.uid());
drop policy if exists shares_delete on public.shares;
create policy shares_delete on public.shares for delete to authenticated
  using (owner_id = auth.uid() or shared_with = auth.uid());

-- ---------------------------------------------------------------------
-- 6. Partager une sortie ou un point avec quelqu'un, par son e-mail
--    (la personne doit déjà avoir un compte dans l'appli)
-- ---------------------------------------------------------------------
create or replace function public.share_item(
  p_email       text,
  p_trip_id     uuid default null,
  p_waypoint_id uuid default null
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me        uuid := auth.uid();
  v_me_email  text;
  v_target    uuid;
begin
  if v_me is null then
    raise exception 'Non connecté';
  end if;
  if (p_trip_id is null) = (p_waypoint_id is null) then
    raise exception 'Indiquer une sortie OU un point';
  end if;

  select id into v_target from auth.users
   where lower(email) = lower(trim(p_email)) limit 1;
  if v_target is null then
    raise exception 'Aucun compte avec cet e-mail';
  end if;
  if v_target = v_me then
    raise exception 'Impossible de partager avec soi-même';
  end if;

  if p_trip_id is not null and not exists
     (select 1 from public.trips where id = p_trip_id and user_id = v_me) then
    raise exception 'Sortie introuvable';
  end if;
  if p_waypoint_id is not null and not exists
     (select 1 from public.waypoints where id = p_waypoint_id and user_id = v_me) then
    raise exception 'Point introuvable';
  end if;

  select email into v_me_email from auth.users where id = v_me;

  insert into public.shares (owner_id, owner_email, shared_with, shared_with_email,
                             trip_id, waypoint_id)
  values (v_me, v_me_email, v_target, lower(trim(p_email)), p_trip_id, p_waypoint_id)
  on conflict do nothing;

  return 'ok';
end;
$$;

revoke all on function public.share_item(text, uuid, uuid) from public, anon;
grant execute on function public.share_item(text, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 7. Droits d'accès des utilisateurs connectés aux tables
--    (les règles ci-dessus filtrent ensuite ligne par ligne)
-- ---------------------------------------------------------------------
grant usage on schema public to authenticated;
grant select, insert, update, delete
  on public.trips, public.points, public.waypoints, public.shares
  to authenticated;
