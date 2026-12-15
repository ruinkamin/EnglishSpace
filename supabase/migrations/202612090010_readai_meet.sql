-- 010: migration 007 columns re-check (idempotent), per-student Google Meet link,
-- Read AI lesson reports import. Safe to apply on top of 005-008; no data is
-- deleted or recreated.

alter table public.students add column if not exists main_book_id uuid;
alter table public.students add column if not exists lessons_per_week int;
alter table public.students add column if not exists meeting_url text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'students_main_book_id_fkey'
  ) then
    alter table public.students
      add constraint students_main_book_id_fkey
      foreign key (main_book_id) references public.library_items(id) on delete set null;
  end if;
exception when others then null;
end $$;

create table if not exists public.lesson_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  tutor_id uuid not null,
  student_id uuid references public.students(id) on delete cascade,
  lesson_id uuid references public.lessons(id) on delete set null,
  source text not null default 'readai_import',
  transcript text not null,
  summary text,
  speaking_stats jsonb,
  created_at timestamptz not null default now()
);

create index if not exists lesson_reports_student_idx
  on public.lesson_reports (workspace_id, student_id, created_at desc);

alter table public.lesson_reports enable row level security;

drop policy if exists lesson_reports_tutor_all on public.lesson_reports;
create policy lesson_reports_tutor_all on public.lesson_reports
  for all using (
    workspace_id in (select id from public.workspaces where tutor_id = auth.uid())
  ) with check (
    workspace_id in (select id from public.workspaces where tutor_id = auth.uid())
  );

drop policy if exists lesson_reports_student_read on public.lesson_reports;
create policy lesson_reports_student_read on public.lesson_reports
  for select using (
    student_id in (select id from public.students where auth_user_id = auth.uid())
  );
