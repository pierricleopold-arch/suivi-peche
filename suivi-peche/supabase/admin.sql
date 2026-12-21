-- =====================================================================
--  Compte administrateur : voit (en lecture) les données de TOUS les comptes.
--  À lancer dans le SQL Editor APRÈS avoir créé ton compte dans l'appli
--  ou sur le site. Remplace l'e-mail en bas si besoin.
-- =====================================================================
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.admins enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.admins where user_id = auth.uid()) $$;
grant execute on function public.is_admin() to authenticated;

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

-- Pour afficher sur le site à qui appartient chaque sortie
create or replace function public.user_emails() returns table (id uuid, email text)
language sql stable security definer set search_path = public
as $$ select u.id, u.email::text from auth.users u where public.is_admin() $$;
grant execute on function public.user_emails() to authenticated;

-- Ton compte devient administrateur :
insert into public.admins (user_id)
select id from auth.users where lower(email) = lower('pierric.leopold@gmail.com')
on conflict do nothing;

-- Vérification : doit afficher ton e-mail
select u.email from public.admins a join auth.users u on u.id = a.user_id;
