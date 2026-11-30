-- Haven cloud schema for Supabase (Postgres). Run once in the Supabase SQL editor.
-- The Pi (cloud.py, service key) writes; signed-in members of a home read their home's
-- data and can send it commands (hush, unhush, privacy, reref). See README.md.

create extension if not exists pgcrypto;

create table if not exists public.homes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.home_members (
  home_id uuid not null references public.homes on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  role text not null default 'member',
  primary key (home_id, user_id)
);

-- people allowed into a home: whoever signs in with one of these emails becomes a member
-- (setup_cloud.command adds yours; add more with: insert into home_invites values ('<email>', '<home id>');)
create table if not exists public.home_invites (
  email text primary key,
  home_id uuid not null references public.homes on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.haven_accept_invites() returns trigger
  language plpgsql security definer set search_path = public as
$$
begin
  if tg_table_name = 'users' then             -- someone signed up: join the homes they were invited to
    insert into public.home_members (home_id, user_id)
      select i.home_id, new.id from public.home_invites i where lower(i.email) = lower(new.email)
      on conflict do nothing;
  else                                        -- an invite for someone who already has an account
    insert into public.home_members (home_id, user_id)
      select new.home_id, u.id from auth.users u where lower(u.email) = lower(new.email)
      on conflict do nothing;
  end if;
  return new;
end
$$;

drop trigger if exists haven_accept_invites on auth.users;
create trigger haven_accept_invites after insert on auth.users
  for each row execute function public.haven_accept_invites();
drop trigger if exists haven_accept_invites on public.home_invites;
create trigger haven_accept_invites after insert on public.home_invites
  for each row execute function public.haven_accept_invites();

-- every device's readings, about one row per device every 10 s (READINGS_EVERY_S)
create table if not exists public.readings (
  id bigserial primary key,
  home_id uuid not null references public.homes on delete cascade,
  device_id text not null,
  room_id text,
  ts timestamptz not null,
  metrics jsonb not null                  -- co, ch4_ratio, co2, voc, nox, pm25, temp, rh, co_exposure, ...
);
create index if not exists readings_home_device_ts on public.readings (home_id, device_id, ts desc);
create index if not exists readings_home_room_ts on public.readings (home_id, room_id, ts);

-- latest dashboard state per room (the hub's /api/state room JSON), replaced every 2 s
create table if not exists public.room_state (
  home_id uuid not null references public.homes on delete cascade,
  room_id text not null,
  updated_at timestamptz not null,
  state jsonb not null,
  primary key (home_id, room_id)
);

-- latest overall verdict and device list (the hub's /api/state overall + /api/devices)
create table if not exists public.hub_state (
  home_id uuid primary key references public.homes on delete cascade,
  updated_at timestamptz not null,
  overall jsonb not null,
  devices jsonb not null
);

-- level changes, plume start/clear, hush, privacy; the notify function alerts phones from these
create table if not exists public.events (
  id bigserial primary key,
  home_id uuid not null references public.homes on delete cascade,
  ts timestamptz not null,
  kind text not null,
  room_id text,
  data jsonb not null default '{}'
);
create index if not exists events_home_ts on public.events (home_id, ts desc);

-- phone -> hub requests; the Pi polls pending ones every 2 s and refuses any older than 2 min
create table if not exists public.commands (
  id bigserial primary key,
  home_id uuid not null references public.homes on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users,
  kind text not null check (kind in ('hush', 'unhush', 'privacy', 'reref', 'selftest', 'rename', 'emergency')),
  target text not null,                  -- room id (hush/unhush) or device id (privacy/reref)
  args jsonb not null default '{}',      -- privacy: {"on": true|false}
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  result jsonb,
  done_at timestamptz
);
create index if not exists commands_pending on public.commands (home_id, status, id);

-- Web Push subscriptions of members' phones
create table if not exists public.push_subscriptions (
  id bigserial primary key,
  home_id uuid not null references public.homes on delete cascade,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- access rules
create or replace function public.is_member(h uuid) returns boolean
  language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.home_members where home_id = h and user_id = auth.uid()) $$;

alter table public.homes enable row level security;
alter table public.home_members enable row level security;
alter table public.home_invites enable row level security;   -- no policies: only the setup script/admin
alter table public.readings enable row level security;
alter table public.room_state enable row level security;
alter table public.hub_state enable row level security;
alter table public.events enable row level security;
alter table public.commands enable row level security;
alter table public.push_subscriptions enable row level security;

drop policy if exists "members read" on public.homes;
create policy "members read" on public.homes for select using (public.is_member(id));
drop policy if exists "own memberships" on public.home_members;
create policy "own memberships" on public.home_members for select using (user_id = auth.uid());

drop policy if exists "members read" on public.readings;
create policy "members read" on public.readings for select using (public.is_member(home_id));
drop policy if exists "members read" on public.room_state;
create policy "members read" on public.room_state for select using (public.is_member(home_id));
drop policy if exists "members read" on public.hub_state;
create policy "members read" on public.hub_state for select using (public.is_member(home_id));
drop policy if exists "members read" on public.events;
create policy "members read" on public.events for select using (public.is_member(home_id));

drop policy if exists "members read" on public.commands;
create policy "members read" on public.commands for select using (public.is_member(home_id));
drop policy if exists "members send" on public.commands;
create policy "members send" on public.commands for insert
  with check (public.is_member(home_id) and created_by = auth.uid() and status = 'pending'
              and result is null and done_at is null);

drop policy if exists "own subscriptions" on public.push_subscriptions;
create policy "own subscriptions" on public.push_subscriptions for all
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_member(home_id));

-- Live updates for the phone app
do $$ begin
  begin alter publication supabase_realtime add table public.room_state; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.hub_state; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.events; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.commands; exception when duplicate_object then null; end;
end $$;

-- Optional: keep 90 days of readings (needs the pg_cron extension: Database > Extensions)
-- select cron.schedule('haven-trim-readings', '17 3 * * *',
--   $$ delete from public.readings where ts < now() - interval '90 days' $$);

-- ---------------------------------------------------------------- added 2026-11-23 (phone app redesign)
-- Safe to run again on an existing project.
-- Phone commands for birds and emergencies
alter table public.commands drop constraint if exists commands_kind_check;
alter table public.commands add constraint commands_kind_check
  check (kind in ('hush', 'unhush', 'privacy', 'reref', 'selftest', 'rename', 'emergency'));
create index if not exists readings_home_room_ts on public.readings (home_id, room_id, ts);

-- One metric in one room, bucketed for the phone's charts (the row-level security on readings applies)
create or replace function public.haven_history(h uuid, room text, metric text, since timestamptz,
                                                until timestamptz, buckets int default 180)
returns table (bucket int, avg_v double precision, max_v double precision, n int)
language sql stable security invoker set search_path = public as $$
  select (width_bucket(extract(epoch from r.ts), extract(epoch from since), extract(epoch from until) + 0.001, buckets) - 1)::int,
         avg((r.metrics ->> metric)::float8), max((r.metrics ->> metric)::float8), count(*)::int
  from public.readings r
  where r.home_id = h and r.room_id = room and r.ts >= since and r.ts <= until
    and jsonb_typeof(r.metrics -> metric) = 'number'
  group by 1 order by 1
$$;
grant execute on function public.haven_history(uuid, text, text, timestamptz, timestamptz, int) to authenticated;

-- ---------------------------------------------------------------- added 2026-11-30 (pair a phone by QR)
-- Safe to run again. A phone joins a home without an email or password: the hub's screen shows a
-- one-time code (and a QR with it); the phone signs in anonymously (Authentication > Sign In /
-- Providers > allow anonymous sign-ins) and calls haven_pair(code). Seeing the hub's screen is the
-- proof of access. Only a SHA-256 of each code is stored, so this table cannot be used to pair.
create table if not exists public.home_pair_codes (
  code_hash text primary key,
  home_id uuid not null references public.homes on delete cascade,
  expires_at timestamptz not null default now() + interval '10 minutes',
  used_at timestamptz,
  used_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now()
);
alter table public.home_pair_codes enable row level security;   -- no policies: the hub (service key) and haven_pair() only
-- The expiry is set by the database clock, not the hub's: a Pi whose clock is wrong (no internet
-- since boot) would otherwise make codes that are already expired, or last for days
alter table public.home_pair_codes alter column expires_at set default now() + interval '10 minutes';

-- Codes are typed as shown ("ABCD-EFGH") or come from the QR; spaces, dashes and case do not matter
create or replace function public.haven_pair(code text) returns uuid
  language plpgsql security definer set search_path = public, extensions as
$$
declare
  h uuid;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  update public.home_pair_codes
     set used_at = now(), used_by = auth.uid()
   where code_hash = encode(digest(upper(regexp_replace(coalesce(code, ''), '[^A-Za-z0-9]', '', 'g')), 'sha256'), 'hex')
     and used_at is null and expires_at > now()
  returning home_id into h;
  if h is null then
    raise exception 'This code is not valid any more. Show a new one on the hub: Settings > Household > Add a phone.';
  end if;
  insert into public.home_members (home_id, user_id, role) values (h, auth.uid(), 'phone')
    on conflict do nothing;
  return h;
end
$$;
revoke all on function public.haven_pair(text) from public;
grant execute on function public.haven_pair(text) to authenticated;

-- A phone can leave its home (Settings > Remove this phone)
drop policy if exists "leave home" on public.home_members;
create policy "leave home" on public.home_members for delete using (user_id = auth.uid());
