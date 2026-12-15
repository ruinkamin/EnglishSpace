-- 005: currency restriction (UAH/USD/EUR defaults), teacher profile fields,
-- per-student lesson price/duration, workspace invitation code,
-- read-only Google Calendar iCal connections, avatars storage bucket.
-- Incremental only: no tables dropped, no data rewritten or converted.

alter table public.workspaces alter column currency set default 'UAH';
alter table public.workspace_settings alter column currency set default 'UAH';
alter table public.payments alter column currency set default 'UAH';

alter table public.workspaces
  add column if not exists student_invite_code text unique;

update public.workspaces
set student_invite_code = upper(substr(md5(id::text || random()::text), 1, 10))
where student_invite_code is null;

alter table public.profiles
  add column if not exists photo_url text not null default '',
  add column if not exists bio text not null default '',
  add column if not exists teaching_languages text not null default '',
  add column if not exists specialization text not null default '',
  add column if not exists student_levels text not null default '';

alter table public.students
  add column if not exists lesson_price numeric(12, 2)
    check (lesson_price is null or lesson_price >= 0),
  add column if not exists lesson_minutes smallint
    check (lesson_minutes is null or lesson_minutes between 15 and 240),
  add column if not exists needs_setup boolean not null default false;

create table if not exists public.ical_connections (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  encrypted_url text not null,
  status text not null default 'connected' check (status in ('connected', 'error')),
  last_error text not null default '',
  busy_periods jsonb not null default '[]'::jsonb,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.ical_connections enable row level security;

drop policy if exists "Tutors manage ical connections" on public.ical_connections;
create policy "Tutors manage ical connections"
  on public.ical_connections for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));

grant select, insert, update, delete on public.ical_connections to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars', 'avatars', true, 5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do nothing;

drop policy if exists "Avatars are publicly readable" on storage.objects;
create policy "Avatars are publicly readable"
  on storage.objects for select
  using (bucket_id = 'avatars');

drop policy if exists "Users manage their own avatar" on storage.objects;
create policy "Users manage their own avatar"
  on storage.objects for all to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Student signup: accept either a teacher workspace invitation code
-- (short code from the teacher profile) or a legacy per-student invite token.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
declare
  selected_role text := coalesce(new.raw_user_meta_data ->> 'role', 'tutor');
  selected_name text := coalesce(new.raw_user_meta_data ->> 'full_name', '');
  new_workspace_id uuid;
  code_workspace public.workspaces%rowtype;
  invite public.student_invites%rowtype;
  invite_code text := nullif(trim(new.raw_user_meta_data ->> 'invite_code'), '');
begin
  insert into public.profiles (id, full_name)
  values (new.id, selected_name);

  if selected_role = 'student' then
    -- Path 1: teacher workspace invitation code.
    if invite_code is not null and length(invite_code) >= 8 then
      select * into code_workspace
      from public.workspaces
      where student_invite_code is not null
        and upper(student_invite_code) = upper(invite_code)
      limit 1;
    end if;

    if found then
      insert into public.students (
        workspace_id, auth_user_id, student_code, full_name, email, needs_setup
      ) values (
        code_workspace.id,
        new.id,
        'STU-' || upper(substr(md5(new.id::text || random()::text), 1, 8)),
        nullif(trim(selected_name), ''),
        new.email,
        true
      );

      insert into public.workspace_members (workspace_id, user_id, role)
      values (code_workspace.id, new.id, 'student');

      perform public.emit_workspace_notification(
        code_workspace.id,
        (select user_id from public.workspace_members
         where workspace_id = code_workspace.id and role = 'tutor' limit 1),
        'Новый ученик присоединился',
        coalesce(nullif(trim(selected_name), ''), new.email, 'Ученик')
          || ' зарегистрировался по коду приглашения.',
        'student'
      );
    else
      -- Path 2: legacy per-student invite token (unchanged behaviour).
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
    end if;
  elsif selected_role = 'tutor' then
    insert into public.workspaces (name, created_by, student_invite_code)
    values (
      coalesce(nullif(trim(new.raw_user_meta_data ->> 'workspace_name'), ''), 'Моё пространство'),
      new.id,
      upper(substr(md5(new.id::text || random()::text), 1, 10))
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
