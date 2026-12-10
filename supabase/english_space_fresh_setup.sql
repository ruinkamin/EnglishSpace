-- English Space: fresh, dedicated Supabase project only.
-- Run this entire file once in the SQL Editor. Do not select individual sections.
-- All four migrations run in one transaction; 004 immediately follows 003.
-- Existing users are not backfilled. Never use this file to upgrade a populated project.
-- SQL Editor execution does not register Supabase CLI migration history.

begin;

do $preflight$
begin
  if exists (select 1 from auth.users) then
    raise exception 'Setup aborted: auth.users is not empty. Existing users require a reviewed migration plan.';
  end if;
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
  ) then
    raise exception 'Setup aborted: public schema contains existing relations. Use a fresh, dedicated project.';
  end if;
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not exists (
        select 1 from pg_depend d
        where d.classid = 'pg_proc'::regclass and d.objid = p.oid
          and d.refclassid = 'pg_extension'::regclass and d.deptype = 'e'
      )
  ) then
    raise exception 'Setup aborted: public schema contains existing non-extension functions.';
  end if;
  if exists (select 1 from pg_namespace where nspname = 'private') then
    raise exception 'Setup aborted: schema private already exists and its permissions must not be changed.';
  end if;
  if exists (select 1 from storage.buckets where id = 'workspace-files' or name = 'workspace-files') then
    raise exception 'Setup aborted: the workspace-files bucket already exists.';
  end if;
  if exists (
    select 1 from pg_trigger
    where tgrelid = 'auth.users'::regclass and not tgisinternal
  ) then
    raise exception 'Setup aborted: auth.users already has user-defined triggers.';
  end if;
end;
$preflight$;

-- BEGIN 202612090001_initial_schema.sql

create extension if not exists pgcrypto with schema extensions;
create extension if not exists btree_gist;

revoke create on schema public from public, anon, authenticated;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  preferred_language text not null default 'en',
  created_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  created_by uuid not null references auth.users(id) on delete restrict,
  timezone text not null default 'Europe/Moscow',
  currency text not null default 'RUB' check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now()
);

create table public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('tutor', 'student', 'parent')),
  created_at timestamptz not null default now(),
  unique (workspace_id, user_id),
  unique (workspace_id, id)
);

create table public.students (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  auth_user_id uuid references auth.users(id) on delete set null,
  student_code text not null,
  full_name text not null check (length(trim(full_name)) between 1 and 160),
  email text,
  english_level text not null default 'A1'
    check (english_level in ('Pre-A1', 'A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  learning_goals text not null default '',
  ai_enabled boolean not null default false,
  status text not null default 'active'
    check (status in ('active', 'archived', 'inactive')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, student_code),
  unique (workspace_id, auth_user_id),
  unique (id, workspace_id)
);

create table public.student_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  redeemed_at timestamptz,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.parent_student_links (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  parent_user_id uuid not null references auth.users(id) on delete cascade,
  student_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (parent_user_id, student_id),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.student_private_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  author_id uuid not null references auth.users(id),
  body text not null check (length(trim(body)) > 0),
  created_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.availability (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  starts_at time not null,
  ends_at time not null,
  lesson_minutes smallint not null default 60 check (lesson_minutes between 15 and 240),
  break_minutes smallint not null default 0 check (break_minutes between 0 and 120),
  is_enabled boolean not null default true,
  check (ends_at > starts_at),
  unique (workspace_id, weekday, starts_at)
);

create table public.blocked_periods (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null default '',
  recurrence_rule text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table public.lessons (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'confirmed'
    check (status in ('confirmed', 'completed', 'cancelled', 'rescheduled')),
  topic text not null default '',
  meeting_url text,
  interactive_board_url text,
  google_event_id text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  unique (id, workspace_id),
  unique (id, workspace_id, student_id),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.lesson_private_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lesson_id uuid not null,
  author_id uuid not null references auth.users(id),
  body text not null,
  created_at timestamptz not null default now(),
  foreign key (lesson_id, workspace_id)
    references public.lessons(id, workspace_id) on delete cascade
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  student_message text not null default '',
  tutor_message text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

alter table public.lessons
  add column booking_id uuid unique references public.bookings(id) on delete set null;

create table public.cancellation_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lesson_id uuid not null,
  student_id uuid not null,
  reason text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  foreign key (lesson_id, workspace_id, student_id)
    references public.lessons(id, workspace_id, student_id) on delete cascade
);

create table public.attendance (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lesson_id uuid not null unique,
  student_id uuid not null,
  status text not null check (status in ('attended', 'missed', 'cancelled_in_advance', 'rescheduled', 'absent')),
  note text not null default '',
  marked_by uuid not null references auth.users(id),
  marked_at timestamptz not null default now(),
  foreign key (lesson_id, workspace_id, student_id)
    references public.lessons(id, workspace_id, student_id) on delete cascade,
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  amount numeric(12, 2) not null check (amount > 0),
  currency text not null default 'RUB' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'rejected', 'refunded')),
  description text not null default '',
  paid_at timestamptz,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.payment_confirmations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  amount numeric(12, 2) not null check (amount > 0),
  details text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'rejected')),
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.homework (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  title text not null check (length(trim(title)) between 1 and 180),
  instructions text not null default '',
  due_at timestamptz,
  status text not null default 'assigned'
    check (status in ('assigned', 'submitted', 'reviewed', 'returned')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace_id),
  unique (id, workspace_id, student_id),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.homework_submissions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  homework_id uuid not null,
  student_id uuid not null,
  answer_text text not null default '',
  attachment_path text,
  feedback text not null default '',
  status text not null default 'submitted'
    check (status in ('submitted', 'reviewed', 'returned')),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  foreign key (homework_id, workspace_id, student_id)
    references public.homework(id, workspace_id, student_id) on delete cascade,
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.vocabulary (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  term text not null check (length(trim(term)) between 1 and 120),
  translation text not null default '',
  transcription text not null default '',
  example text not null default '',
  category text not null default '',
  learned boolean not null default false,
  approved_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade,
  unique (student_id, term)
);

create table public.library_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  parent_id uuid,
  title text not null check (length(trim(title)) between 1 and 180),
  item_type text not null check (item_type in ('folder', 'file')),
  storage_path text,
  mime_type text,
  file_size bigint check (file_size is null or file_size >= 0),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (workspace_id, storage_path),
  unique (id, workspace_id),
  foreign key (parent_id, workspace_id)
    references public.library_items(id, workspace_id) on delete cascade
);

create table public.library_assignments (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  library_item_id uuid not null,
  student_id uuid not null,
  assigned_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  primary key (library_item_id, student_id),
  foreign key (library_item_id, workspace_id)
    references public.library_items(id, workspace_id) on delete cascade,
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create table public.monthly_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  report_month date not null,
  title text not null,
  body text not null default '',
  status text not null default 'draft' check (status in ('draft', 'published')),
  created_by uuid not null references auth.users(id),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade,
  unique (student_id, report_month)
);

create table public.ai_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  lesson_id uuid,
  report_type text not null check (report_type in ('homework_check', 'lesson_analysis')),
  content jsonb not null default '{}'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'approved', 'rejected')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade,
  foreign key (lesson_id, workspace_id)
    references public.lessons(id, workspace_id) on delete cascade
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  sender_id uuid not null references auth.users(id),
  recipient_id uuid not null references auth.users(id),
  subject text not null default '',
  body text not null check (length(trim(body)) > 0),
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.message_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null,
  body text not null,
  category text not null default 'custom',
  updated_at timestamptz not null default now(),
  unique (workspace_id, title)
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  body text not null default '',
  kind text not null default 'general',
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.workspace_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  lesson_minutes smallint not null default 60 check (lesson_minutes between 15 and 240),
  price_per_lesson numeric(12, 2) not null default 0 check (price_per_lesson >= 0),
  currency text not null default 'RUB' check (currency ~ '^[A-Z]{3}$'),
  ai_enabled boolean not null default false,
  google_calendar_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create or replace function public.emit_workspace_notification(
  target_workspace uuid,
  target_recipient uuid,
  notification_title text,
  notification_body text,
  notification_kind text
)
returns void language sql security definer
set search_path = public, pg_temp
as $$
  insert into public.notifications (workspace_id, recipient_id, title, body, kind)
  select target_workspace, target_recipient, notification_title, notification_body, notification_kind
  where target_recipient is not null
    and exists (
      select 1 from public.workspace_members
      where workspace_id = target_workspace and user_id = target_recipient
    );
$$;

revoke all on function public.emit_workspace_notification(uuid, uuid, text, text, text) from public;

create or replace function public.notify_booking_change()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  tutor_id uuid;
  student_user_id uuid;
begin
  select user_id into tutor_id from public.workspace_members
  where workspace_id = new.workspace_id and role = 'tutor' limit 1;
  select auth_user_id into student_user_id from public.students
  where id = new.student_id and workspace_id = new.workspace_id;

  if tg_op = 'INSERT' then
    perform public.emit_workspace_notification(
      new.workspace_id, tutor_id, 'Новый запрос на занятие',
      'Ученик отправил запрос на бронирование времени.', 'booking'
    );
  elsif new.status is distinct from old.status then
    perform public.emit_workspace_notification(
      new.workspace_id, student_user_id, 'Обновлён статус записи',
      case new.status
        when 'approved' then 'Преподаватель подтвердил занятие.'
        when 'rejected' then 'Преподаватель отклонил запрос на занятие.'
        when 'cancelled' then 'Занятие отменено.'
        else 'Статус занятия изменён.'
      end,
      'booking'
    );
  end if;
  return new;
