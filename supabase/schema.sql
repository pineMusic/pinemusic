-- ==================================================================
-- pineMusic — Supabase schema
-- Run this once in Supabase → SQL Editor → New query → Run.
-- ==================================================================

-- 1. Who is allowed to publish ------------------------------------
-- Add your own account's email here (see the bottom of this file).
-- No RLS policies are defined for this table, so it is only reachable
-- from the SQL editor / service role.
create table if not exists public.admin_emails (
  email text primary key,
  created_at timestamptz not null default now()
);

alter table public.admin_emails enable row level security;

-- Policies run with the caller's rights, so reading admin_emails from
-- inside a policy would be blocked by its own RLS. This helper is
-- security definer: it checks the signed-in email without exposing the
-- table.
-- Admin = email is on the allowlist AND this session completed a second
-- factor. Requiring aal2 here is what makes two-factor real: an aal1
-- password session gets no write access from the API, even with valid keys.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.admin_emails a
    where a.email = (auth.jwt() ->> 'email')
  )
  and coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2';
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- 1b. Site-wide options (stream sync, and future switches) ---------
create table if not exists public.site_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.site_settings enable row level security;

drop policy if exists "site settings are public" on public.site_settings;
create policy "site settings are public"
  on public.site_settings for select
  using (true);

drop policy if exists "admins manage site settings" on public.site_settings;
create policy "admins manage site settings"
  on public.site_settings for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select on public.site_settings to anon, authenticated;
grant insert, update, delete on public.site_settings to authenticated;

insert into public.site_settings (key, value)
values ('library', '{"song_sync": {}}'::jsonb)
on conflict (key) do nothing;

