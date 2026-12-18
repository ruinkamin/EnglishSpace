-- 014: Student balance ledger for payments, top-ups, lesson charges, refunds and adjustments.
-- Additive only: existing payments, confirmations, lessons and attendance are preserved and
-- backfilled into the ledger once (idempotent keys), so no data is rewritten or deleted.

-- 1. Payment confirmations: currency, receipt file and review metadata.
alter table public.payment_confirmations
  add column if not exists currency text not null default 'UAH',
  add column if not exists receipt_path text not null default '',
  add column if not exists review_note text not null default '',
  add column if not exists reviewed_at timestamptz,
  add column if not exists payment_id uuid references public.payments(id) on delete set null;

alter table public.payments
  add column if not exists method text not null default 'manual',
  add column if not exists confirmation_id uuid,
  add column if not exists refund_reason text not null default '',
  add column if not exists refunded_at timestamptz;

-- 2. Append-only ledger. amount is signed: positive credits the student's balance,
--    negative debits it (lesson charge, refund of a top-up).
create table if not exists public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  student_id uuid not null,
  kind text not null check (kind in ('topup', 'lesson_charge', 'lesson_reversal', 'refund', 'adjustment')),
  amount numeric(12, 2) not null check (amount <> 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  description text not null default '',
  lesson_id uuid,
  payment_id uuid references public.payments(id) on delete set null,
  confirmation_id uuid references public.payment_confirmations(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  idempotency_key text not null,
  unique (workspace_id, idempotency_key),
  foreign key (student_id, workspace_id)
    references public.students(id, workspace_id) on delete cascade
);

create index if not exists ledger_entries_workspace_created_idx
  on public.ledger_entries(workspace_id, created_at desc);
create index if not exists ledger_entries_student_idx
  on public.ledger_entries(student_id, currency);
create index if not exists ledger_entries_lesson_idx
  on public.ledger_entries(lesson_id);

alter table public.ledger_entries enable row level security;

drop policy if exists "Tutors and students read ledger" on public.ledger_entries;
create policy "Tutors and students read ledger"
  on public.ledger_entries for select to authenticated
  using (public.is_workspace_tutor(workspace_id) or public.is_student_for(student_id) or public.is_parent_of(student_id));

revoke all on public.ledger_entries from public, anon, authenticated;
grant select on public.ledger_entries to authenticated;

-- 3. Internal helpers (not callable by API roles).
create or replace function public.ledger_student_price(target_student uuid, target_workspace uuid)
returns numeric
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select lesson_price from public.students
      where id = target_student and workspace_id = target_workspace
        and lesson_price is not null and lesson_price > 0),
    (select price_per_lesson from public.workspace_settings
      where workspace_id = target_workspace and price_per_lesson > 0),
    0::numeric
  );
$$;

create or replace function public.ledger_workspace_currency(target_workspace uuid)
returns text
language sql stable security definer
set search_path = public, pg_temp
as $$
  select case
    when ws.currency in ('UAH', 'USD', 'EUR') then ws.currency
    else 'UAH'
  end
  from (select 1) one
  left join public.workspace_settings ws on ws.workspace_id = target_workspace;
$$;

create or replace function public.ledger_insert_entry(
  target_workspace uuid,
  target_student uuid,
  entry_kind text,
  entry_amount numeric,
  entry_currency text,
  entry_description text,
  target_lesson uuid,
  target_payment uuid,
  target_confirmation uuid,
  actor uuid,
  idem_key text
) returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare new_id uuid;
begin
  insert into public.ledger_entries (
    workspace_id, student_id, kind, amount, currency, description,
    lesson_id, payment_id, confirmation_id, created_by, idempotency_key
  ) values (
    target_workspace, target_student, entry_kind, entry_amount, entry_currency,
    left(coalesce(entry_description, ''), 500), target_lesson, target_payment,
    target_confirmation, actor, idem_key
  )
  on conflict (workspace_id, idempotency_key) do nothing
  returning id into new_id;
  if new_id is null then
    select id into new_id from public.ledger_entries
      where workspace_id = target_workspace and idempotency_key = idem_key;
  end if;
  return new_id;
end;
$$;

revoke all on function public.ledger_student_price(uuid, uuid) from public, anon, authenticated;
revoke all on function public.ledger_workspace_currency(uuid) from public, anon, authenticated;
revoke all on function public.ledger_insert_entry(uuid, uuid, text, numeric, text, text, uuid, uuid, uuid, uuid, text) from public, anon, authenticated;