end;
$$;

create trigger bookings_notify
  after insert or update of status on public.bookings
  for each row execute function public.notify_booking_change();

create or replace function public.notify_homework_change()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  tutor_id uuid;
  student_user_id uuid;
begin
  select auth_user_id into student_user_id from public.students
  where id = new.student_id and workspace_id = new.workspace_id;
  select user_id into tutor_id from public.workspace_members
  where workspace_id = new.workspace_id and role = 'tutor' limit 1;

  if tg_op = 'INSERT' then
    perform public.emit_workspace_notification(
      new.workspace_id, student_user_id, 'Новое домашнее задание',
      new.title, 'homework'
    );
  elsif new.status is distinct from old.status and new.status = 'submitted' then
    perform public.emit_workspace_notification(
      new.workspace_id, tutor_id, 'Домашнее задание отправлено',
      'Ученик отправил ответ на задание.', 'homework'
    );
  end if;
  return new;
end;
$$;

create trigger homework_notify
  after insert or update of status on public.homework
  for each row execute function public.notify_homework_change();

create or replace function public.notify_homework_review()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  student_user_id uuid;
begin
  if new.status = 'reviewed' and old.status is distinct from new.status then
    select auth_user_id into student_user_id from public.students
    where id = new.student_id and workspace_id = new.workspace_id;
    perform public.emit_workspace_notification(
      new.workspace_id, student_user_id, 'Домашнее задание проверено',
      'Преподаватель оставил комментарий к вашему ответу.', 'homework'
    );
  end if;
  return new;
end;
$$;

create trigger homework_submissions_notify
  after update of status on public.homework_submissions
  for each row execute function public.notify_homework_review();

create or replace function public.notify_payment_change()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  tutor_id uuid;
  student_user_id uuid;
begin
  select auth_user_id into student_user_id from public.students
  where id = new.student_id and workspace_id = new.workspace_id;
  select user_id into tutor_id from public.workspace_members
  where workspace_id = new.workspace_id and role = 'tutor' limit 1;

  if tg_table_name = 'payment_confirmations' and tg_op = 'INSERT' then
    perform public.emit_workspace_notification(
      new.workspace_id, tutor_id, 'Подтверждение оплаты',
      'Ученик отправил информацию об оплате.', 'payment'
    );
  elsif tg_table_name = 'payment_confirmations' and new.status is distinct from old.status then
    perform public.emit_workspace_notification(
      new.workspace_id, student_user_id, 'Оплата проверена',
      case new.status when 'confirmed' then 'Преподаватель подтвердил оплату.'
        else 'Преподаватель отклонил подтверждение оплаты.' end,
      'payment'
    );
  elsif tg_table_name = 'payments' and tg_op = 'INSERT' then
    perform public.emit_workspace_notification(
      new.workspace_id, student_user_id, 'Обновлена информация об оплате',
      'Преподаватель добавил запись об оплате.', 'payment'
    );
  end if;
  return new;
end;
$$;

create trigger payment_confirmations_notify
  after insert or update of status on public.payment_confirmations
  for each row execute function public.notify_payment_change();
create trigger payments_notify
  after insert on public.payments
  for each row execute function public.notify_payment_change();

create or replace function public.notify_published_report()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  student_user_id uuid;
begin
  if new.status = 'published' and old.status is distinct from new.status then
    select auth_user_id into student_user_id from public.students
    where id = new.student_id and workspace_id = new.workspace_id;
    perform public.emit_workspace_notification(
      new.workspace_id, student_user_id, 'Опубликован отчёт о прогрессе',
      new.title, 'report'
    );
  end if;
  return new;
end;
$$;

create trigger monthly_reports_notify
  after update of status on public.monthly_reports
  for each row execute function public.notify_published_report();

create or replace function public.notify_new_message()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform public.emit_workspace_notification(
    new.workspace_id, new.recipient_id, 'Новое сообщение',
    coalesce(nullif(new.subject, ''), 'Вам пришло новое сообщение.'),
    'message'
  );
  return new;
end;
$$;

create trigger messages_notify
  after insert on public.messages
  for each row execute function public.notify_new_message();

create index students_workspace_status_idx on public.students(workspace_id, status);
create index lessons_workspace_start_idx on public.lessons(workspace_id, starts_at);
create index bookings_workspace_status_start_idx on public.bookings(workspace_id, status, starts_at);
create index homework_workspace_due_idx on public.homework(workspace_id, due_at);
create index payments_workspace_created_idx on public.payments(workspace_id, created_at desc);
create index notifications_recipient_created_idx on public.notifications(recipient_id, created_at desc);
create index reports_student_month_idx on public.monthly_reports(student_id, report_month desc);

create or replace function public.is_workspace_member(target_workspace uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.workspace_members
    where workspace_id = target_workspace and user_id = auth.uid()
  );
$$;

create or replace function public.is_workspace_tutor(target_workspace uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.workspace_members
    where workspace_id = target_workspace and user_id = auth.uid() and role = 'tutor'
  );
$$;

create or replace function public.is_student_for(target_student uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.students
    where id = target_student and auth_user_id = auth.uid()
  );
$$;

create or replace function public.is_parent_of(target_student uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.parent_student_links
    where student_id = target_student and parent_user_id = auth.uid()
  );
$$;

revoke all on function public.is_workspace_member(uuid) from public;
revoke all on function public.is_workspace_tutor(uuid) from public;
revoke all on function public.is_student_for(uuid) from public;
revoke all on function public.is_parent_of(uuid) from public;
grant execute on function public.is_workspace_member(uuid) to authenticated;
grant execute on function public.is_workspace_tutor(uuid) to authenticated;
grant execute on function public.is_student_for(uuid) to authenticated;
grant execute on function public.is_parent_of(uuid) to authenticated;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  selected_role text := coalesce(new.raw_user_meta_data ->> 'role', 'tutor');
  selected_name text := coalesce(new.raw_user_meta_data ->> 'full_name', '');
  new_workspace_id uuid;
  invite public.student_invites%rowtype;
  invite_code text := new.raw_user_meta_data ->> 'invite_code';
begin
  insert into public.profiles (id, full_name)
  values (new.id, selected_name);

  if selected_role = 'student' then
    if invite_code is null or length(invite_code) < 20 then
      raise exception 'A valid student invitation code is required';
    end if;

    select * into invite
    from public.student_invites
    where token_hash = encode(digest(invite_code, 'sha256'), 'hex')
      and redeemed_at is null
      and expires_at > now()
    for update;

    if not found then
      raise exception 'The student invitation is invalid or expired';
    end if;

    if exists (
      select 1 from public.students
      where id = invite.student_id and workspace_id = invite.workspace_id
        and email is not null
        and (new.email is null or lower(email) <> lower(new.email))
    ) then
      raise exception 'The student invitation does not match this email address';
    end if;

    update public.students
    set auth_user_id = new.id,
        email = coalesce(new.email, email),
        full_name = case when selected_name = '' then full_name else selected_name end,
        updated_at = now()
    where id = invite.student_id and workspace_id = invite.workspace_id
      and auth_user_id is null;

    if not found then
      raise exception 'The student invitation has already been used';
    end if;

    insert into public.workspace_members (workspace_id, user_id, role)
    values (invite.workspace_id, new.id, 'student');

    update public.student_invites set redeemed_at = now() where id = invite.id;

    perform public.emit_workspace_notification(
      invite.workspace_id,
      (select user_id from public.workspace_members
       where workspace_id = invite.workspace_id and role = 'tutor' limit 1),
      'Ученик присоединился',
      selected_name || ' создал аккаунт по приглашению.',
      'student'
    );
  elsif selected_role = 'tutor' then
    insert into public.workspaces (name, created_by)
    values (
      coalesce(nullif(trim(new.raw_user_meta_data ->> 'workspace_name'), ''), 'Моё пространство'),
      new.id
    )
    returning id into new_workspace_id;

    insert into public.workspace_members (workspace_id, user_id, role)
    values (new_workspace_id, new.id, 'tutor');

    insert into public.workspace_settings (workspace_id) values (new_workspace_id);
  else
    raise exception 'Unsupported account role';
  end if;

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.prevent_calendar_overlap()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtext(new.workspace_id::text));

  if tg_table_name = 'lessons' and new.status = 'confirmed' then
    if exists (
      select 1 from public.lessons l
      where l.workspace_id = new.workspace_id and l.id <> new.id
        and l.status = 'confirmed'
        and l.starts_at < new.ends_at and l.ends_at > new.starts_at
    ) or exists (
      select 1 from public.bookings b
      where b.workspace_id = new.workspace_id
        and b.id is distinct from new.booking_id
        and b.status in ('pending', 'approved')
        and b.starts_at < new.ends_at and b.ends_at > new.starts_at
    ) or exists (
      select 1 from public.blocked_periods p
      where p.workspace_id = new.workspace_id
        and p.starts_at < new.ends_at and p.ends_at > new.starts_at
    ) then
      raise exception 'This time overlaps an existing lesson, booking, or blocked period'
        using errcode = '23P01';
    end if;
  elsif tg_table_name = 'bookings' and new.status in ('pending', 'approved') then
    if exists (
      select 1 from public.lessons l
      where l.workspace_id = new.workspace_id
        and l.booking_id is distinct from new.id
        and l.status = 'confirmed'
        and l.starts_at < new.ends_at and l.ends_at > new.starts_at
    ) or exists (
      select 1 from public.bookings b
      where b.workspace_id = new.workspace_id and b.id <> new.id
        and b.status in ('pending', 'approved')
        and b.starts_at < new.ends_at and b.ends_at > new.starts_at
    ) or exists (
      select 1 from public.blocked_periods p
      where p.workspace_id = new.workspace_id
        and p.starts_at < new.ends_at and p.ends_at > new.starts_at
    ) then
      raise exception 'This time overlaps an existing lesson, booking, or blocked period'
        using errcode = '23P01';
    end if;
  elsif tg_table_name = 'blocked_periods' then
    if exists (
      select 1 from public.lessons l
      where l.workspace_id = new.workspace_id and l.status = 'confirmed'
        and l.starts_at < new.ends_at and l.ends_at > new.starts_at
    ) or exists (
      select 1 from public.bookings b
      where b.workspace_id = new.workspace_id and b.status in ('pending', 'approved')
        and b.starts_at < new.ends_at and b.ends_at > new.starts_at
    ) then
      raise exception 'Existing lessons or bookings must be resolved before blocking this time'
        using errcode = '23P01';
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.approve_booking(target_booking uuid)
returns uuid language plpgsql
set search_path = public, pg_temp
as $$
declare
  selected_booking public.bookings%rowtype;
  created_lesson uuid;
