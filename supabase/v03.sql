-- =====================================================================
--  Suivi pêche — mise à jour v0.3 de la base
--  À coller en entier dans Supabase > SQL Editor > Run (une seule fois ;
--  on peut le relancer sans risque). Nécessite v02.sql déjà lancé.
--  Ajoute : description des sorties, nom/description modifiables depuis le
--  site, suivi de l'envoi (photos/points arrivés), réglages communs
--  (seuils pêche/route) et infos de version de l'appli.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Sorties : description, date de modification du nom/description,
--    nombre de points et de photos que le téléphone va envoyer
-- ---------------------------------------------------------------------
alter table public.trips add column if not exists description text;
alter table public.trips add column if not exists meta_edited_at timestamptz;
alter table public.trips add column if not exists expected_points integer;
alter table public.trips add column if not exists expected_photos integer;

-- Le nom et la description les plus récents gagnent, que la modification
-- vienne du téléphone ou du site (le téléphone ne peut pas écraser une
-- correction plus récente faite sur le site, et inversement).
create or replace function public.trips_keep_newest_meta() returns trigger
language plpgsql
as $$
begin
  if old.meta_edited_at is not null
     and (new.meta_edited_at is null or new.meta_edited_at < old.meta_edited_at) then
    new.name := old.name;
    new.description := old.description;
    new.meta_edited_at := old.meta_edited_at;
  end if;
  return new;
end;
$$;
drop trigger if exists trips_keep_newest_meta on public.trips;
create trigger trips_keep_newest_meta before update on public.trips
  for each row execute function public.trips_keep_newest_meta();

-- Modifier le nom et la description depuis le site (propriétaire ou admin)
create or replace function public.update_trip_details(p_trip uuid, p_name text, p_description text)
returns text
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Non connecté'; end if;
  update public.trips
     set name = coalesce(nullif(trim(coalesce(p_name, '')), ''), name),
         description = nullif(trim(coalesce(p_description, '')), ''),
         -- toujours plus récent que la valeur enregistrée, même si l'horloge
         -- d'un téléphone était en avance
         meta_edited_at = greatest(now(), coalesce(meta_edited_at, now()) + interval '1 millisecond')
   where id = p_trip and (user_id = auth.uid() or public.is_admin());
  if not found then raise exception 'Sortie introuvable ou non modifiable'; end if;
  return 'ok';
end;
$$;
revoke all on function public.update_trip_details(uuid, text, text) from public, anon;
grant execute on function public.update_trip_details(uuid, text, text) to authenticated;

-- Combien de points et de photos sont déjà arrivés pour chaque sortie visible
-- (les règles de sécurité s'appliquent : chacun ne compte que ce qu'il voit)
create or replace function public.trip_counts()
returns table (trip_id uuid, n_points bigint, n_photos bigint)
language sql stable security invoker set search_path = public
as $$
  select t.id,
         (select count(*) from public.points p where p.trip_id = t.id),
         (select count(*) from public.photos f where f.trip_id = t.id)
    from public.trips t
$$;
revoke all on function public.trip_counts() from public, anon;
grant execute on function public.trip_counts() to authenticated;

-- ---------------------------------------------------------------------
-- 2. Réglages communs à tout le monde (modifiables par l'admin sur le site)
-- ---------------------------------------------------------------------
create table if not exists public.app_config (
  id              integer primary key default 1 check (id = 1),
  arret_max_kn    real not null default 0.5 check (arret_max_kn >= 0),
  peche_max_kn    real not null default 8 check (peche_max_kn > 0),
  latest_version  text,      -- ex. 0.4.0 : version de l'APK à installer
  android_url     text,      -- lien de téléchargement de l'APK Android
  ios_url         text,      -- lien pour l'iPhone (si un jour)
  update_message  text,      -- texte affiché dans l'appli avec le lien
  updated_at      timestamptz not null default now(),
  constraint seuils_coherents check (peche_max_kn > arret_max_kn)
);
insert into public.app_config (id) values (1) on conflict (id) do nothing;
alter table public.app_config enable row level security;

drop policy if exists app_config_select on public.app_config;
create policy app_config_select on public.app_config for select to anon, authenticated using (true);
drop policy if exists app_config_update on public.app_config;
create policy app_config_update on public.app_config for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
grant select on public.app_config to anon, authenticated;
grant update on public.app_config to authenticated;

-- ---------------------------------------------------------------------
-- 3. Carte des prises
-- ---------------------------------------------------------------------
-- Centre des zones pêchées de chaque sortie (pour la carte des prises) :
-- moyenne des positions pondérée par le temps passé en pêche ou à l'arrêt
-- (vitesse ≤ seuil pêche du réglage commun). Si la sortie n'a que de la route,
-- on prend le centre de toute la trace.
create or replace function public.trip_fishing_centers()
returns table (trip_id uuid, lat double precision, lon double precision, fishing_minutes double precision)
language sql stable security invoker set search_path = public
as $$
  with cfg as (
    select coalesce((select peche_max_kn from public.app_config where id = 1), 8) as peche_max
  ),
  seg as (
    select p.trip_id, p.lat, p.lon, p.ts, p.speed_kn,
           lag(p.lat) over w as plat, lag(p.lon) over w as plon,
           lag(p.ts) over w as pts, lag(p.speed_kn) over w as pspeed
      from public.points p
    window w as (partition by p.trip_id order by p.ts)
  ),
  weighted as (
    select trip_id,
           (lat + plat) / 2 as mlat,
           (lon + plon) / 2 as mlon,
           extract(epoch from (ts - pts)) as dt,
           case when speed_kn is not null and pspeed is not null then (speed_kn + pspeed) / 2
                else coalesce(speed_kn, pspeed) end as v
      from seg
     where pts is not null
  ),
  fishing as (
    select w.trip_id,
           sum(w.mlat * w.dt) / nullif(sum(w.dt), 0) as lat,
           sum(w.mlon * w.dt) / nullif(sum(w.dt), 0) as lon,
           sum(w.dt) / 60 as minutes
      from weighted w, cfg
     where w.dt > 0 and (w.v is null or w.v <= cfg.peche_max)
     group by w.trip_id
  ),
  whole as (
    select trip_id, avg(lat) as lat, avg(lon) as lon from public.points group by trip_id
  )
  select a.trip_id, coalesce(f.lat, a.lat), coalesce(f.lon, a.lon), coalesce(f.minutes, 0)
    from whole a left join fishing f using (trip_id)
$$;
revoke all on function public.trip_fishing_centers() from public, anon;
grant execute on function public.trip_fishing_centers() to authenticated;

select 'Mise à jour v0.3 OK' as resultat;