-- 4. Confirmed payments credit the ledger exactly once; refund/delete reverses that credit.
create or replace function public.ledger_sync_payment()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'confirmed' then
      perform public.ledger_insert_entry(
        new.workspace_id, new.student_id, 'topup', new.amount, new.currency,
        coalesce(nullif(new.description, ''), 'Payment'), null, new.id, new.confirmation_id,
        new.created_by, 'payment:' || new.id::text
      );
    end if;
  elsif tg_op = 'UPDATE' then
    if old.status is distinct from new.status then
      if old.status = 'confirmed' and new.status in ('refunded', 'rejected') then
        perform public.ledger_insert_entry(
          new.workspace_id, new.student_id, 'refund', -old.amount, old.currency,
          coalesce(nullif(new.refund_reason, ''), 'Payment refunded'), null, null,
          new.confirmation_id, auth.uid(), 'payment:' || new.id::text || ':refund'
        );
      elsif old.status <> 'confirmed' and new.status = 'confirmed' then
        perform public.ledger_insert_entry(
          new.workspace_id, new.student_id, 'topup', new.amount, new.currency,
          coalesce(nullif(new.description, ''), 'Payment'), null, new.id, new.confirmation_id,
          auth.uid(), 'payment:' || new.id::text
        );
      end if;
    end if;
  elsif tg_op = 'DELETE' then
    if old.status = 'confirmed' then
      perform public.ledger_insert_entry(
        old.workspace_id, old.student_id, 'refund', -old.amount, old.currency,
        'Payment deleted', null, null, old.confirmation_id, auth.uid(),
        'payment:' || old.id::text || ':deleted'
      );
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists payments_ledger_sync on public.payments;
create trigger payments_ledger_sync
  after insert or update or delete on public.payments
  for each row execute function public.ledger_sync_payment();

