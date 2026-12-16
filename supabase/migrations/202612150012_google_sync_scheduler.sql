-- Automatic Google Calendar synchronization.
-- Additive only: no table is dropped, no existing row is modified, no column is removed.

-- Lists every connected workspace so the scheduled job can sync it without a user session.
create or replace function public.server_google_calendar_connections()
returns table (
  workspace_id uuid,
  tutor_user_id uuid,
  timezone text,
  selected_calendar_id text
)
language sql security definer
set search_path = public, pg_temp
as $$
  select c.workspace_id, c.tutor_user_id, w.timezone, c.selected_calendar_id
  from public.google_calendar_connections c
  join public.workspaces w on w.id = c.workspace_id
  where c.connection_status = 'connected'
  order by c.updated_at;
$$;

revoke all on function public.server_google_calendar_connections() from public, anon, authenticated;
grant execute on function public.server_google_calendar_connections() to service_role;

-- Sync-state write that works from the scheduled job (no auth.uid() available there).
create or replace function public.server_update_google_sync_state(
  target_workspace uuid,
  target_tutor uuid,
  target_status text,
  target_error text,
  mark_synced boolean default false
)
returns void language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if target_status not in ('connected', 'error', 'reauthorization_required') then
    raise exception 'Invalid Google Calendar synchronization state';
  end if;

  update public.google_calendar_connections
  set connection_status = target_status,
      last_error = left(coalesce(target_error, ''), 1000),
      last_synced_at = case when mark_synced then now() else last_synced_at end,
      updated_at = now()
  where workspace_id = target_workspace
    and tutor_user_id = target_tutor;
end;
$$;

revoke all on function public.server_update_google_sync_state(uuid, uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.server_update_google_sync_state(uuid, uuid, text, text, boolean) to service_role;

-- Applies a change made in Google Calendar to a lesson. Runs with service-role
-- rights because authenticated users hold no UPDATE grant on public.lessons, and
-- a scheduled job has no session. The exclusion constraint on lessons still
-- rejects overlapping times, which the caller reports as a conflict.
create or replace function public.server_apply_google_lesson_change(
  target_workspace uuid,
  actor uuid,
  target_lesson uuid,
  target_start timestamptz,
  target_end timestamptz,
  target_status text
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

  update public.lessons
  set starts_at = coalesce(target_start, starts_at),
      ends_at = coalesce(target_end, ends_at),
      status = coalesce(target_status, status),
      updated_at = now()
  where id = target_lesson and workspace_id = target_workspace;

  if not found then
    raise exception 'Lesson not found or access denied';
  end if;
end;
$$;

revoke all on function public.server_apply_google_lesson_change(uuid, uuid, uuid, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.server_apply_google_lesson_change(uuid, uuid, uuid, timestamptz, timestamptz, text) to service_role;
