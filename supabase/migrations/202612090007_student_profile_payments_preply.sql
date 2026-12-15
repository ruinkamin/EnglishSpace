-- Migration 007: student weekly frequency & main book, teacher payment details,
-- homework book/page reference, optional Preply ICS busy cache.
-- Incremental only: no tables dropped, no existing data rewritten.

alter table public.students
  add column if not exists lessons_per_week smallint check (lessons_per_week is null or lessons_per_week between 1 and 4),
  add column if not exists main_book_id uuid;

alter table public.workspace_settings
  add column if not exists payment_details jsonb not null default '[]'::jsonb,
  add column if not exists preply_ics_encrypted text,
  add column if not exists preply_busy_periods jsonb,
  add column if not exists preply_last_synced_at timestamptz,
  add column if not exists preply_status text,
  add column if not exists preply_last_error text not null default '';

alter table public.homework
  add column if not exists library_item_id uuid,
  add column if not exists page_ref text not null default '';
