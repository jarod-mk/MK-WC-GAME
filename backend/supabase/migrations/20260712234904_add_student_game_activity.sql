create table if not exists public.student_game_activity (
  id uuid primary key default gen_random_uuid(),
  classroom_id text not null,
  student_id uuid not null references public.students(id) on delete cascade,
  game_type text not null check (game_type in ('mock', 'relations', 'syntax')),
  game_key text not null check (char_length(game_key) between 1 and 200),
  game_title text not null,
  status text not null default 'started' check (status in ('started', 'learning', 'completed')),
  score integer check (score between 0 and 100),
  last_exam_no integer,
  details jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (student_id, game_type, game_key)
);

create index if not exists student_game_activity_classroom_updated_idx
  on public.student_game_activity (classroom_id, updated_at desc);
create index if not exists student_game_activity_student_updated_idx
  on public.student_game_activity (student_id, updated_at desc);

alter table public.student_game_activity enable row level security;

-- 브라우저에서는 직접 접근하지 않고, 교사·학생 토큰을 검증하는 Edge Function만 사용한다.
revoke all on table public.student_game_activity from anon, authenticated;
grant all on table public.student_game_activity to service_role;
