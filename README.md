# English Space

English Space is a learning workspace for English tutors and their students. English is the default interface language; users can choose Ukrainian, Russian, German, Polish, or Spanish. The selected language is saved per account, while visitors without an account keep their choice locally. User-created content is not automatically translated.

The app includes invitations, lessons and booking requests, homework, vocabulary, payments, private tutor notes, reports, internal messages, and a private teaching-material library.

## Requirements

- Node.js 20.9 or newer
- A Supabase project
- Optional: an OpenAI API key for tutor-reviewed AI drafts

## Local setup

1. Install dependencies:

   ```sh
   npm install
   ```

2. Copy `.env.example` to `.env.local` and set:

   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `NEXT_PUBLIC_SITE_URL=http://localhost:3000`

   The Supabase anon/publishable key is intended for browser use. Never put a Supabase `service_role` key in this application.

3. Apply [`supabase/migrations/202612090001_initial_schema.sql`](./supabase/migrations/202612090001_initial_schema.sql), [`supabase/migrations/202612090002_localization.sql`](./supabase/migrations/202612090002_localization.sql), and [`supabase/migrations/202612090003_google_calendar_oauth.sql`](./supabase/migrations/202612090003_google_calendar_oauth.sql) in order in the Supabase SQL Editor, or link the Supabase CLI to the project and run `supabase db push`. The migrations create the schema, access policies, private Storage bucket, signup triggers, localization fields, and tutor-owned Google Calendar connection storage.

4. In Supabase Authentication settings, enable the email/password provider. Add `http://localhost:3000/auth/callback` and your deployed `/auth/callback` URL to the allowed redirect URLs, and set the corresponding site URL.

5. Start the app:

   ```sh
   npm run dev
   ```

   The tutor signup flow creates a workspace. Students join through a time-limited invitation link/code created by a tutor.

## Optional integrations

- **Google Calendar:** configure `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and `APP_ENCRYPTION_KEY` on the server. Create a Google OAuth web client, enable the Google Calendar API, and add the exact callback URI (`/api/integrations/google/callback`) to its authorized redirect URIs. Generate a 32-byte encryption key (for example, `openssl rand -base64 32`). Each tutor authorizes their own Google account, chooses a calendar in Settings, and can reconnect, disconnect, or retry synchronization independently. OAuth tokens are encrypted at rest and are never sent to client components. Students can book only during database-validated tutor availability and the server also checks that tutor's selected Google Calendar for busy periods. Google event writes are skipped for read-only calendars; the internal calendar remains available without Google.
- **AI drafts:** set `OPENAI_API_KEY` and, optionally, `OPENAI_MODEL`. Enable AI in workspace settings and separately allow it on a student's profile before using a checker or transcript analysis. Responses are saved as tutor-only drafts for review; AI is not an authoritative grade. The configured provider receives the submitted text or image for processing.

Keep all secret values in server-side environment configuration. Never commit `.env.local`.

## Validation

```sh
npm run lint
npm run typecheck
npm run build
```

The migrations have not been applied to a live Supabase project as part of this source setup. Validate them in a disposable Supabase project before production use. Configure automated database and Storage backups and test a restore before storing real student data.