begin
  update public.bookings
  set status = 'approved', updated_at = now()
  where id = target_booking and status = 'pending'
  returning * into selected_booking;

  if not found then
    raise exception 'Booking not found or already reviewed';
  end if;

  if not public.is_workspace_tutor(selected_booking.workspace_id) then
    raise exception 'Only the workspace tutor can approve bookings';
  end if;

  insert into public.lessons (
    workspace_id, student_id, starts_at, ends_at, status, created_by, booking_id
  )
  values (
    selected_booking.workspace_id,
    selected_booking.student_id,
    selected_booking.starts_at,
    selected_booking.ends_at,
    'confirmed',
    auth.uid(),
    selected_booking.id
  )
  returning id into created_lesson;

  return created_lesson;
end;
$$;

revoke all on function public.approve_booking(uuid) from public;
grant execute on function public.approve_booking(uuid) to authenticated;

create or replace function public.reschedule_lesson(
  target_lesson uuid,
  new_starts_at timestamptz,
  new_ends_at timestamptz
)
returns uuid language plpgsql
set search_path = public, pg_temp
as $$
declare
  selected_lesson public.lessons%rowtype;
begin
  if new_ends_at <= new_starts_at then
    raise exception 'Lesson end must be after its start';
  end if;

  select * into selected_lesson from public.lessons
  where id = target_lesson and status = 'confirmed'
  for update;
  if not found or not public.is_workspace_tutor(selected_lesson.workspace_id) then
    raise exception 'Lesson not found or access denied';
  end if;

  update public.lessons
  set starts_at = new_starts_at, ends_at = new_ends_at, updated_at = now()
  where id = selected_lesson.id;

  if selected_lesson.booking_id is not null then
    update public.bookings
    set starts_at = new_starts_at, ends_at = new_ends_at, updated_at = now()
    where id = selected_lesson.booking_id;
  end if;

  return selected_lesson.id;
end;
$$;

revoke all on function public.reschedule_lesson(uuid, timestamptz, timestamptz) from public;
grant execute on function public.reschedule_lesson(uuid, timestamptz, timestamptz) to authenticated;

create or replace function public.cancel_lesson(target_lesson uuid)
returns uuid language plpgsql
set search_path = public, pg_temp
as $$
declare
  selected_lesson public.lessons%rowtype;
begin
  select * into selected_lesson from public.lessons
  where id = target_lesson and status = 'confirmed'
  for update;
  if not found or not public.is_workspace_tutor(selected_lesson.workspace_id) then
    raise exception 'Lesson not found or access denied';
  end if;

  update public.lessons set status = 'cancelled', updated_at = now()
  where id = selected_lesson.id;
  if selected_lesson.booking_id is not null then
    update public.bookings set status = 'cancelled', updated_at = now()
    where id = selected_lesson.booking_id;
  end if;
  return selected_lesson.id;
end;
$$;

revoke all on function public.cancel_lesson(uuid) from public;
grant execute on function public.cancel_lesson(uuid) to authenticated;

create or replace function public.resolve_cancellation_request(
  target_request uuid,
  decision text
)
returns uuid language plpgsql
set search_path = public, pg_temp
as $$
declare
  selected_request public.cancellation_requests%rowtype;
  selected_lesson public.lessons%rowtype;
begin
  if decision not in ('approved', 'rejected') then
    raise exception 'Invalid cancellation decision';
  end if;

  select * into selected_request from public.cancellation_requests
  where id = target_request and status = 'pending'
  for update;
  if not found or not public.is_workspace_tutor(selected_request.workspace_id) then
    raise exception 'Cancellation request not found or access denied';
  end if;

  update public.cancellation_requests set status = decision where id = selected_request.id;
  if decision = 'approved' then
    select * into selected_lesson from public.lessons
    where id = selected_request.lesson_id
    for update;
    if not found then
      raise exception 'The lesson no longer exists';
    end if;
    update public.lessons set status = 'cancelled', updated_at = now()
    where id = selected_lesson.id;
    if selected_lesson.booking_id is not null then
      update public.bookings set status = 'cancelled', updated_at = now()
      where id = selected_lesson.booking_id;
    end if;
  end if;

  return selected_request.id;
end;
$$;

revoke all on function public.resolve_cancellation_request(uuid, text) from public;
grant execute on function public.resolve_cancellation_request(uuid, text) to authenticated;

create or replace function public.mark_lesson_attendance(
  target_lesson uuid,
  attendance_status text,
  attendance_note text default ''
)
returns uuid language plpgsql
set search_path = public, pg_temp
as $$
declare
  selected_lesson public.lessons%rowtype;
  attendance_id uuid;
begin
  select * into selected_lesson
  from public.lessons
  where id = target_lesson
  for update;

  if not found or not public.is_workspace_tutor(selected_lesson.workspace_id) then
    raise exception 'Lesson not found or access denied';
  end if;
  if attendance_status not in ('attended', 'missed', 'cancelled_in_advance', 'rescheduled', 'absent') then
    raise exception 'Invalid attendance status';
  end if;

  insert into public.attendance (
    workspace_id, lesson_id, student_id, status, note, marked_by
  )
  values (
    selected_lesson.workspace_id, selected_lesson.id, selected_lesson.student_id,
    attendance_status, attendance_note, auth.uid()
  )
  on conflict (lesson_id) do update
  set status = excluded.status, note = excluded.note,
      marked_by = excluded.marked_by, marked_at = now()
  returning id into attendance_id;

  if attendance_status in ('attended', 'missed', 'absent') then
    update public.lessons set status = 'completed', updated_at = now()
    where id = selected_lesson.id;
  elsif attendance_status = 'cancelled_in_advance' then
    update public.lessons set status = 'cancelled', updated_at = now()
    where id = selected_lesson.id;
  elsif attendance_status = 'rescheduled' then
    update public.lessons set status = 'rescheduled', updated_at = now()
    where id = selected_lesson.id;
  end if;

  return attendance_id;
end;
$$;

revoke all on function public.mark_lesson_attendance(uuid, text, text) from public;
grant execute on function public.mark_lesson_attendance(uuid, text, text) to authenticated;

create or replace function public.review_payment_confirmation(
  target_confirmation uuid,
  decision text
)
returns uuid language plpgsql
set search_path = public, pg_temp
as $$
declare
  selected_confirmation public.payment_confirmations%rowtype;
  created_payment uuid;
begin
  if decision not in ('confirmed', 'rejected') then
    raise exception 'Invalid payment decision';
  end if;

  update public.payment_confirmations
  set status = decision, reviewed_by = auth.uid()
  where id = target_confirmation and status = 'pending'
  returning * into selected_confirmation;

  if not found or not public.is_workspace_tutor(selected_confirmation.workspace_id) then
    raise exception 'Payment confirmation not found or access denied';
  end if;

  if decision = 'confirmed' then
    insert into public.payments (
      workspace_id, student_id, amount, status, description, paid_at, created_by
    )
    values (
      selected_confirmation.workspace_id, selected_confirmation.student_id,
      selected_confirmation.amount, 'confirmed', selected_confirmation.details,
      now(), auth.uid()
    )
    returning id into created_payment;
  end if;

  return created_payment;
end;
$$;

revoke all on function public.review_payment_confirmation(uuid, text) from public;
grant execute on function public.review_payment_confirmation(uuid, text) to authenticated;

create or replace function public.record_workspace_audit()
returns trigger language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  old_data jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else '{}'::jsonb end;
  new_data jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  target_workspace uuid := coalesce(
    (new_data ->> 'workspace_id')::uuid,
    (old_data ->> 'workspace_id')::uuid
  );
  target_id text := coalesce(new_data ->> 'id', old_data ->> 'id');
begin
  if target_workspace is not null then
    insert into public.audit_logs (workspace_id, actor_id, action, entity_type, entity_id)
    values (target_workspace, auth.uid(), lower(tg_op), tg_table_name, target_id);
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.record_workspace_audit() from public;

create trigger students_audit after insert or update or delete on public.students
  for each row execute function public.record_workspace_audit();
create trigger lessons_audit after insert or update or delete on public.lessons
  for each row execute function public.record_workspace_audit();
create trigger payments_audit after insert or update or delete on public.payments
  for each row execute function public.record_workspace_audit();
