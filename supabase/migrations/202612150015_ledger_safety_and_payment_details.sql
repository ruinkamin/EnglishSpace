-- 015: Ledger safety fixes and structured payment details.
-- Additive only: replacements keep the same signatures, existing ledger rows and
-- payment details are preserved. Requires migration 014 (ledger) to be applied first.

-- 1. Ledger payment trigger:
--    * a payment confirmed again after a refund is credited again (new key),
--    * a second refund cycle is recorded (new key),
--    * deleting a student no longer fails on the ledger foreign key.
create or replace function public.ledger_sync_payment()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  topup_count integer;
  refund_count integer;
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
        select count(*) into refund_count from public.ledger_entries
          where workspace_id = new.workspace_id
            and idempotency_key like 'payment:' || new.id::text || ':refund%';
        perform public.ledger_insert_entry(
          new.workspace_id, new.student_id, 'refund', -old.amount, old.currency,
          coalesce(nullif(new.refund_reason, ''), 'Payment refunded'), null, null,
          new.confirmation_id, auth.uid(),
          'payment:' || new.id::text || ':refund' ||
            case when refund_count = 0 then '' else ':' || (refund_count + 1)::text end
        );
      elsif old.status <> 'confirmed' and new.status = 'confirmed' then
        select count(*) into topup_count from public.ledger_entries
          where workspace_id = new.workspace_id
            and idempotency_key like 'payment:' || new.id::text || '%'
            and kind = 'topup';
        perform public.ledger_insert_entry(
          new.workspace_id, new.student_id, 'topup', new.amount, new.currency,
          coalesce(nullif(new.description, ''), 'Payment'), null, new.id, new.confirmation_id,
          auth.uid(),
          'payment:' || new.id::text ||
            case when topup_count = 0 then '' else ':reconfirm:' || (topup_count + 1)::text end
        );
      end if;
    end if;
  elsif tg_op = 'DELETE' then
    if old.status = 'confirmed'
      and exists (
        select 1 from public.students s
        where s.id = old.student_id and s.workspace_id = old.workspace_id
      ) then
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

-- 2. Lesson charge sync: skip when the student is being deleted (cascade cleanup).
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
  if not exists (
    select 1 from public.students s
    where s.id = les.student_id and s.workspace_id = les.workspace_id
  ) then
    return;
  end if;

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

-- 3. Lesson delete trigger: skip reversal when the student is being deleted.
create or replace function public.ledger_lesson_delete_trigger()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  net_amount numeric;
  reversal_count integer;
begin
  if not exists (
    select 1 from public.students s
    where s.id = old.student_id and s.workspace_id = old.workspace_id
  ) then
    return old;
  end if;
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

revoke all on function public.ledger_sync_payment() from public, anon, authenticated;
revoke all on function public.ledger_sync_lesson_charge(uuid) from public, anon, authenticated;
revoke all on function public.ledger_lesson_delete_trigger() from public, anon, authenticated;

-- 4. Payment details: add the missing structured fields to existing entries.
--    Old `instructions` text is kept and copied into `purpose` when purpose is empty.
update public.workspace_settings
set payment_details = coalesce((
  select jsonb_agg(
    case
      when jsonb_typeof(item) = 'object' then item || jsonb_build_object(
        'card_number', coalesce(item ->> 'card_number', ''),
        'banka_link', coalesce(item ->> 'banka_link', ''),
        'purpose', coalesce(nullif(item ->> 'purpose', ''), item ->> 'instructions', '')
      )
      else item
    end
  )
  from jsonb_array_elements(payment_details) item
), '[]'::jsonb)
where payment_details is not null
  and jsonb_typeof(payment_details) = 'array'
  and exists (
    select 1 from jsonb_array_elements(payment_details) item
    where jsonb_typeof(item) = 'object'
      and not (item ? 'card_number' and item ? 'banka_link' and item ? 'purpose')
  );
