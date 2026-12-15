-- Announcements: tutor broadcasts to all students or selected students.
-- Additive only; does not touch existing tables or data.

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  tutor_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  body text not null,
  audience_student_ids uuid[] not null default '{}',
  valid_from timestamptz,
  valid_until timestamptz,
  created_at timestamptz not null default now(),
  check (char_length(title) between 1 and 200),
  check (char_length(body) between 1 and 5000),
  check (valid_until is null or valid_from is null or valid_until >= valid_from)
);

create index if not exists announcements_workspace_idx
  on public.announcements (workspace_id, created_at desc);

alter table public.announcements enable row level security;

drop policy if exists announcements_tutor_all on public.announcements;
create policy announcements_tutor_all on public.announcements
  for all
  using (tutor_id = auth.uid())
  with check (tutor_id = auth.uid());

drop policy if exists announcements_student_read on public.announcements;
create policy announcements_student_read on public.announcements
  for select
  using (
    exists (
      select 1 from public.students s
      where s.id = any (announcements.audience_student_ids)
        and s.auth_user_id = auth.uid()
    )
  );
