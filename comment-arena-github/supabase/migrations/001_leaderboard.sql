create extension if not exists pgcrypto;

create table if not exists public.leaderboard_entries (
  id uuid primary key default gen_random_uuid(),
  handle text not null unique check (char_length(trim(handle)) between 2 and 32),
  wins integer not null default 0 check (wins >= 0),
  last_episode integer check (last_episode is null or last_episode > 0),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_leaderboard_rank
  on public.leaderboard_entries (wins desc, updated_at desc, handle asc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_leaderboard_updated_at on public.leaderboard_entries;
create trigger trg_leaderboard_updated_at
  before update on public.leaderboard_entries
  for each row execute function public.set_updated_at();

alter table public.leaderboard_entries enable row level security;

drop policy if exists "Public read leaderboard" on public.leaderboard_entries;
create policy "Public read leaderboard"
  on public.leaderboard_entries
  for select
  to anon, authenticated
  using (true);

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'leaderboard_entries'
  ) then
    alter publication supabase_realtime add table public.leaderboard_entries;
  end if;
end;
$$;
