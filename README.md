# English Space

English Space is a learning workspace for English tutors and their students. The interface defaults to English and supports Ukrainian, Russian, German, Polish and Spanish. Language preferences are per account; user-created content is not automatically translated.

## Status and safety

**Use a new, disposable Supabase project for testing only. Do not deploy or store real student data yet.**

The four migrations and representative authorization tests run against a temporary PostgreSQL 17 server with simulated Supabase Auth and Storage objects. They have not been tested against a real Supabase project and do not constitute a complete security audit.

- Migration 004 moves encrypted Google tokens to a private schema, removes the client-accessible credential RPCs, and restricts credential and scheduling mutations to server-only functions. The server verifies the caller's membership, and scheduling functions recheck membership and serialize changes per workspace. The service-role key bypasses RLS and must remain exclusively on the trusted server.
- Connected calendars fail closed if Google is unavailable or the connection changes during a check. External Google Calendar writes are not part of a PostgreSQL transaction: a Google event can still be added after a free/busy check and before a booking commits. Synchronization after a database commit can also fail and is reported as a warning.
- Signed file URLs are bearer links valid for up to 10 minutes; previously issued links remain valid until expiry even if membership is revoked.
- Real Supabase Auth, email delivery, Storage, deployed RLS, Google OAuth and multi-tutor synchronization have not been verified end to end. Test them with isolated accounts before production.

Leave Google credentials unset and do not connect real Google accounts. The internal calendar works without a Google connection, but server-side booking operations require the test project's server-only service-role key.

## Requirements

- Node.js 20.9 or newer and npm.
- A new Supabase project for testing.
- Optional: an OpenAI API key for tutor-reviewed AI drafts. The provider receives submitted text or images.

## Supabase setup using the dashboard

These steps are for a **fresh, dedicated test project**. The combined script refuses to run when it detects existing users, public relations or non-extension functions, a private schema, the `workspace-files` bucket, or user-defined `auth.users` triggers. It is not an upgrade script and must not be used on a populated or shared project; existing users require a reviewed migration plan and a tested backup.

1. In the [Supabase dashboard](https://supabase.com/dashboard), create a new project and wait until it is ready. Make sure the project selector shows this test project for every step below.
2. Open **SQL Editor**, create a query, paste the complete contents of [`english_space_fresh_setup.sql`](./supabase/english_space_fresh_setup.sql), and run the entire file once. It contains migrations 001, 002, 003 and 004 unmodified and in order within one transaction. Migration 004 follows 003 immediately; never run 003 separately without 004. On error, stop and investigate rather than rerunning blindly. SQL Editor execution does not register Supabase CLI migration history; reconcile that history before using `supabase db push`.
3. In **Table Editor**, confirm that tables such as `profiles`, `workspaces`, `workspace_members`, `students`, `lessons`, `bookings` and `google_calendar_connections` exist. In **Storage**, confirm that `workspace-files` exists and is **private**. Migration 001 creates the bucket, policies, indexes and triggers; do not create a public bucket. The bucket has a 20 MiB file limit and an allowlist of file types.
4. In **Authentication → Sign In / Providers**, enable email/password sign-in. Under **Authentication → URL Configuration**, set the Site URL to your public origin (for example `https://english-space-indol.vercel.app`) and add both that origin's `/auth/callback` and `http://localhost:3000/auth/callback` to the redirect allowlist. Supabase ignores any `emailRedirectTo` that is not allowlisted and falls back to the Site URL — a localhost Site URL in production sends confirmation links to localhost. If email confirmation is enabled, configure a suitable email delivery service and verify confirmation and password-reset emails; Supabase's default email service is restricted and is not intended for production. Open confirmation links in the browser that initiated signup.
5. Copy the project URL and **publishable key** (or legacy **anon** key) from the project's **Connect** dialog or **Project Settings → API / API Keys**. These values are intended for browser use. Separately locate the test project's server-only **service_role** key. This key bypasses RLS: never share it, use it as the anon key, or put it in `NEXT_PUBLIC_*`.
6. In the project directory, copy the example and edit the local file:

   ```sh
   cp .env.example .env.local
   ```

   Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or `NEXT_PUBLIC_SUPABASE_ANON_KEY`) and the server-only `SUPABASE_SERVICE_ROLE_KEY` to the corresponding values from step 5. If both public key variables are set, `NEXT_PUBLIC_SUPABASE_ANON_KEY` takes precedence. Keep `NEXT_PUBLIC_SITE_URL=http://localhost:3000`. Leave Google and OpenAI values empty for initial testing. `.env.local` is ignored by Git; do not share or commit it.