create trigger homework_audit after insert or update or delete on public.homework
  for each row execute function public.record_workspace_audit();

create trigger lessons_no_overlap
  before insert or update of starts_at, ends_at, status on public.lessons
  for each row execute function public.prevent_calendar_overlap();
create trigger bookings_no_overlap
  before insert or update of starts_at, ends_at, status on public.bookings
  for each row execute function public.prevent_calendar_overlap();
create trigger blocked_periods_no_overlap
  before insert or update of starts_at, ends_at on public.blocked_periods
  for each row execute function public.prevent_calendar_overlap();

create or replace function public.validate_booking_availability()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
declare
  selected_timezone text;
  local_start timestamp;
  local_end timestamp;
begin
  if new.status not in ('pending', 'approved') then
    return new;
  end if;

  select timezone into selected_timezone
  from public.workspaces where id = new.workspace_id;

  local_start := new.starts_at at time zone selected_timezone;
  local_end := new.ends_at at time zone selected_timezone;

  if not exists (
    select 1
    from public.availability a
    where a.workspace_id = new.workspace_id
      and a.is_enabled
      and a.weekday = extract(dow from local_start)::smallint
      and local_start::date = local_end::date
      and local_start::time >= a.starts_at
      and local_end::time <= a.ends_at
      and extract(epoch from (local_end - local_start)) = a.lesson_minutes * 60
      and mod(
        extract(epoch from (local_start::time - a.starts_at))::integer,
        (a.lesson_minutes + a.break_minutes) * 60
      ) = 0
  ) then
    raise exception 'The requested time is outside the tutor availability'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

create trigger bookings_check_availability
  before insert or update of starts_at, ends_at, status on public.bookings
  for each row execute function public.validate_booking_availability();

create or replace function public.guard_student_vocabulary_update()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
begin
  if public.is_student_for(old.student_id) and (
    new.workspace_id is distinct from old.workspace_id
    or new.student_id is distinct from old.student_id
    or new.term is distinct from old.term
    or new.translation is distinct from old.translation
    or new.transcription is distinct from old.transcription
    or new.example is distinct from old.example
    or new.category is distinct from old.category
    or new.approved_by is distinct from old.approved_by
  ) then
    raise exception 'Students may only update their learned status';
  end if;
  return new;
end;
$$;

create trigger vocabulary_update_guard
  before update on public.vocabulary
  for each row execute function public.guard_student_vocabulary_update();

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.students enable row level security;
alter table public.student_invites enable row level security;
alter table public.parent_student_links enable row level security;
alter table public.student_private_notes enable row level security;
alter table public.availability enable row level security;
alter table public.blocked_periods enable row level security;
alter table public.lessons enable row level security;
alter table public.lesson_private_notes enable row level security;
alter table public.bookings enable row level security;
alter table public.cancellation_requests enable row level security;
alter table public.attendance enable row level security;
alter table public.payments enable row level security;
alter table public.payment_confirmations enable row level security;
alter table public.homework enable row level security;
alter table public.homework_submissions enable row level security;
alter table public.vocabulary enable row level security;
alter table public.library_items enable row level security;
alter table public.library_assignments enable row level security;
alter table public.monthly_reports enable row level security;
alter table public.ai_reports enable row level security;
alter table public.messages enable row level security;
alter table public.message_templates enable row level security;
alter table public.notifications enable row level security;
alter table public.workspace_settings enable row level security;
alter table public.audit_logs enable row level security;

grant usage on schema public to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select, update on public.workspaces to authenticated;
revoke all on public.workspace_members from authenticated;
grant select on public.workspace_members to authenticated;
revoke all on public.students from authenticated;
grant select, delete on public.students to authenticated;
grant insert (workspace_id, student_code, full_name, email, english_level, learning_goals, ai_enabled, status)
  on public.students to authenticated;
grant update (full_name, email, english_level, learning_goals, ai_enabled, status, updated_at)
  on public.students to authenticated;
grant select, insert, update, delete on public.student_invites to authenticated;
grant select, insert, update, delete on public.parent_student_links to authenticated;
grant select, insert, update, delete on public.student_private_notes to authenticated;
grant select, insert, update, delete on public.availability to authenticated;
grant select, insert, update, delete on public.blocked_periods to authenticated;
grant select, insert, update, delete on public.lessons to authenticated;
grant select, insert, update, delete on public.lesson_private_notes to authenticated;
grant select, insert, update, delete on public.bookings to authenticated;
grant select, insert, update, delete on public.cancellation_requests to authenticated;
grant select, insert, update, delete on public.attendance to authenticated;
grant select, insert, update, delete on public.payments to authenticated;
grant select, insert, update, delete on public.payment_confirmations to authenticated;
grant select, insert, update, delete on public.homework to authenticated;
grant select, update on public.homework_submissions to authenticated;
grant select, insert, update, delete on public.vocabulary to authenticated;
grant select, insert, update, delete on public.library_items to authenticated;
grant select, insert, update, delete on public.library_assignments to authenticated;
grant select, insert, update, delete on public.monthly_reports to authenticated;
grant select, insert, update, delete on public.ai_reports to authenticated;
grant select, insert on public.messages to authenticated;
grant update (read_at) on public.messages to authenticated;
grant select, insert, update, delete on public.message_templates to authenticated;
grant select, insert on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant select, insert, update, delete on public.workspace_settings to authenticated;
grant select on public.audit_logs to authenticated;

create policy "Profiles are private to their owner"
  on public.profiles for all to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
create policy "Workspace members can read their workspace"
  on public.workspaces for select to authenticated
  using (public.is_workspace_member(id));
create policy "Tutors can update their workspace"
  on public.workspaces for update to authenticated
  using (public.is_workspace_tutor(id)) with check (public.is_workspace_tutor(id));
create policy "Members can read membership records"
  on public.workspace_members for select to authenticated
  using (
    user_id = auth.uid()
    or (role = 'tutor' and public.is_workspace_member(workspace_id))
    or public.is_workspace_tutor(workspace_id)
  );
create policy "Students and tutors read student profiles"
  on public.students for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or auth_user_id = auth.uid()
    or public.is_parent_of(id));
create policy "Tutors manage students"
  on public.students for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Tutors manage student invites"
  on public.student_invites for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Parent links visible to parent or tutor"
  on public.parent_student_links for select to authenticated
  using (parent_user_id = auth.uid() or public.is_workspace_tutor(workspace_id));
create policy "Tutors manage parent links"
  on public.parent_student_links for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Private student notes are tutor-only"
  on public.student_private_notes for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Members can read availability"
  on public.availability for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy "Tutors manage availability"
  on public.availability for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Tutors manage blocked periods"
  on public.blocked_periods for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students and tutors read lessons"
  on public.lessons for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id)
    or public.is_parent_of(student_id));
create policy "Tutors manage lessons"
  on public.lessons for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Lesson notes are tutor-only"
  on public.lesson_private_notes for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students and tutors read bookings"
  on public.bookings for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));
create policy "Students request bookings"
  on public.bookings for insert to authenticated
  with check (status = 'pending' and public.is_student_for(student_id));
create policy "Tutors manage bookings"
  on public.bookings for update to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students request lesson cancellation"
  on public.cancellation_requests for insert to authenticated
  with check (status = 'pending' and public.is_student_for(student_id));
create policy "Students and tutors read cancellation requests"
  on public.cancellation_requests for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));
create policy "Tutors manage cancellation requests"
  on public.cancellation_requests for update to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students and tutors read attendance"
  on public.attendance for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id)
    or public.is_parent_of(student_id));
create policy "Tutors manage attendance"
  on public.attendance for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students and tutors read payments"
  on public.payments for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));
create policy "Tutors manage payments"
  on public.payments for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students create payment confirmations"
  on public.payment_confirmations for insert to authenticated
  with check (status = 'pending' and public.is_student_for(student_id));
create policy "Students and tutors read payment confirmations"
  on public.payment_confirmations for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));
create policy "Tutors review payment confirmations"
  on public.payment_confirmations for update to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students and tutors read homework"
  on public.homework for select to authenticated
  using ((public.is_workspace_tutor(workspace_id))
    or (public.is_student_for(student_id) and status <> 'draft')
    or public.is_parent_of(student_id));
create policy "Tutors manage homework"
  on public.homework for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students and tutors read homework submissions"
  on public.homework_submissions for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));
create policy "Students submit their homework"
  on public.homework_submissions for insert to authenticated
  with check (status = 'submitted' and public.is_student_for(student_id));
create policy "Tutors review homework submissions"
  on public.homework_submissions for update to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));

create or replace function public.submit_homework(target_homework uuid, answer text)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  selected_homework public.homework%rowtype;
  selected_student public.students%rowtype;
  created_submission uuid;
begin
  select * into selected_homework from public.homework
  where id = target_homework and status in ('assigned', 'returned');
  if not found then
    raise exception 'Homework not found or not accepting answers';
  end if;

  select * into selected_student from public.students
  where auth_user_id = auth.uid() and id = selected_homework.student_id;
  if not found then
    raise exception 'Access denied';
  end if;

  insert into public.homework_submissions (
    workspace_id, homework_id, student_id, answer_text, status
  )
  values (
    selected_homework.workspace_id, selected_homework.id,
    selected_student.id, answer, 'submitted'
  )
  returning id into created_submission;

  update public.homework set status = 'submitted', updated_at = now()
  where id = selected_homework.id;

  return created_submission;
end;
$$;

revoke all on function public.submit_homework(uuid, text) from public;
grant execute on function public.submit_homework(uuid, text) to authenticated;

