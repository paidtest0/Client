-- Instahub additive setup. Existing profiles, roles, videos, plans, payments,
-- subscriptions and video_sources tables are reused. Run once in Supabase SQL Editor.
create extension if not exists pgcrypto;

-- Add the separate download destination while keeping playback URLs private.
alter table public.video_sources add column if not exists download_url text;

create table if not exists public.ad_slots (
  slot_key text primary key,
  label text not null,
  ad_code text not null,
  is_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.telegram_sessions (
  telegram_user_id bigint primary key,
  chat_id bigint not null,
  step text not null,
  draft jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.ad_slots enable row level security;
alter table public.telegram_sessions enable row level security;

-- Role visibility: a user can read only their own roles; an admin can read all.
drop policy if exists "roles visible to self or admin" on public.user_roles;
drop policy if exists "user_roles_read_own" on public.user_roles;
drop policy if exists "user_roles_read_own_or_admin" on public.user_roles;
create policy "user_roles_read_own_or_admin" on public.user_roles
for select to authenticated using (user_id = auth.uid() or public.is_admin());

-- Public can read enabled ad code; only administrators can manage it.
drop policy if exists "ad slots public enabled read" on public.ad_slots;
drop policy if exists "ad slots admin manage" on public.ad_slots;
create policy "ad slots public enabled read" on public.ad_slots
for select to anon, authenticated using (is_enabled or public.is_admin());
create policy "ad slots admin manage" on public.ad_slots
for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Telegram sessions are Worker-only. No anon/authenticated policies are intentionally created.
revoke all on public.telegram_sessions from anon, authenticated;
grant all on public.telegram_sessions to service_role;

-- Ensure active categories / posts remain visible as catalogue metadata only.
-- video_sources must stay private; Worker uses the service role to check membership and return playable URLs.

-- Add common safe ad slot names as disabled blank rows so admins can configure them in the panel.
insert into public.ad_slots(slot_key,label,ad_code,is_enabled) values
('home_top','Home - top','',false),
('home_after_4','Home - after post row 1','',false),
('home_after_8','Home - after post row 2','',false),
('home_after_16','Home - after post row 4','',false),
('home_bottom','Home - bottom','',false),
('video_before','Video - before player','',false),
('video_after','Video - after player','',false),
('plans_top','Plans - top','',false),
('account_top','Account - top','',false),
('site_header','Header ad','',false),
('footer_bottom','Footer ad','',false),
('login_top','Login page top','',false)
on conflict(slot_key) do nothing;

-- Important: preserve your existing owner role. The owner should already have role='admin'.
-- If required, add it from SQL Editor using your known owner UUID.