7. Install dependencies and start the application:

   ```sh
   npm install
   npm run dev
   ```

   Open `http://localhost:3000`. Register a test tutor; signup creates an internal workspace and membership automatically. Create a test student and invitation from that tutor account, then register the student with the invitation using the intended email address. With email confirmation enabled, complete it before signing in.
8. Create a second test tutor and student. Verify each tutor sees only their own records; students see only their own lessons, homework and assigned files; private notes remain tutor-only; and unassigned files cannot be downloaded. Exercise invite expiry, booking availability, storage uploads, confirmation and password reset. Test direct database API access as well as the UI. Investigate any unexpected access before using real data.

For any future non-local environment, set its `NEXT_PUBLIC_SITE_URL` to the actual HTTPS origin and separately add its exact `/auth/callback` URL to the Supabase redirect allowlist. Configure production email, backups, restore testing and security review before launch.

## Environment variables

All names are listed without credentials in [`.env.example`](./.env.example):

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL; required. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable or legacy anon key; required unless `NEXT_PUBLIC_SUPABASE_ANON_KEY` is set. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Alternative public key variable; takes precedence when both are set. |
| `SUPABASE_SERVICE_ROLE_KEY` | Required server-only Supabase service-role key; bypasses RLS. Never expose to clients. |
| `NEXT_PUBLIC_SITE_URL` | Fallback application origin for authentication redirects. Auth emails prefer the origin of the request, so production links use the deployed domain even if this is unset. Defaults to `http://localhost:3000`. |
| `AI_API_KEY` | Optional server-side key for AI drafts (Vercel Production). `OPENAI_API_KEY` is accepted as a fallback. |
| `OPENAI_API_KEY` | Legacy fallback name for the same OpenAI key. |
| `OPENAI_MODEL` | Optional AI model; defaults to `gpt-4.1-mini`. |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID; leave unset during initial testing. |
| `GOOGLE_CLIENT_SECRET` | Server-only Google OAuth secret; leave unset during initial testing. |
| `GOOGLE_REDIRECT_URI` | Google callback URI; defaults to `/api/integrations/google/callback` on the site origin. |
| `APP_ENCRYPTION_KEY` | Server-only token encryption key; exactly 32 bytes encoded as base64 or 64 hexadecimal characters. |

Google setup must not be used with real accounts yet. Later testing will require enabling the Google Calendar API, configuring the OAuth consent screen and test users as appropriate, and creating a web OAuth client with the exact callback URI, e.g. `http://localhost:3000/api/integrations/google/callback`. Generate a unique key locally with `openssl rand -base64 32`; store it securely and keep it stable across restarts. Losing or changing it makes existing encrypted tokens unreadable. Each tutor must authorize their own Google account; real OAuth has not yet been tested.

## Currency, teacher profile, student codes and iCal (migration 005)

Apply `supabase/migrations/202612090005_currency_profile_ical.sql` in the Supabase SQL editor (incremental, non-destructive). It restricts new currencies to UAH/USD/EUR, adds teacher profile fields and an `avatars` storage bucket, per-student lesson price/duration, a workspace student invitation code, and encrypted read-only iCal connections.

- Tutors manage name, photo, bio, teaching languages, specialization, student levels, default price and currency on **Profile** (`/dashboard/profile`), together with the invitation code students enter at registration. Payment reminder templates also support `{currency}` and `{price}`.
- Students registering with a code appear in the tutor's Students list marked "New student"; the tutor then sets their individual price, duration, level and goals.
- For Google Calendar, paste the secret iCal address from Google Calendar settings (Settings → your calendar → Integrate calendar) into **Settings** — not the `cid=` viewing link. Busy periods block new bookings; titles/details are never stored or shown. This is read-only and separate from the optional two-way Google OAuth sync.

## Validation

```sh
npm run lint
npm run typecheck
npm run build
npm run test:security
```

The security suite starts an isolated PostgreSQL server using development dependencies, temporary files and a local port; it requires a supported platform and a non-root user. Its mocked Auth, Storage and Google responses cannot prove behavior of the hosted services.


## Google Calendar OAuth (full two-way sync)

Lessons created or changed in English Space are created/updated in the tutor Google Calendar
(title includes the student name; description stores Student/Lesson IDs and the student code;
private extended properties keep englishSpaceLessonId / englishSpaceStudentId / englishSpaceStudentCode).
Existing Google events can be linked by student code and start time from Settings.
Changes made directly in Google Calendar for events created by English Space are pulled back
with "Sync changes from Google". Embed/iCal remain view-only/busy import.

