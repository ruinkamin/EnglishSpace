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