create or replace function public.review_homework_submission(
  target_submission uuid,
  response_feedback text
)
returns uuid language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare
  selected_submission public.homework_submissions%rowtype;
begin
  update public.homework_submissions
  set feedback = response_feedback, status = 'reviewed', reviewed_at = now()
  where id = target_submission and status = 'submitted'
  returning * into selected_submission;

  if not found or not public.is_workspace_tutor(selected_submission.workspace_id) then
    raise exception 'Submission not found or access denied';
  end if;

  update public.homework set status = 'reviewed', updated_at = now()
  where id = selected_submission.homework_id;

  return selected_submission.id;
end;
$$;

revoke all on function public.review_homework_submission(uuid, text) from public;
grant execute on function public.review_homework_submission(uuid, text) to authenticated;
create policy "Students and tutors read vocabulary"
  on public.vocabulary for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));
create policy "Tutors manage vocabulary"
  on public.vocabulary for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students update their learned status"
  on public.vocabulary for update to authenticated
  using (public.is_student_for(student_id))
  with check (public.is_student_for(student_id));
create policy "Tutors manage library items"
  on public.library_items for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students see assigned library items"
  on public.library_items for select to authenticated
  using (exists (
    select 1 from public.library_assignments a
    where a.library_item_id = id and a.student_id in (
      select s.id from public.students s where s.auth_user_id = auth.uid()
    )
  ));
create policy "Tutors manage library assignments"
  on public.library_assignments for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students read their library assignments"
  on public.library_assignments for select to authenticated
  using (public.is_student_for(student_id));
create policy "Tutors manage monthly reports"
  on public.monthly_reports for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students and parents read published reports"
  on public.monthly_reports for select to authenticated
  using (status = 'published' and (
    public.is_student_for(student_id) or public.is_parent_of(student_id)
  ));
create policy "AI reports are private to tutors"
  on public.ai_reports for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Message participants can read messages"
  on public.messages for select to authenticated
  using (sender_id = auth.uid() or recipient_id = auth.uid());
create policy "Workspace members send messages"
  on public.messages for insert to authenticated
  with check (
    sender_id = auth.uid()
    and public.is_workspace_member(workspace_id)
    and exists (
      select 1 from public.workspace_members member
      where member.workspace_id = messages.workspace_id
        and member.user_id = messages.recipient_id
    )
  );
create policy "Recipients update their messages"
  on public.messages for update to authenticated
  using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());
create policy "Tutors manage message templates"
  on public.message_templates for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Recipients read and update notifications"
  on public.notifications for select to authenticated
  using (recipient_id = auth.uid());
create policy "Recipients mark notifications read"
  on public.notifications for update to authenticated
  using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());
create policy "Tutors create workspace notifications"
  on public.notifications for insert to authenticated
  with check (
    public.is_workspace_tutor(workspace_id)
    and exists (
      select 1 from public.workspace_members member
      where member.workspace_id = notifications.workspace_id
        and member.user_id = notifications.recipient_id
    )
  );
create policy "Members read workspace settings"
  on public.workspace_settings for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy "Tutors manage workspace settings"
  on public.workspace_settings for update to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Tutors read audit logs"
  on public.audit_logs for select to authenticated
  using (public.is_workspace_tutor(workspace_id));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'workspace-files', 'workspace-files', false, 20971520,
  array['application/pdf', 'image/jpeg', 'image/png', 'image/webp',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'audio/mpeg', 'audio/mp4', 'audio/wav']
)
on conflict (id) do nothing;

create policy "Tutors manage workspace file objects"
  on storage.objects for all to authenticated
  using (
    bucket_id = 'workspace-files'
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then public.is_workspace_tutor((storage.foldername(name))[1]::uuid)
      else false
    end
  )
  with check (
    bucket_id = 'workspace-files'
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then public.is_workspace_tutor((storage.foldername(name))[1]::uuid)
      else false
    end
  );
create policy "Students read assigned workspace files"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'workspace-files'
    and exists (
      select 1
      from public.library_assignments a
      join public.library_items i on i.id = a.library_item_id
      join public.students s on s.id = a.student_id
      where s.auth_user_id = auth.uid()
        and i.storage_path = name
        and i.workspace_id::text = (storage.foldername(name))[1]
    )
  );

-- END 202612090001_initial_schema.sql

-- BEGIN 202612090002_localization.sql

alter table public.profiles
  alter column preferred_language set default 'en';

update public.profiles
set preferred_language = 'en'
where preferred_language = 'ru'
   or preferred_language not in ('en', 'uk', 'ru', 'de', 'pl', 'es');

alter table public.profiles
  add constraint profiles_preferred_language_check
  check (preferred_language in ('en', 'uk', 'ru', 'de', 'pl', 'es'));

alter table public.notifications
  add column translation_key text not null default 'notification.general',
  add column translation_params jsonb not null default '{}'::jsonb;

create or replace function public.emit_workspace_notification(
  target_workspace uuid,
  target_recipient uuid,
  notification_title text,
  notification_body text,
  notification_kind text
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  message_key text;
  message_params jsonb := '{}'::jsonb;
begin
  case notification_title
    when 'Новый запрос на занятие' then
      message_key := 'notification.booking.requested';
    when 'Обновлён статус записи' then
      message_key := 'notification.booking.status';
      message_params := jsonb_build_object('status', case notification_body
        when 'Преподаватель подтвердил занятие.' then 'approved'
        when 'Преподаватель отклонил запрос на занятие.' then 'rejected'
        when 'Занятие отменено.' then 'cancelled'
        else 'changed'
      end);
    when 'Новое домашнее задание' then
      message_key := 'notification.homework.assigned';
      message_params := jsonb_build_object('homework_title', notification_body);
    when 'Домашнее задание отправлено' then
      message_key := 'notification.homework.submitted';
    when 'Домашнее задание проверено' then
      message_key := 'notification.homework.reviewed';
    when 'Подтверждение оплаты' then
      message_key := 'notification.payment.confirmation';
    when 'Оплата проверена' then
      message_key := 'notification.payment.reviewed';
      message_params := jsonb_build_object('status', case notification_body
        when 'Преподаватель подтвердил оплату.' then 'approved'
        else 'rejected'
      end);
    when 'Обновлена информация об оплате' then
      message_key := 'notification.payment.recorded';
    when 'Опубликован отчёт о прогрессе' then
      message_key := 'notification.report.published';
      message_params := jsonb_build_object('report_title', notification_body);
    when 'Новое сообщение' then
      message_key := 'notification.message.received';
      message_params := jsonb_build_object('subject', case
        when notification_body = 'Вам пришло новое сообщение.' then ''
        else notification_body
      end);
    when 'Ученик присоединился' then
      message_key := 'notification.student.joined';
      message_params := jsonb_build_object(
        'student_name',
        split_part(notification_body, ' создал аккаунт по приглашению.', 1)
      );
    else
      message_key := 'notification.general';
      message_params := jsonb_build_object('body', notification_body);
  end case;

  insert into public.notifications (
    workspace_id, recipient_id, title, body, kind, translation_key, translation_params
  )
  select target_workspace, target_recipient, notification_title, notification_body,
    notification_kind, message_key, message_params
  where target_recipient is not null
    and exists (
      select 1 from public.workspace_members
      where workspace_id = target_workspace and user_id = target_recipient
    );
end;
$$;

revoke all on function public.emit_workspace_notification(uuid, uuid, text, text, text) from public;

-- END 202612090002_localization.sql

-- BEGIN 202612090003_google_calendar_oauth.sql

create table public.google_calendar_connections (
  workspace_id uuid not null,
  tutor_user_id uuid not null,
  account_email text not null default '',
  selected_calendar_id text not null,
  selected_calendar_name text not null,
  selected_calendar_can_write boolean not null default false,
  calendars jsonb not null default '[]'::jsonb
    check (jsonb_typeof(calendars) = 'array'),
  access_token_ciphertext text not null,
  refresh_token_ciphertext text not null,
  token_expires_at timestamptz not null,
  token_scopes text not null,
  connection_status text not null default 'connected'
    check (connection_status in ('connected', 'error', 'reauthorization_required')),
  last_synced_at timestamptz,
  last_error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, tutor_user_id),
  foreign key (workspace_id, tutor_user_id)
    references public.workspace_members(workspace_id, user_id) on delete cascade
);

create unique index google_calendar_account_unique
  on public.google_calendar_connections (lower(account_email))
  where account_email <> '';

alter table public.google_calendar_connections enable row level security;
revoke all on public.google_calendar_connections from anon, authenticated;
grant select (
  workspace_id,
  tutor_user_id,
  account_email,
  selected_calendar_id,
  selected_calendar_name,
  selected_calendar_can_write,
  calendars,
  connection_status,
  last_synced_at,
  last_error,
  created_at,
  updated_at
) on public.google_calendar_connections to authenticated;

create policy "Tutors read their own Google Calendar connection"
  on public.google_calendar_connections for select to authenticated
  using (
    tutor_user_id = auth.uid()
    and public.is_workspace_tutor(workspace_id)
  );

alter table public.lessons add column google_calendar_id text;
create unique index lessons_google_event_calendar_unique
  on public.lessons(workspace_id, google_calendar_id, google_event_id)
  where google_event_id is not null and google_calendar_id is not null;