Required Vercel Environment Variables (Production):
- GOOGLE_CLIENT_ID
- GOOGLE_CLIENT_SECRET
- GOOGLE_TOKEN_ENCRYPTION_KEY (32-byte base64 key used for token encryption at rest)

Google Cloud Console setup:
1. Enable the Google Calendar API for the project.
2. Configure the OAuth consent screen (external) and publish the app if required.
3. Create an OAuth 2.0 Web application client.
4. Add this exact Authorized redirect URI:
   https://english-space-indol.vercel.app/api/integrations/google/callback
   (for local development: http://localhost:3000/api/integrations/google/callback)
5. Scopes requested by the app: calendar.calendarlist.readonly, calendar.events (read/write on the selected calendar).

Never commit GOOGLE_CLIENT_SECRET or the encryption key to GitHub or client code.

## Automatic Google Calendar sync

`vercel.json` schedules `/api/cron/google-calendar` once a day (the Hobby plan allows no more frequent cron); tutor dashboard pages also refresh in the background at most every 10 minutes. Add `CRON_SECRET` (any long random string) to Vercel Production and Preview; Vercel sends it automatically as the `Authorization: Bearer` header. The job pulls Google changes first (never overwriting a lesson edited locally since the last sync), then pushes lessons, and records failures in the connection status.

## Virtual classroom, AI insights, monthly progress, Monobank and Telegram (migration 013)

Apply `supabase/migrations/202612150013_classroom_insights_payments_telegram.sql` in the Supabase SQL editor (additive: new tables `lesson_whiteboards`, `lesson_insights`, `lesson_insight_shares`, `payment_invoices`, `telegram_links`, `telegram_link_codes`, RPC `server_complete_monobank_invoice`). It drops nothing and does not touch existing rows.

- **Virtual classroom**: every lesson has `/dashboard/lessons/<id>` with Google Meet link (from the lesson's `meeting_url`), collaborative whiteboard (saved per lesson, realtime via Supabase Realtime), timer, materials, vocabulary, notes, attendance and homework. Tutor-only whiteboard elements stay hidden from students.
- **AI Lesson Insights**: student profile → *AI insights* tab. Sources: pasted transcript or audio upload (max 4 MB). Uses `AI_API_KEY`/`OPENAI_API_KEY`. Reports are private to the tutor until "Share with student" is pressed; the shared copy never contains the teacher note. Selected vocabulary can be added to the student's existing dictionary (case/spacing-normalised duplicates are skipped). Pronunciation is only reported when audio was analysed. Google Meet recordings/transcripts require a Google Workspace account with the Meet REST API scopes; ordinary Gmail accounts do not provide them — use audio upload or pasted transcript instead.
- **Monthly progress**: student profile → *Progress* tab. Built only from real lessons, attendance, vocabulary, homework and AI insights; if there is not enough data the report says so. Drafts stay private until the tutor presses "Send to student".
- **Monobank payments**: `MONOBANK_ACQUIRING_TOKEN` (from Monobank's merchant cabinet, Internet Acquiring section). Student Payments page → "Pay now" creates an invoice via `POST https://api.monobank.ua/api/merchant/invoice/create` (amount = tutor's `price_per_lesson` × lesson count, never taken from the client). Webhook `POST /api/monobank/webhook` verifies `X-Sign` (base64 ECDSA SHA-256 ASN.1 DER signature over the raw request body bytes) against the public key from `GET https://api.monobank.ua/api/merchant/pubkey` (cached, refreshed when the key rotates), parses the body only after the signature passes, then re-reads the invoice status from Monobank and checks that it matches the stored invoice (invoiceId, amount in kopecks, currency UAH, reference). Only `success` creates a confirmed payment record, once (idempotent settlement). Cancel/failure/expiry release the reserved lesson count. `/api/monobank/return` only re-checks the status, it never credits by itself. Manual payments keep working unchanged.
- **Telegram bot**: set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET`, then register the webhook once: `curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" -d url=https://english-space-indol.vercel.app/api/telegram/webhook -d secret_token=$TELEGRAM_WEBHOOK_SECRET`. In Settings → Telegram the tutor presses "Connect Telegram" and sends `/start CODE` to the bot within 15 minutes. Notifications: new booking request (Confirm / Reject / Open buttons), cancellation request, reschedule, payment received, homework submitted, new message, new student joined. Every button press is authorised server-side against the linked workspace and re-checked for current status, so repeated presses do nothing. `/stop`, `/notify`, `/unlink` are available in the chat.
