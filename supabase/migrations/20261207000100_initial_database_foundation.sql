-- Fitness Arena: Initial database foundation
-- Migration 0001

-- 1. User profiles
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Standard workout submissions
create table public.workout_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  client_session_id uuid not null,
  exercise text not null default 'push_up'
    check (exercise = 'push_up'),
  reps integer not null check (reps > 0 and reps <= 100000),
  duration_seconds integer not null
    check (duration_seconds > 0 and duration_seconds <= 86400),
  started_at timestamptz not null,
  completed_at timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'rejected')),
  rejection_reason text,
  created_at timestamptz not null default now(),

  constraint valid_workout_time
    check (completed_at >= started_at),

  constraint unique_user_session
    unique (user_id, client_session_id)
);

-- 3. Indexes
create index workout_submissions_user_created_idx
  on public.workout_submissions (user_id, created_at desc);

create index workout_submissions_status_idx
  on public.workout_submissions (status);

-- 4. Enable Row Level Security
alter table public.profiles enable row level security;
alter table public.workout_submissions enable row level security;

-- 5. Users can read only their own profile
create policy "Users can read own profile"
on public.profiles
for select
to authenticated
using ((select auth.uid()) = id);

-- 6. Users can read only their own submissions
create policy "Users can read own submissions"
on public.workout_submissions
for select
to authenticated
using ((select auth.uid()) = user_id);

-- 7. Users can submit pending workouts only
create policy "Users can submit pending workouts"
on public.workout_submissions
for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and status = 'pending'
);

-- No client update/delete policies are created.
-- Server-side validation and acceptance will be added later.