create or replace function public.save_google_calendar_connection(
  target_workspace uuid,
  google_account_email text,
  selected_calendar_id text,
  calendars jsonb,
  access_token_ciphertext text,
  refresh_token_ciphertext text,
  token_expires_at timestamptz,
  token_scopes text
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  selected_calendar jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.workspace_members
    where workspace_id = target_workspace
      and user_id = auth.uid()
      and role = 'tutor'
  ) then
    raise exception 'Google Calendar connection is limited to the tutor';
  end if;

  if calendars is null
    or jsonb_typeof(calendars) <> 'array'
    or selected_calendar_id is null
    or token_expires_at is null
    or length(trim(access_token_ciphertext)) = 0
    or length(trim(refresh_token_ciphertext)) = 0 then
    raise exception 'Invalid Google Calendar connection data';
  end if;

  select item.calendar into selected_calendar
  from jsonb_array_elements(calendars) as item(calendar)
  where item.calendar ->> 'id' = selected_calendar_id
  limit 1;

  if selected_calendar is null then
    raise exception 'The selected Google Calendar is not available';
  end if;

  insert into public.google_calendar_connections (
    workspace_id,
    tutor_user_id,
    account_email,
    selected_calendar_id,
    selected_calendar_name,
    selected_calendar_can_write,
    calendars,
    access_token_ciphertext,
    refresh_token_ciphertext,
    token_expires_at,
    token_scopes,
    connection_status,
    last_error,
    updated_at
  )
  values (
    target_workspace,
    auth.uid(),
    left(coalesce(google_account_email, ''), 320),
    selected_calendar_id,
    left(coalesce(selected_calendar ->> 'summary', selected_calendar_id), 500),
    coalesce((selected_calendar ->> 'canWrite')::boolean, false),
    calendars,
    access_token_ciphertext,
    refresh_token_ciphertext,
    token_expires_at,
    left(token_scopes, 2000),
    'connected',
    '',
    now()
  )
  on conflict (workspace_id, tutor_user_id) do update
  set account_email = excluded.account_email,
      selected_calendar_id = excluded.selected_calendar_id,
      selected_calendar_name = excluded.selected_calendar_name,
      selected_calendar_can_write = excluded.selected_calendar_can_write,
      calendars = excluded.calendars,
      access_token_ciphertext = excluded.access_token_ciphertext,
      refresh_token_ciphertext = excluded.refresh_token_ciphertext,
      token_expires_at = excluded.token_expires_at,
      token_scopes = excluded.token_scopes,
      connection_status = 'connected',
      last_error = '',
      updated_at = now();
end;
$$;

create or replace function public.get_google_calendar_credentials(target_workspace uuid)
returns table (
  access_token_ciphertext text,
  refresh_token_ciphertext text,
  token_expires_at timestamptz,
  selected_calendar_id text,
  selected_calendar_name text,
  selected_calendar_can_write boolean,
  connection_status text
)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select
    connection.access_token_ciphertext,
    connection.refresh_token_ciphertext,
    connection.token_expires_at,
    connection.selected_calendar_id,
    connection.selected_calendar_name,
    connection.selected_calendar_can_write,
    connection.connection_status
  from public.google_calendar_connections connection
  where connection.workspace_id = target_workspace
    and (
      (
        connection.tutor_user_id = auth.uid()
        and public.is_workspace_tutor(target_workspace)
      )
      or exists (
        select 1 from public.workspace_members member
        where member.workspace_id = target_workspace
          and member.user_id = auth.uid()
          and member.role = 'student'
      )
    );
$$;

