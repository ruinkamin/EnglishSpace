-- Additive migration: virtual classroom whiteboard, AI lesson insights,
-- monthly report content, Monobank invoices and Telegram linking.
-- No existing table, row or policy is removed or rewritten.

-- 1. Collaborative whiteboard per lesson (tutor and the lesson's student only).
create table if not exists public.lesson_whiteboards (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  lesson_id uuid not null unique,
  state jsonb not null default '{"elements":[]}'::jsonb,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (lesson_id, workspace_id, student_id)
    references public.lessons(id, workspace_id, student_id) on delete cascade
);

alter table public.lesson_whiteboards enable row level security;

create policy "Whiteboard participants read"
  on public.lesson_whiteboards for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));
create policy "Whiteboard participants insert"
  on public.lesson_whiteboards for insert to authenticated
  with check (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));
create policy "Whiteboard participants update"
  on public.lesson_whiteboards for update to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id))
  with check (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));

revoke all on public.lesson_whiteboards from public, anon, authenticated;
grant select, insert, update on public.lesson_whiteboards to authenticated;

-- 2. AI lesson insights: private to the tutor.
create table if not exists public.lesson_insights (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  lesson_id uuid not null,
  source text not null default 'transcript'
    check (source in ('transcript', 'audio', 'meet', 'manual')),
  transcript text not null default '',
  report jsonb not null default '{}'::jsonb,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade,
  foreign key (lesson_id, workspace_id)
    references public.lessons(id, workspace_id) on delete cascade
);
create index if not exists lesson_insights_student_idx
  on public.lesson_insights(student_id, created_at desc);
create index if not exists lesson_insights_lesson_idx
  on public.lesson_insights(lesson_id);

alter table public.lesson_insights enable row level security;

create policy "AI insights are private to tutors"
  on public.lesson_insights for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));

revoke all on public.lesson_insights from public, anon, authenticated;
grant select, insert, update, delete on public.lesson_insights to authenticated;

-- 3. Student-visible version of an insight: created only when the tutor shares it.
create table if not exists public.lesson_insight_shares (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  lesson_id uuid not null,
  insight_id uuid unique references public.lesson_insights(id) on delete set null,
  report jsonb not null default '{}'::jsonb,
  published_by uuid references auth.users(id) on delete set null,
  published_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade,
  foreign key (lesson_id, workspace_id)
    references public.lessons(id, workspace_id) on delete cascade
);
create index if not exists lesson_insight_shares_student_idx
  on public.lesson_insight_shares(student_id, published_at desc);

alter table public.lesson_insight_shares enable row level security;

create policy "Tutors manage shared insights"
  on public.lesson_insight_shares for all to authenticated
  using (public.is_workspace_tutor(workspace_id))
  with check (public.is_workspace_tutor(workspace_id));
create policy "Students read their shared insights"
  on public.lesson_insight_shares for select to authenticated
  using (public.is_student_for(student_id));

revoke all on public.lesson_insight_shares from public, anon, authenticated;
grant select, insert, update, delete on public.lesson_insight_shares to authenticated;

-- 4. Monthly progress reports: structured, editable content on the existing table.
alter table public.monthly_reports
  add column if not exists content jsonb not null default '{}'::jsonb,
  add column if not exists teacher_comment text not null default '',
  add column if not exists updated_at timestamptz not null default now();

-- 5. Monobank Internet Acquiring invoices.
create table if not exists public.payment_invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  created_by uuid not null references auth.users(id),
  lessons_count smallint not null check (lessons_count between 1 and 100),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  amount numeric(12, 2) not null check (amount > 0),
  currency text not null default 'UAH' check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'created'
    check (status in ('created', 'processing', 'success', 'failure', 'reversed', 'expired')),
  mono_invoice_id text unique,
  page_url text not null default '',
  failure_reason text not null default '',
  paid_at timestamptz,
  payment_id uuid references public.payments(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);
create index if not exists payment_invoices_student_idx
  on public.payment_invoices(student_id, created_at desc);

alter table public.payment_invoices enable row level security;

create policy "Tutors and students read payment invoices"
  on public.payment_invoices for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id));

revoke all on public.payment_invoices from public, anon, authenticated;
grant select on public.payment_invoices to authenticated;

-- Idempotent settlement: the first success creates exactly one confirmed payment.
create or replace function public.server_complete_monobank_invoice(
  target_invoice uuid, target_status text, target_reason text default ''
) returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare inv public.payment_invoices%rowtype;
declare new_payment uuid;
begin
  select * into inv from public.payment_invoices where id = target_invoice for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.status = 'success' then return 'already_paid'; end if;
  if target_status = 'success' then
    if inv.status in ('failure', 'reversed', 'expired') then return 'ignored'; end if;
    update public.payment_invoices set status = 'success', paid_at = now(), updated_at = now()
      where id = inv.id;
    insert into public.payments (
      workspace_id, student_id, amount, currency, status, description, paid_at, created_by
    ) values (
      inv.workspace_id, inv.student_id, inv.amount, inv.currency, 'confirmed',
      'Monobank: ' || inv.lessons_count || ' x ' || inv.unit_price || ' ' || inv.currency,
      now(), inv.created_by
    ) returning id into new_payment;
    update public.payment_invoices set payment_id = new_payment where id = inv.id;
    return 'paid';
  elsif target_status in ('failure', 'reversed', 'expired') then
    update public.payment_invoices
      set status = target_status, failure_reason = left(coalesce(target_reason, ''), 500), updated_at = now()
      where id = inv.id;
    return 'updated';
  elsif target_status = 'processing' then
    update public.payment_invoices set status = 'processing', updated_at = now() where id = inv.id;
    return 'updated';
  end if;
  return 'ignored';
end;
$$;

revoke all on function public.server_complete_monobank_invoice(uuid, text, text) from public, anon, authenticated;
grant execute on function public.server_complete_monobank_invoice(uuid, text, text) to service_role;

-- 6. Telegram bot link (teachers only; managed by the user, linked via one-time code).
create table if not exists public.telegram_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  telegram_chat_id bigint not null unique,
  telegram_username text not null default '',
  notifications_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, user_id)
);

alter table public.telegram_links enable row level security;

create policy "Users read their telegram link"
  on public.telegram_links for select to authenticated
  using (user_id = auth.uid());
create policy "Users update their telegram link"
  on public.telegram_links for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
create policy "Users delete their telegram link"
  on public.telegram_links for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.telegram_links from public, anon, authenticated;
grant select, update, delete on public.telegram_links to authenticated;

create table if not exists public.telegram_link_codes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  code text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.telegram_link_codes enable row level security;

create policy "Users read their link codes"
  on public.telegram_link_codes for select to authenticated
  using (user_id = auth.uid());
create policy "Users create their link codes"
  on public.telegram_link_codes for insert to authenticated
  with check (user_id = auth.uid() and workspace_id = (
    select workspace_id from public.workspace_members
    where user_id = auth.uid() and role = 'tutor' limit 1
  ));
create policy "Users delete their link codes"
  on public.telegram_link_codes for delete to authenticated
  using (user_id = auth.uid());

revoke all on public.telegram_link_codes from public, anon, authenticated;
grant select, insert, delete on public.telegram_link_codes to authenticated;