-- 5. Attended lessons debit one lesson price from the student's balance (idempotent).
create or replace function public.ledger_sync_lesson_charge(target_lesson uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  les public.lessons%rowtype;
  att_status text;
  price numeric;
  net_amount numeric;
  charge_count integer;
  reversal_count integer;
begin
  select * into les from public.lessons where id = target_lesson for update;
  if not found then return; end if;

  select status into att_status from public.attendance where lesson_id = les.id;
  select coalesce(sum(amount), 0) into net_amount
    from public.ledger_entries
    where workspace_id = les.workspace_id and lesson_id = les.id
      and kind in ('lesson_charge', 'lesson_reversal');

  if att_status = 'attended' and les.status <> 'cancelled' then
    if net_amount = 0 then
      price := public.ledger_student_price(les.student_id, les.workspace_id);
      if price > 0 then
        select count(*) into charge_count from public.ledger_entries
          where workspace_id = les.workspace_id and lesson_id = les.id and kind = 'lesson_charge';
        perform public.ledger_insert_entry(
          les.workspace_id, les.student_id, 'lesson_charge', -price,
          public.ledger_workspace_currency(les.workspace_id), 'Lesson charge',
          les.id, null, null, auth.uid(),
          'lesson:' || les.id::text || ':charge:' || (charge_count + 1)::text
        );
      end if;
    end if;
  elsif net_amount < 0 then
    select count(*) into reversal_count from public.ledger_entries
      where workspace_id = les.workspace_id and lesson_id = les.id and kind = 'lesson_reversal';
    perform public.ledger_insert_entry(
      les.workspace_id, les.student_id, 'lesson_reversal', -net_amount,
      public.ledger_workspace_currency(les.workspace_id), 'Lesson charge reversed',
      les.id, null, null, auth.uid(),
      'lesson:' || les.id::text || ':reversal:' || (reversal_count + 1)::text
    );
  end if;
end;
$$;

create or replace function public.ledger_attendance_trigger()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform public.ledger_sync_lesson_charge(coalesce(new.lesson_id, old.lesson_id));
  return coalesce(new, old);
end;
$$;

create or replace function public.ledger_lesson_status_trigger()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform public.ledger_sync_lesson_charge(new.id);
  return new;
end;
$$;

create or replace function public.ledger_lesson_delete_trigger()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  net_amount numeric;
  reversal_count integer;
begin
  select coalesce(sum(amount), 0) into net_amount
    from public.ledger_entries
    where workspace_id = old.workspace_id and lesson_id = old.id
      and kind in ('lesson_charge', 'lesson_reversal');
  if net_amount < 0 then
    select count(*) into reversal_count from public.ledger_entries
      where workspace_id = old.workspace_id and lesson_id = old.id and kind = 'lesson_reversal';
    perform public.ledger_insert_entry(
      old.workspace_id, old.student_id, 'lesson_reversal', -net_amount,
      public.ledger_workspace_currency(old.workspace_id), 'Lesson deleted',
      old.id, null, null, auth.uid(),
      'lesson:' || old.id::text || ':reversal:' || (reversal_count + 1)::text
    );
  end if;
  return old;
end;
$$;

drop trigger if exists attendance_ledger_sync on public.attendance;
create trigger attendance_ledger_sync
  after insert or update or delete on public.attendance
  for each row execute function public.ledger_attendance_trigger();

drop trigger if exists lessons_ledger_status on public.lessons;
create trigger lessons_ledger_status
  after update of status on public.lessons
  for each row when (old.status is distinct from new.status)
  execute function public.ledger_lesson_status_trigger();

drop trigger if exists lessons_ledger_delete on public.lessons;
create trigger lessons_ledger_delete
  before delete on public.lessons
  for each row execute function public.ledger_lesson_delete_trigger();

revoke all on function public.ledger_sync_payment() from public, anon, authenticated;
revoke all on function public.ledger_sync_lesson_charge(uuid) from public, anon, authenticated;
revoke all on function public.ledger_attendance_trigger() from public, anon, authenticated;
revoke all on function public.ledger_lesson_status_trigger() from public, anon, authenticated;
revoke all on function public.ledger_lesson_delete_trigger() from public, anon, authenticated;

-- 6. Payment confirmation review: locks the row, credits the ledger (via the payments trigger)
--    exactly once and links the created payment back to the confirmation.
create or replace function public.ledger_review_confirmation_internal(
  target_confirmation uuid, decision text, actor uuid
) returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  conf public.payment_confirmations%rowtype;
  created_payment uuid;
  amount_currency text;
begin
  if decision not in ('confirmed', 'rejected') then
    raise exception 'Invalid payment decision';
  end if;
  if actor is null then
    raise exception 'Authentication required';
  end if;

  select * into conf from public.payment_confirmations where id = target_confirmation for update;
  if not found then
    raise exception 'Payment confirmation not found';
  end if;
  if not exists (
    select 1 from public.workspace_members
    where workspace_id = conf.workspace_id and user_id = actor and role = 'tutor'
  ) then
    raise exception 'Payment confirmation not found or access denied';
  end if;

  -- Repeated or concurrent presses never create a second payment.
  if conf.status <> 'pending' then
    return conf.payment_id;
  end if;

  update public.payment_confirmations
    set status = decision, reviewed_by = actor, reviewed_at = now()
    where id = conf.id;

  if decision = 'confirmed' then
    amount_currency := case when conf.currency in ('UAH', 'USD', 'EUR') then conf.currency
      else public.ledger_workspace_currency(conf.workspace_id) end;
    insert into public.payments (
      workspace_id, student_id, amount, currency, status, description, paid_at,
      created_by, method, confirmation_id
    ) values (
      conf.workspace_id, conf.student_id, conf.amount, amount_currency, 'confirmed',
      coalesce(nullif(conf.details, ''), 'Payment confirmation'), now(), actor, 'receipt', conf.id
    ) returning id into created_payment;
    update public.payment_confirmations set payment_id = created_payment where id = conf.id;
  end if;
  return created_payment;
end;
$$;

revoke all on function public.ledger_review_confirmation_internal(uuid, text, uuid) from public, anon, authenticated;

create or replace function public.review_payment_confirmation(
  target_confirmation uuid, decision text
) returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  return public.ledger_review_confirmation_internal(target_confirmation, decision, auth.uid());
end;
$$;

revoke all on function public.review_payment_confirmation(uuid, text) from public, anon;
grant execute on function public.review_payment_confirmation(uuid, text) to authenticated;

-- Used by the Telegram webhook (service role) with the linked tutor id as actor.
create or replace function public.server_review_payment_confirmation(
  target_confirmation uuid, decision text, actor uuid
) returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  return public.ledger_review_confirmation_internal(target_confirmation, decision, actor);
end;
$$;

revoke all on function public.server_review_payment_confirmation(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.server_review_payment_confirmation(uuid, text, uuid) to service_role;

-- 7. Tutor-only refund of a confirmed payment (reverses the ledger credit via trigger).
create or replace function public.server_refund_payment(target_payment uuid, reason text)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare p public.payments%rowtype;
begin
  if coalesce(trim(reason), '') = '' then
    raise exception 'Refund reason is required';
  end if;
  select * into p from public.payments where id = target_payment for update;
  if not found or not public.is_workspace_tutor(p.workspace_id) then
    raise exception 'Payment not found or access denied';
  end if;
  if p.status = 'refunded' then return 'already_refunded'; end if;
  if p.status <> 'confirmed' then
    raise exception 'Only confirmed payments can be refunded';
  end if;
  update public.payments
    set status = 'refunded', refund_reason = left(trim(reason), 500), refunded_at = now()
    where id = p.id;
  return 'refunded';
end;
$$;

revoke all on function public.server_refund_payment(uuid, text) from public, anon, authenticated;
grant execute on function public.server_refund_payment(uuid, text) to authenticated;

-- 8. Tutor-only balance adjustment (positive = bonus/correction, negative = write-off).
create or replace function public.server_add_ledger_adjustment(
  target_student uuid, delta_amount numeric, target_currency text, note text
) returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare st public.students%rowtype;
declare normalized_currency text := upper(trim(coalesce(target_currency, '')));
begin
  if delta_amount is null or delta_amount = 0 then
    raise exception 'Adjustment amount must not be zero';
  end if;
  if abs(delta_amount) > 1000000 then
    raise exception 'Adjustment amount is too large';
  end if;
  if coalesce(trim(note), '') = '' then
    raise exception 'Adjustment note is required';
  end if;
  if normalized_currency not in ('UAH', 'USD', 'EUR') then
    raise exception 'Unsupported currency';
  end if;
  select * into st from public.students where id = target_student;
  if not found or not public.is_workspace_tutor(st.workspace_id) then
    raise exception 'Student not found or access denied';
  end if;
  return public.ledger_insert_entry(
    st.workspace_id, st.id, 'adjustment', round(delta_amount, 2), normalized_currency,
    trim(note), null, null, null, auth.uid(),
    'adjustment:' || gen_random_uuid()::text
  );
end;
$$;

revoke all on function public.server_add_ledger_adjustment(uuid, numeric, text, text) from public, anon, authenticated;
grant execute on function public.server_add_ledger_adjustment(uuid, numeric, text, text) to authenticated;

-- 9. Tighten confirmation writes: students may only create pending rows; review goes through RPC.
drop policy if exists "Students create payment confirmations" on public.payment_confirmations;
create policy "Students create payment confirmations"
  on public.payment_confirmations for insert to authenticated
  with check (
    status = 'pending'
    and reviewed_by is null
    and reviewed_at is null
    and payment_id is null
    and review_note = ''
    and currency in ('UAH', 'USD', 'EUR')
    and public.is_student_for(student_id)
  );
revoke update, delete on public.payment_confirmations from authenticated;

-- 10. Private receipts bucket and storage policies (path: workspaceId/studentId/file).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payment-receipts', 'payment-receipts', false, 10485760,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
)
on conflict (id) do nothing;

drop policy if exists "Students upload their payment receipts" on storage.objects;
create policy "Students upload their payment receipts"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'payment-receipts'
    and exists (
      select 1 from public.students s
      where s.id::text = (storage.foldername(name))[2]
        and s.workspace_id::text = (storage.foldername(name))[1]
        and s.auth_user_id = auth.uid()
    )
  );

