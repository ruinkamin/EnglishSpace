-- Migration 006: simplified public Google Calendar display.
-- Stores only the public calendar id derived from an ordinary
-- calendar.google.com link (cid=/src=). The app renders the standard
-- Google Calendar Embed URL in an iframe; no OAuth and no secret feed
-- are required for display. Incremental only: no tables dropped, no
-- existing data rewritten.

alter table public.workspaces
  add column if not exists public_calendar_id text;