create or replace function public.update_google_calendar_tokens(
  target_workspace uuid,
  target_access_token_ciphertext text,
  target_refresh_token_ciphertext text,
  target_token_expires_at timestamptz
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_workspace_tutor(target_workspace) then
    raise exception 'Google Calendar connection is limited to the tutor';
  end if;

  update public.google_calendar_connections
  set access_token_ciphertext = target_access_token_ciphertext,
      refresh_token_ciphertext = target_refresh_token_ciphertext,
      token_expires_at = target_token_expires_at,
      connection_status = 'connected',
      last_error = '',
      updated_at = now()
  where workspace_id = target_workspace
    and tutor_user_id = auth.uid();

  if not found then
    raise exception 'Google Calendar connection not found';
  end if;
end;
$$;

create or replace function public.select_google_calendar(
  target_workspace uuid,
  target_calendar_id text
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  selected_calendar jsonb;
begin
  if auth.uid() is null or not public.is_workspace_tutor(target_workspace) then
    raise exception 'Google Calendar connection is limited to the tutor';
  end if;

  select item.calendar into selected_calendar
  from public.google_calendar_connections connection,
       jsonb_array_elements(connection.calendars) as item(calendar)
  where connection.workspace_id = target_workspace
    and connection.tutor_user_id = auth.uid()
    and item.calendar ->> 'id' = target_calendar_id
  limit 1;

  if selected_calendar is null then
    raise exception 'The selected Google Calendar is not available';
  end if;

  update public.google_calendar_connections
  set selected_calendar_id = target_calendar_id,
      selected_calendar_name = left(coalesce(selected_calendar ->> 'summary', target_calendar_id), 500),
      selected_calendar_can_write = coalesce((selected_calendar ->> 'canWrite')::boolean, false),
      connection_status = 'connected',
      last_error = '',
      updated_at = now()
  where workspace_id = target_workspace
    and tutor_user_id = auth.uid();
end;
$$;

create or replace function public.update_google_calendar_sync_state(
  target_workspace uuid,
  target_status text,
  target_error text,
  mark_synced boolean default false
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null
    or not public.is_workspace_tutor(target_workspace)
    or target_status not in ('connected', 'error', 'reauthorization_required') then
    raise exception 'Invalid Google Calendar synchronization state';
  end if;

  update public.google_calendar_connections
  set connection_status = target_status,
      last_error = left(coalesce(target_error, ''), 1000),
      last_synced_at = case when mark_synced then now() else last_synced_at end,
      updated_at = now()
  where workspace_id = target_workspace
    and tutor_user_id = auth.uid();
end;
$$;

create or replace function public.disconnect_google_calendar(target_workspace uuid)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_workspace_tutor(target_workspace) then
    raise exception 'Google Calendar connection is limited to the tutor';
  end if;

  delete from public.google_calendar_connections
  where workspace_id = target_workspace
    and tutor_user_id = auth.uid();
end;
$$;

revoke all on function public.save_google_calendar_connection(uuid, text, text, jsonb, text, text, timestamptz, text) from public;
revoke all on function public.get_google_calendar_credentials(uuid) from public;
revoke all on function public.update_google_calendar_tokens(uuid, text, text, timestamptz) from public;
revoke all on function public.select_google_calendar(uuid, text) from public;
revoke all on function public.update_google_calendar_sync_state(uuid, text, text, boolean) from public;
revoke all on function public.disconnect_google_calendar(uuid) from public;
grant execute on function public.save_google_calendar_connection(uuid, text, text, jsonb, text, text, timestamptz, text) to authenticated;
grant execute on function public.get_google_calendar_credentials(uuid) to authenticated;
grant execute on function public.update_google_calendar_tokens(uuid, text, text, timestamptz) to authenticated;
grant execute on function public.select_google_calendar(uuid, text) to authenticated;
grant execute on function public.update_google_calendar_sync_state(uuid, text, text, boolean) to authenticated;
grant execute on function public.disconnect_google_calendar(uuid) to authenticated;

-- END 202612090003_google_calendar_oauth.sql

-- BEGIN 202612090004_security_hardening.sql

-- Token data is not exposed through PostgREST, including to authenticated tutors.
create or replace function public.is_student_for(target_student uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.students s
    join public.workspace_members m on m.workspace_id = s.workspace_id and m.user_id = s.auth_user_id
    where s.id = target_student and s.auth_user_id = auth.uid() and m.role = 'student'
  );
$$;

create or replace function public.is_parent_of(target_student uuid)
returns boolean language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.parent_student_links l
    join public.workspace_members m on m.workspace_id = l.workspace_id and m.user_id = l.parent_user_id
    where l.student_id = target_student and l.parent_user_id = auth.uid() and m.role = 'parent'
  );
$$;

drop policy "Students and tutors read student profiles" on public.students;
create policy "Students and tutors read student profiles"
  on public.students for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(id) or public.is_parent_of(id));
drop policy "Parent links visible to parent or tutor" on public.parent_student_links;
create policy "Parent links visible to parent or tutor"
  on public.parent_student_links for select to authenticated
  using ((parent_user_id = auth.uid() and public.is_workspace_member(workspace_id))
    or public.is_workspace_tutor(workspace_id));
drop policy "Message participants can read messages" on public.messages;
create policy "Message participants can read messages"
  on public.messages for select to authenticated
  using (public.is_workspace_member(workspace_id)
    and (sender_id = auth.uid() or recipient_id = auth.uid()));
drop policy "Recipients update their messages" on public.messages;
create policy "Recipients update their messages"
  on public.messages for update to authenticated
  using (recipient_id = auth.uid() and public.is_workspace_member(workspace_id))
  with check (recipient_id = auth.uid() and public.is_workspace_member(workspace_id));
drop policy "Recipients read and update notifications" on public.notifications;
create policy "Recipients read and update notifications"
  on public.notifications for select to authenticated
  using (recipient_id = auth.uid() and public.is_workspace_member(workspace_id));
drop policy "Recipients mark notifications read" on public.notifications;
create policy "Recipients mark notifications read"
  on public.notifications for update to authenticated
  using (recipient_id = auth.uid() and public.is_workspace_member(workspace_id))
  with check (recipient_id = auth.uid() and public.is_workspace_member(workspace_id));

create or replace function public.submit_homework(target_homework uuid, answer text)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare selected_homework public.homework%rowtype; created_submission uuid;
begin
  select * into selected_homework from public.homework
  where id = target_homework and status in ('assigned', 'returned') for update;
  if not found or not public.is_student_for(selected_homework.student_id) then
    raise exception 'Homework not found or access denied';
  end if;
  insert into public.homework_submissions (workspace_id, homework_id, student_id, answer_text, status)
  values (selected_homework.workspace_id, selected_homework.id, selected_homework.student_id, answer, 'submitted')
  returning id into created_submission;
  update public.homework set status = 'submitted', updated_at = now() where id = selected_homework.id;
  return created_submission;
end;
$$;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table private.google_calendar_tokens (
  workspace_id uuid not null,
  tutor_user_id uuid not null,
  access_token_ciphertext text not null,
  refresh_token_ciphertext text not null,
  token_expires_at timestamptz not null,
  token_scopes text not null,
  primary key (workspace_id, tutor_user_id),
  foreign key (workspace_id, tutor_user_id)
    references public.google_calendar_connections(workspace_id, tutor_user_id)
    on delete cascade
);
revoke all on private.google_calendar_tokens from public, anon, authenticated;
alter table private.google_calendar_tokens enable row level security;

insert into private.google_calendar_tokens
select workspace_id, tutor_user_id, access_token_ciphertext, refresh_token_ciphertext,
       token_expires_at, token_scopes
from public.google_calendar_connections;

drop function public.get_google_calendar_credentials(uuid);
drop function public.save_google_calendar_connection(uuid, text, text, jsonb, text, text, timestamptz, text);
drop function public.update_google_calendar_tokens(uuid, text, text, timestamptz);
alter table public.google_calendar_connections
  drop column access_token_ciphertext,
  drop column refresh_token_ciphertext,
  drop column token_expires_at,
  drop column token_scopes;

create function public.server_google_calendar_credentials(target_workspace uuid, actor uuid)
returns table (
  tutor_user_id uuid,
  access_token_ciphertext text,
  refresh_token_ciphertext text,
  token_expires_at timestamptz,
  selected_calendar_id text,
  selected_calendar_name text,
  selected_calendar_can_write boolean,
  connection_status text,
  connection_updated_at timestamptz
)
language plpgsql security definer
set search_path = public, private, pg_temp
as $$
begin
  perform 1 from public.workspace_members m
  where m.workspace_id = target_workspace and m.user_id = actor
    and m.role in ('student', 'tutor') for share;
  if not found then
    raise exception 'Workspace access denied';
  end if;
  if (select count(*) from public.google_calendar_connections c
      where c.workspace_id = target_workspace) > 1 then
    raise exception 'Multiple calendar connections require administrator review';
  end if;
  return query
    select c.tutor_user_id, t.access_token_ciphertext, t.refresh_token_ciphertext,
           t.token_expires_at, c.selected_calendar_id, c.selected_calendar_name,
           c.selected_calendar_can_write, c.connection_status, c.updated_at
    from public.google_calendar_connections c
    join private.google_calendar_tokens t using (workspace_id, tutor_user_id)
    where c.workspace_id = target_workspace
      and (
        c.tutor_user_id = actor
        or exists (select 1 from public.workspace_members m
          where m.workspace_id = target_workspace and m.user_id = actor and m.role = 'student')
      );
end;
$$;

create function public.server_save_google_calendar_connection(
  target_workspace uuid, actor uuid, google_account_email text,
  target_calendar_id text, target_calendars jsonb, target_access_ciphertext text,
  target_refresh_ciphertext text, target_expires_at timestamptz, target_scopes text
)
returns void language plpgsql security definer
set search_path = public, private, pg_temp
as $$
declare selected_calendar jsonb;
begin
  perform 1 from public.workspace_members m
  where m.workspace_id = target_workspace and m.user_id = actor and m.role = 'tutor' for share;
  if not found then
    raise exception 'Workspace access denied';
  end if;
  if target_calendars is null or jsonb_typeof(target_calendars) <> 'array'
    or target_calendar_id is null or target_expires_at is null
    or nullif(trim(target_access_ciphertext), '') is null
    or nullif(trim(target_refresh_ciphertext), '') is null or target_scopes is null then
    raise exception 'Invalid Google Calendar connection data';
  end if;
  select item.calendar into selected_calendar
  from jsonb_array_elements(target_calendars) as item(calendar)
  where item.calendar ->> 'id' = target_calendar_id limit 1;
  if selected_calendar is null then
    raise exception 'The selected Google Calendar is not available';
  end if;
  insert into public.google_calendar_connections (
    workspace_id, tutor_user_id, account_email, selected_calendar_id, selected_calendar_name,
    selected_calendar_can_write, calendars, connection_status, last_error, updated_at
  ) values (
    target_workspace, actor, left(coalesce(google_account_email, ''), 320),
    target_calendar_id, left(coalesce(selected_calendar ->> 'summary', target_calendar_id), 500),
    coalesce((selected_calendar ->> 'canWrite')::boolean, false),
    target_calendars, 'connected', '', clock_timestamp()
  )
  on conflict (workspace_id, tutor_user_id) do update set
    account_email = excluded.account_email, selected_calendar_id = excluded.selected_calendar_id,
    selected_calendar_name = excluded.selected_calendar_name,
    selected_calendar_can_write = excluded.selected_calendar_can_write,
    calendars = excluded.calendars, connection_status = 'connected',
    last_error = '', updated_at = clock_timestamp();
  insert into private.google_calendar_tokens (
    workspace_id, tutor_user_id, access_token_ciphertext, refresh_token_ciphertext,
    token_expires_at, token_scopes
  ) values (target_workspace, actor, target_access_ciphertext, target_refresh_ciphertext,
            target_expires_at, left(target_scopes, 2000))
  on conflict (workspace_id, tutor_user_id) do update set
    access_token_ciphertext = excluded.access_token_ciphertext,
    refresh_token_ciphertext = excluded.refresh_token_ciphertext,
    token_expires_at = excluded.token_expires_at, token_scopes = excluded.token_scopes;
end;
$$;

create function public.server_update_google_calendar_tokens(
  target_workspace uuid, actor uuid, target_tutor uuid, target_access_ciphertext text,
  target_refresh_ciphertext text, target_expires_at timestamptz,
  expected_access_ciphertext text, expected_updated_at timestamptz
)
returns void language plpgsql security definer
set search_path = public, private, pg_temp
as $$
begin
  perform 1 from public.workspace_members m
  where m.workspace_id = target_workspace and m.user_id = actor
    and m.role = 'tutor' and m.user_id = target_tutor for share;
  if not found then
    raise exception 'Workspace access denied';
  end if;
  perform pg_advisory_xact_lock(hashtext(target_workspace::text));
  if not exists (select 1 from public.google_calendar_connections c
    where c.workspace_id = target_workspace and c.tutor_user_id = target_tutor
      and c.updated_at = expected_updated_at and c.connection_status <> 'reauthorization_required') then
    raise exception 'Google Calendar connection changed; retry';
  end if;
  update private.google_calendar_tokens
  set access_token_ciphertext = target_access_ciphertext,
      refresh_token_ciphertext = target_refresh_ciphertext,
      token_expires_at = target_expires_at
  where workspace_id = target_workspace and tutor_user_id = target_tutor
    and access_token_ciphertext = expected_access_ciphertext;
  if not found then raise exception 'Google Calendar credentials changed; retry'; end if;
end;
$$;

revoke all on function public.server_google_calendar_credentials(uuid, uuid) from public, anon, authenticated;
revoke all on function public.server_save_google_calendar_connection(uuid, uuid, text, text, jsonb, text, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.server_update_google_calendar_tokens(uuid, uuid, uuid, text, text, timestamptz, text, timestamptz) from public, anon, authenticated;
grant execute on function public.server_google_calendar_credentials(uuid, uuid) to service_role;
grant execute on function public.server_save_google_calendar_connection(uuid, uuid, text, text, jsonb, text, text, timestamptz, text) to service_role;
grant execute on function public.server_update_google_calendar_tokens(uuid, uuid, uuid, text, text, timestamptz, text, timestamptz) to service_role;

create function public.lock_calendar_connection_change()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtext(coalesce(new.workspace_id, old.workspace_id)::text));
  if tg_op = 'DELETE' then return old; end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
create trigger google_calendar_connection_lock
  before insert or update or delete on public.google_calendar_connections
  for each row execute function public.lock_calendar_connection_change();

create function public.lock_availability_change()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtext(coalesce(new.workspace_id, old.workspace_id)::text));
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger availability_calendar_lock
  before insert or update or delete on public.availability
  for each row execute function public.lock_availability_change();
create trigger settings_calendar_lock
  before update of lesson_minutes on public.workspace_settings
  for each row execute function public.lock_availability_change();

create function public.lock_workspace_timezone_change()
returns trigger language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtext(new.id::text));
  return new;
end;
$$;
create trigger workspace_timezone_calendar_lock
  before update of timezone on public.workspaces
  for each row execute function public.lock_workspace_timezone_change();

