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
