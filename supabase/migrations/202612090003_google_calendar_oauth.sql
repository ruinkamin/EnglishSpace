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
