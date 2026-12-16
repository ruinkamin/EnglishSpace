-- Booking durations of 30/60/90/120 minutes.
-- server_create_booking previously forced the workspace default duration, so a
-- student who picked 90 or 120 minutes always got "Invalid booking duration".
-- This replaces the function only; no table or data is changed.
-- booking_no_overlap_bookings (exclusion constraint) keeps double booking impossible.

create or replace function public.server_create_booking(
  target_workspace uuid, actor uuid, target_start timestamptz, target_end timestamptz,
  target_message text, expected_tutor uuid, expected_updated_at timestamptz
)
returns uuid language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  target_student uuid;
  default_minutes integer;
  requested_minutes integer;
  result_id uuid;
begin
  select s.id into target_student from public.students s
  join public.workspace_members m on m.workspace_id = s.workspace_id and m.user_id = s.auth_user_id
  where s.workspace_id = target_workspace and s.auth_user_id = actor and m.role = 'student'
  for share of s, m;
  if target_student is null then raise exception 'Workspace access denied'; end if;

  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform pg_advisory_xact_lock(hashtext(target_workspace::text));

  select lesson_minutes into default_minutes from public.workspace_settings where workspace_id = target_workspace;
  requested_minutes := round(extract(epoch from (target_end - target_start)) / 60)::integer;
  if requested_minutes not in (30, 60, 90, 120) then
    raise exception 'Invalid booking duration';
  end if;

  perform public.server_assert_calendar_snapshot(target_workspace, expected_tutor, expected_updated_at);

  insert into public.bookings (workspace_id, student_id, starts_at, ends_at, status, student_message)
  values (target_workspace, target_student, target_start, target_end, 'pending',
          left(coalesce(target_message, ''), 1000))
  returning id into result_id;
  return result_id;
end;
$$;

revoke all on function public.server_create_booking(uuid, uuid, timestamptz, timestamptz, text, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.server_create_booking(uuid, uuid, timestamptz, timestamptz, text, uuid, timestamptz) to service_role;
