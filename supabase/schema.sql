-- Nesting AI job history.
-- Run this in the Supabase SQL Editor for the project:
-- sgufcaehtnaoxwdkjluc.supabase.co

create table if not exists public.nesting_jobs (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in ('completed', 'failed')),
  seconds integer not null check (seconds between 1 and 300),
  seed bigint not null check (seed between 0 and 4294967295),
  repeatable boolean not null default false,
  request jsonb not null,
  layout jsonb not null,
  report jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists nesting_jobs_user_created_idx
  on public.nesting_jobs (user_id, created_at desc);

alter table public.nesting_jobs enable row level security;

drop policy if exists "Users can read their own nesting jobs" on public.nesting_jobs;
create policy "Users can read their own nesting jobs"
  on public.nesting_jobs for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert their own nesting jobs" on public.nesting_jobs;
create policy "Users can insert their own nesting jobs"
  on public.nesting_jobs for insert
  to authenticated
  with check (auth.uid() = user_id);

-- No client-side update/delete policies are provided.
-- The backend verifies the Supabase access token and inserts records for that user.