drop policy if exists "Tutors and students read payment receipts" on storage.objects;
create policy "Tutors and students read payment receipts"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'payment-receipts'
    and exists (
      select 1 from public.students s
      where s.id::text = (storage.foldername(name))[2]
        and s.workspace_id::text = (storage.foldername(name))[1]
        and (
          public.is_workspace_tutor(s.workspace_id)
          or s.auth_user_id = auth.uid()
          or public.is_parent_of(s.id)
        )
    )
  );

-- 11. Backfill existing data once: confirmed payments become top-ups; already attended
--     lessons become charges (matching the previous "paid total minus attended" balance).
insert into public.ledger_entries (
  workspace_id, student_id, kind, amount, currency, description,
  payment_id, confirmation_id, created_by, created_at, idempotency_key
)
select p.workspace_id, p.student_id, 'topup', p.amount, p.currency,
  coalesce(nullif(p.description, ''), 'Payment'), p.id, p.confirmation_id,
  p.created_by, coalesce(p.paid_at, p.created_at), 'payment:' || p.id::text
from public.payments p
where p.status = 'confirmed'
on conflict (workspace_id, idempotency_key) do nothing;

insert into public.ledger_entries (
  workspace_id, student_id, kind, amount, currency, description,
  lesson_id, created_by, created_at, idempotency_key
)
select a.workspace_id, a.student_id, 'lesson_charge',
  -public.ledger_student_price(a.student_id, a.workspace_id),
  public.ledger_workspace_currency(a.workspace_id),
  'Lesson charge (migrated)', l.id, null,
  coalesce(l.starts_at, a.marked_at), 'lesson:' || l.id::text || ':charge:1'
from public.attendance a
join public.lessons l on l.id = a.lesson_id and l.workspace_id = a.workspace_id
where a.status = 'attended'
  and l.status <> 'cancelled'
  and public.ledger_student_price(a.student_id, a.workspace_id) > 0
on conflict (workspace_id, idempotency_key) do nothing;