-- Only server-side operations can mutate bookings; all slot checks run before these calls.
revoke insert, update, delete on public.bookings from public, anon, authenticated;
revoke insert, update, delete on public.lessons from public, anon, authenticated;
revoke execute on function public.approve_booking(uuid) from public, anon, authenticated;
revoke execute on function public.reschedule_lesson(uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function public.cancel_lesson(uuid) from public, anon, authenticated;
revoke execute on function public.resolve_cancellation_request(uuid, text) from public, anon, authenticated;
alter function public.mark_lesson_attendance(uuid, text, text) security definer;

create function public.server_assert_calendar_snapshot(
  target_workspace uuid, expected_tutor uuid, expected_updated_at timestamptz
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if (select count(*) from public.google_calendar_connections
      where workspace_id = target_workspace) > 1 then
    raise exception 'Multiple calendar connections require administrator review';
  end if;
  if expected_tutor is null and expected_updated_at is null then
    if exists (select 1 from public.google_calendar_connections
      where workspace_id = target_workspace) then
      raise exception 'Calendar changed; retry the request';
    end if;
  elsif not exists (
    select 1 from public.google_calendar_connections
    where workspace_id = target_workspace and tutor_user_id = expected_tutor
      and updated_at = expected_updated_at and connection_status = 'connected'
  ) then
    raise exception 'Calendar changed or is unavailable; retry the request';
  end if;
end;
$$;
revoke all on function public.server_assert_calendar_snapshot(uuid, uuid, timestamptz) from public, anon, authenticated;

create function public.server_create_lesson(
  target_workspace uuid, actor uuid, target_student uuid,
  target_start timestamptz, target_end timestamptz, target_topic text, target_meeting_url text,
  expected_tutor uuid, expected_updated_at timestamptz
)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare result_id uuid;
begin
  perform 1 from public.workspace_members
  where workspace_id = target_workspace and user_id = actor and role = 'tutor' for share;
  if not found then
    raise exception 'Workspace access denied';
  end if;
  if not exists (select 1 from public.students
    where id = target_student and workspace_id = target_workspace) then
    raise exception 'Workspace access denied';
  end if;
  if target_start is null or target_end is null or target_end <= target_start then
    raise exception 'Invalid lesson time';
  end if;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform pg_advisory_xact_lock(hashtext(target_workspace::text));
  perform public.server_assert_calendar_snapshot(target_workspace, expected_tutor, expected_updated_at);
  insert into public.lessons (workspace_id, student_id, starts_at, ends_at, topic, meeting_url, created_by)
  values (target_workspace, target_student, target_start, target_end,
          left(coalesce(target_topic, ''), 300), left(target_meeting_url, 1000), actor)
  returning id into result_id;
  return result_id;
end;
$$;

create function public.server_create_booking(
  target_workspace uuid, actor uuid, target_start timestamptz, target_end timestamptz,
  target_message text, expected_tutor uuid, expected_updated_at timestamptz
)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare target_student uuid; duration_minutes integer; result_id uuid;
begin
  select s.id into target_student from public.students s
  join public.workspace_members m on m.workspace_id = s.workspace_id and m.user_id = s.auth_user_id
  where s.workspace_id = target_workspace and s.auth_user_id = actor and m.role = 'student'
  for share of s, m;
  if target_student is null then raise exception 'Workspace access denied'; end if;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform pg_advisory_xact_lock(hashtext(target_workspace::text));
  select lesson_minutes into duration_minutes from public.workspace_settings where workspace_id = target_workspace;
  if duration_minutes is null or target_end is distinct from target_start + make_interval(mins => duration_minutes) then
    raise exception 'Invalid booking duration';
  end if;
  perform public.server_assert_calendar_snapshot(target_workspace, expected_tutor, expected_updated_at);
  insert into public.bookings (workspace_id, student_id, starts_at, ends_at, status, student_message)
  values (target_workspace, target_student, target_start, target_end, 'pending', left(coalesce(target_message, ''), 1000))
  returning id into result_id;
  return result_id;
end;
$$;

create function public.server_review_booking(
  target_workspace uuid, actor uuid, target_booking uuid, decision text, target_message text,
  expected_tutor uuid, expected_updated_at timestamptz
)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare selected_booking public.bookings%rowtype; result_id uuid;
begin
  perform 1 from public.workspace_members
  where workspace_id = target_workspace and user_id = actor and role = 'tutor' for share;
  if not found then
    raise exception 'Workspace access denied';
  end if;
  if decision is null or decision not in ('approve', 'reject') then raise exception 'Invalid decision'; end if;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform pg_advisory_xact_lock(hashtext(target_workspace::text));
  select * into selected_booking from public.bookings
  where id = target_booking and workspace_id = target_workspace and status = 'pending' for update;
  if not found then raise exception 'Booking not found or already reviewed'; end if;
  if decision = 'approve' then
    perform public.server_assert_calendar_snapshot(target_workspace, expected_tutor, expected_updated_at);
    update public.bookings set status = 'approved', updated_at = now() where id = target_booking;
    insert into public.lessons (workspace_id, student_id, starts_at, ends_at, status, created_by, booking_id)
    values (target_workspace, selected_booking.student_id, selected_booking.starts_at,
            selected_booking.ends_at, 'confirmed', actor, target_booking)
    returning id into result_id;
  else
    update public.bookings set status = 'rejected', tutor_message = left(coalesce(target_message, ''), 1000),
      updated_at = now() where id = target_booking;
  end if;
  return result_id;
end;
$$;

create function public.server_change_lesson(
  target_workspace uuid, actor uuid, target_lesson uuid, operation text,
  target_start timestamptz default null, target_end timestamptz default null,
  expected_tutor uuid default null, expected_updated_at timestamptz default null
)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare selected_lesson public.lessons%rowtype;
begin
  perform 1 from public.workspace_members
  where workspace_id = target_workspace and user_id = actor and role = 'tutor' for share;
  if not found then
    raise exception 'Workspace access denied';
  end if;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform pg_advisory_xact_lock(hashtext(target_workspace::text));
  select * into selected_lesson from public.lessons
  where id = target_lesson and workspace_id = target_workspace and status = 'confirmed' for update;
  if not found then raise exception 'Lesson not found or access denied'; end if;
  if operation = 'reschedule' then
    if target_start is null or target_end is null or target_end <= target_start then
      raise exception 'Invalid lesson time';
    end if;
    perform public.server_assert_calendar_snapshot(target_workspace, expected_tutor, expected_updated_at);
    update public.lessons set starts_at = target_start, ends_at = target_end, updated_at = now()
    where id = target_lesson;
    if selected_lesson.booking_id is not null then
      update public.bookings set starts_at = target_start, ends_at = target_end, updated_at = now()
      where id = selected_lesson.booking_id and workspace_id = target_workspace;
    end if;
  elsif operation = 'cancel' then
    update public.lessons set status = 'cancelled', updated_at = now() where id = target_lesson;
    if selected_lesson.booking_id is not null then
      update public.bookings set status = 'cancelled', updated_at = now()
      where id = selected_lesson.booking_id and workspace_id = target_workspace;
    end if;
  else
    raise exception 'Invalid lesson operation';
  end if;
  return target_lesson;
end;
$$;

create function public.server_resolve_cancellation(
  target_workspace uuid, actor uuid, target_request uuid, decision text
)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare selected_request public.cancellation_requests%rowtype;
begin
  perform 1 from public.workspace_members
  where workspace_id = target_workspace and user_id = actor and role = 'tutor' for share;
  if not found then
    raise exception 'Workspace access denied';
  end if;
  if decision is null or decision not in ('approved', 'rejected') then raise exception 'Invalid decision'; end if;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform pg_advisory_xact_lock(hashtext(target_workspace::text));
  select * into selected_request from public.cancellation_requests
  where id = target_request and workspace_id = target_workspace and status = 'pending' for update;
  if not found then raise exception 'Cancellation request not found or already reviewed'; end if;
  if decision = 'approved' then
    perform public.server_change_lesson(target_workspace, actor, selected_request.lesson_id, 'cancel');
  end if;
  update public.cancellation_requests set status = decision where id = target_request;
  return target_request;
end;
$$;

create function public.server_set_google_lesson_event(
  target_workspace uuid, actor uuid, target_lesson uuid, target_event text, target_calendar text
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform 1 from public.workspace_members
  where workspace_id = target_workspace and user_id = actor and role = 'tutor' for share;
  if not found then
    raise exception 'Workspace access denied';
  end if;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  update public.lessons set google_event_id = target_event, google_calendar_id = target_calendar
  where id = target_lesson and workspace_id = target_workspace;
  if not found then raise exception 'Lesson not found or access denied'; end if;
end;
$$;

revoke all on function public.server_create_booking(uuid, uuid, timestamptz, timestamptz, text, uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.server_create_lesson(uuid, uuid, uuid, timestamptz, timestamptz, text, text, uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.server_review_booking(uuid, uuid, uuid, text, text, uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.server_change_lesson(uuid, uuid, uuid, text, timestamptz, timestamptz, uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.server_resolve_cancellation(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.server_set_google_lesson_event(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.server_create_booking(uuid, uuid, timestamptz, timestamptz, text, uuid, timestamptz) to service_role;
grant execute on function public.server_create_lesson(uuid, uuid, uuid, timestamptz, timestamptz, text, text, uuid, timestamptz) to service_role;
grant execute on function public.server_review_booking(uuid, uuid, uuid, text, text, uuid, timestamptz) to service_role;
grant execute on function public.server_change_lesson(uuid, uuid, uuid, text, timestamptz, timestamptz, uuid, timestamptz) to service_role;
grant execute on function public.server_resolve_cancellation(uuid, uuid, uuid, text) to service_role;
grant execute on function public.server_set_google_lesson_event(uuid, uuid, uuid, text, text) to service_role;

-- END 202612090004_security_hardening.sql

commit;