-- 2. Releases ------------------------------------------------------
create table if not exists public.releases (
  id text primary key,
  title text not null,
  artist text not null default 'pineMusic',
  type text not null default 'single' check (type in ('album', 'ep', 'single')),
  year int,
  released_on date,
  cover text not null default '',
  visual text not null default '',
  description text not null default '',
  tracks jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists releases_created_at_idx on public.releases (created_at desc);

-- Existing projects: adds the now-playing visual column (safe to re-run).
alter table public.releases add column if not exists visual text not null default '';

alter table public.releases enable row level security;

drop policy if exists "Releases are public" on public.releases;
create policy "Releases are public"
  on public.releases for select
  using (true);

drop policy if exists "Admins manage releases" on public.releases;
create policy "Admins manage releases"
  on public.releases for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 2b. Artist profiles ---------------------------------------------
-- Releases are matched to an artist by name; the id is the slug of the
-- name ("pineMusic" -> "pinemusic"). A profile only customises the page.
create table if not exists public.artists (
  id text primary key,
  name text not null,
  bio text not null default '',
  image text not null default '',
  banner text not null default '',
  banner_color text not null default '',
  links jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Existing projects: adds the page banner column (safe to re-run).
alter table public.artists add column if not exists banner text not null default '';
alter table public.artists add column if not exists banner_color text not null default '';

alter table public.artists enable row level security;

drop policy if exists "Artists are public" on public.artists;
create policy "Artists are public"
  on public.artists for select
  using (true);

drop policy if exists "Admins manage artists" on public.artists;
create policy "Admins manage artists"
  on public.artists for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 3. Stream counter ------------------------------------------------
-- One row per track. The counter is global: every visitor increments
-- the same row, so the number is shared and persisted.
create table if not exists public.stream_counts (
  release_id text not null,
  track_path text not null,
  plays bigint not null default 0 check (plays >= 0),
  updated_at timestamptz not null default now(),
  primary key (release_id, track_path)
);

create index if not exists stream_counts_release_idx on public.stream_counts (release_id);

alter table public.stream_counts enable row level security;

drop policy if exists "Stream totals are public" on public.stream_counts;
create policy "Stream totals are public"
  on public.stream_counts for select
  using (true);

-- Admins can correct or import counts from the Streams tab.
drop policy if exists "Admins manage streams" on public.stream_counts;
create policy "Admins manage streams"
  on public.stream_counts for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- 3a. Daily buckets ------------------------------------------------
-- One row per track per UTC day. The weekly figure is a rolling window
-- over these rows: today's plays are added and the day that falls out of
-- the window is dropped, so the number moves one day at a time.
create table if not exists public.stream_daily (
  release_id text not null,
  track_path text not null,
  day date not null default current_date,
  plays bigint not null default 0 check (plays >= 0),
  updated_at timestamptz not null default now(),
  primary key (release_id, track_path, day)
);

create index if not exists stream_daily_day_idx on public.stream_daily (day desc);

-- Existing projects: backfill is not possible, so daily buckets start
-- from the day this is run.
alter table public.stream_daily add column if not exists updated_at timestamptz not null default now();

alter table public.stream_daily enable row level security;

drop policy if exists "Daily streams are public" on public.stream_daily;
create policy "Daily streams are public"
  on public.stream_daily for select
  using (true);

drop policy if exists "Admins manage daily streams" on public.stream_daily;
create policy "Admins manage daily streams"
  on public.stream_daily for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Per-track rolling window: plays in the last 7 days (today included),
-- plus the first day ever recorded so the UI can wait for a full week.
create or replace view public.track_stream_week as
select release_id,
       track_path,
       sum(plays) filter (where day > current_date - 7)::bigint as week_plays,
       min(day) as first_day
from public.stream_daily
 group by release_id, track_path;

grant select on public.track_stream_week to anon, authenticated;

-- The only way to write a stream: this atomic upsert. It is callable by
-- anonymous visitors, but it cannot be used to read or reset anything.
create or replace function public.increment_stream(p_release text, p_track text)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  new_total bigint;
begin
  if coalesce(length(p_release), 0) = 0
     or coalesce(length(p_track), 0) = 0
     or length(p_release) > 120
     or length(p_track) > 500 then
    raise exception 'invalid stream target';
  end if;

  insert into public.stream_counts (release_id, track_path, plays)
  values (p_release, p_track, 1)
  on conflict (release_id, track_path) do update
    set plays = public.stream_counts.plays + 1,
        updated_at = now()
  returning plays into new_total;

  -- Same play, also counted in today's bucket for the rolling week.
  insert into public.stream_daily (release_id, track_path, day, plays)
  values (p_release, p_track, current_date, 1)
  on conflict (release_id, track_path, day) do update
    set plays = public.stream_daily.plays + 1,
        updated_at = now();

  return new_total;
end;
$$;

revoke all on function public.increment_stream(text, text) from public;
grant execute on function public.increment_stream(text, text) to anon, authenticated;

-- Handy aggregate for reports / future pages.
create or replace view public.release_stream_totals as
select release_id, sum(plays)::bigint as plays
from public.stream_counts
group by release_id;

grant select on public.release_stream_totals to anon, authenticated;

-- 3b. Table privileges --------------------------------------------
-- Row level security decides which rows a role may touch, but the role
-- still needs the table privilege underneath. The dashboard editor adds
-- these automatically; running the script through the Management API
-- does not, so they are spelled out here.
grant select on public.releases, public.artists, public.stream_counts, public.stream_daily
  to anon, authenticated;
grant insert, update, delete on public.releases, public.artists, public.stream_counts, public.stream_daily
  to authenticated;

-- ==================================================================
-- 4. Allow your account
-- Replace the email with the one you created in Authentication, then
-- run just this statement:
-- ==================================================================
-- insert into public.admin_emails (email)
-- values ('you@example.com')
-- on conflict (email) do nothing;

-- 7. Verified artists, genres, playlists ----------------------------
-- Verified badge shown under an artist's name.
alter table public.artists add column if not exists verified boolean not null default false;

-- Genres (the master account adds these).
create table if not exists public.genres (
  id text primary key,
  name text not null unique,
  created_at timestamptz not null default now()
);

alter table public.genres enable row level security;

drop policy if exists "Genres are public" on public.genres;
create policy "Genres are public"
  on public.genres for select
  using (true);

drop policy if exists "Admins manage genres" on public.genres;
create policy "Admins manage genres"
  on public.genres for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

grant select on public.genres to anon, authenticated;
grant insert, update, delete on public.genres to authenticated;

-- Album-level genre ids; per-track genres live in tracks jsonb.
alter table public.releases add column if not exists genres jsonb not null default '[]'::jsonb;

-- Listeners: accounts that only exist to build playlists. Every row is
-- owned by one account and no other account can read or change it.
create table if not exists public.playlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  is_public boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.playlists add column if not exists is_public boolean not null default false;

create index if not exists playlists_user_idx on public.playlists (user_id);

alter table public.playlists enable row level security;

drop policy if exists "Owners manage their playlists" on public.playlists;
create policy "Owners manage their playlists"
  on public.playlists for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select, insert, update, delete on public.playlists to authenticated;

create table if not exists public.playlist_tracks (
  id uuid primary key default gen_random_uuid(),
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  position int not null default 0,
  release_id text,
  track_path text not null,
  title text not null,
  artist text not null default '',
  cover text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists playlist_tracks_playlist_idx on public.playlist_tracks (playlist_id, position);

alter table public.playlist_tracks enable row level security;

drop policy if exists "Owners manage playlist tracks" on public.playlist_tracks;
create policy "Owners manage playlist tracks"
  on public.playlist_tracks for all to authenticated
  using (exists (select 1 from public.playlists p where p.id = playlist_id and p.user_id = auth.uid()))
  with check (exists (select 1 from public.playlists p where p.id = playlist_id and p.user_id = auth.uid()));

grant select, insert, update, delete on public.playlist_tracks to authenticated;

-- Public listener profiles -----------------------------------------
-- One username per account. The username is the only public identity a
-- listener has; their email stays private in auth.users.
create table if not exists public.profiles (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  username text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles add constraint profiles_username_format
  check (username ~ '^[A-Za-z0-9_]{4,19}$');

-- Case-insensitive: one account per username, whatever the capitals.
create unique index if not exists profiles_username_lower_idx on public.profiles (lower(username));

alter table public.profiles enable row level security;

drop policy if exists "Profiles are public" on public.profiles;
create policy "Profiles are public"
  on public.profiles for select to anon, authenticated using (true);

drop policy if exists "Owners create their profile" on public.profiles;
create policy "Owners create their profile"
  on public.profiles for insert to authenticated with check (user_id = auth.uid());

drop policy if exists "Owners rename their profile" on public.profiles;
create policy "Owners rename their profile"
  on public.profiles for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select on public.profiles to anon, authenticated;
grant insert, update on public.profiles to authenticated;

-- Public playlists: readable by anyone, still owned by one account.
drop policy if exists "Public playlists are readable" on public.playlists;
create policy "Public playlists are readable"
  on public.playlists for select to anon, authenticated using (is_public);

drop policy if exists "Public playlist tracks are readable" on public.playlist_tracks;
create policy "Public playlist tracks are readable"
  on public.playlist_tracks for select to anon, authenticated
  using (exists (select 1 from public.playlists p where p.id = playlist_id and p.is_public));

grant select on public.playlists to anon;
grant select on public.playlist_tracks to anon;

-- The site's own artist page belongs to the master login.
insert into public.artists (id, name, verified)
values ('pinemusic', 'pineMusic', true)
on conflict (id) do update set verified = true;
