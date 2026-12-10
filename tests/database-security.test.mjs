import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import EmbeddedPostgres from "embedded-postgres";

let pg;
let db;
let second;
let temporaryDir;
const tutor1 = "10000000-0000-0000-0000-000000000001";
const tutor2 = "10000000-0000-0000-0000-000000000002";
const student1 = "10000000-0000-0000-0000-000000000003";
const student2 = "10000000-0000-0000-0000-000000000004";
let workspace1;
let workspace2;
let studentRow1;
let studentRow2;
let storagePath;
let bookingId;
let homeworkId;

const supabaseFixture = `
  create schema auth;
  create schema storage;
  create schema extensions;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema auth, storage to authenticated, service_role;
  grant execute on function auth.uid() to authenticated, service_role;
  create table storage.buckets (
    id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
  );
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant select, insert, update, delete on storage.objects to authenticated;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1)-1]
  $$;
`;

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return Promise.resolve(/\.tsx?$/.test(entry.name) ? [path] : []);
  }));
  return files.flat();
}

async function role(name, user = "") {
  await db.exec(`reset role; set role ${name}`);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
}

before(async () => {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  temporaryDir = await mkdtemp(join(tmpdir(), "english-space-security-"));
  pg = new EmbeddedPostgres({
    databaseDir: join(temporaryDir, "data"),
    user: "security_test",
    password: randomBytes(24).toString("base64url"),
    port,
    persistent: true,
    postgresFlags: ["-h", "127.0.0.1", "-k", temporaryDir],
    onLog: () => {},
    onError: (error) => console.error("Temporary PostgreSQL:", error),
  });
  await pg.initialise();
  await pg.start();
  db = pg.getPgClient();
  second = pg.getPgClient();
  await Promise.all([db.connect(), second.connect()]);
  db.exec = (sql) => db.query(sql);
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    ${supabaseFixture}
  `);
  for (const migration of [
    "202612090001_initial_schema.sql",
    "202612090002_localization.sql",
    "202612090003_google_calendar_oauth.sql",
  ]) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), "utf8"));
  }
  await db.query(`insert into auth.users values
    ($1, 'tutor1@example.invalid', '{"role":"tutor"}'),
    ($2, 'tutor2@example.invalid', '{"role":"tutor"}')`, [tutor1, tutor2]);
  const workspaces = await db.query("select id, created_by from public.workspaces order by created_by");
  workspace1 = workspaces.rows[0].id;
  workspace2 = workspaces.rows[1].id;
  await db.query("update public.workspaces set timezone = 'UTC' where id in ($1, $2)", [workspace1, workspace2]);
  const students = await db.query(`insert into public.students (workspace_id, student_code, full_name)
    values ($1, 's1', 'Student one'), ($1, 's2', 'Student two') returning id, student_code`, [workspace1]);
  studentRow1 = students.rows.find((row) => row.student_code === "s1").id;
  studentRow2 = students.rows.find((row) => row.student_code === "s2").id;
  await db.query(`insert into public.student_invites (workspace_id, student_id, token_hash, expires_at, created_by)
    values
      ($1, $2, encode(extensions.digest('invitation-0000000000000001', 'sha256'), 'hex'), now() + interval '1 day', $4),
      ($1, $3, encode(extensions.digest('invitation-0000000000000002', 'sha256'), 'hex'), now() + interval '1 day', $4)`,
  [workspace1, studentRow1, studentRow2, tutor1]);
  await db.query(`insert into auth.users values
    ($1, 'student1@example.invalid', '{"role":"student","invite_code":"invitation-0000000000000001"}'),
    ($2, 'student2@example.invalid', '{"role":"student","invite_code":"invitation-0000000000000002"}')`,
  [student1, student2]);
  await db.query(`insert into public.student_private_notes (workspace_id, student_id, author_id, body)
    values ($1, $2, $3, 'private note')`, [workspace1, studentRow2, tutor1]);
  await db.query(`insert into public.ai_reports (workspace_id, student_id, report_type, created_by)
    values ($1, $2, 'homework_check', $3)`, [workspace1, studentRow2, tutor1]);
  homeworkId = (await db.query(`insert into public.homework (workspace_id, student_id, title, created_by)
    values ($1, $2, 'Assignment', $3) returning id`, [workspace1, studentRow2, tutor1])).rows[0].id;
  storagePath = `${workspace1}/student-two.pdf`;
  const file = (await db.query(`insert into public.library_items
    (workspace_id, title, item_type, storage_path, created_by)
    values ($1, 'File', 'file', $2, $3) returning id`, [workspace1, storagePath, tutor1])).rows[0];
  await db.query(`insert into public.library_assignments (workspace_id, library_item_id, student_id, assigned_by)
    values ($1, $2, $3, $4)`, [workspace1, file.id, studentRow2, tutor1]);
  await db.query("insert into storage.objects (bucket_id, name) values ('workspace-files', $1)", [storagePath]);
  await db.query(`insert into public.messages (workspace_id, sender_id, recipient_id, body)
    values ($1, $2, $3, 'Message')`, [workspace1, tutor1, student2]);
  await db.query(`insert into public.availability
    (workspace_id, weekday, starts_at, ends_at, lesson_minutes)
    values ($1, 1, '09:00', '18:00', 60)`, [workspace1]);
  await db.query(`insert into public.google_calendar_connections (
    workspace_id, tutor_user_id, account_email, selected_calendar_id, selected_calendar_name,
    access_token_ciphertext, refresh_token_ciphertext, token_expires_at, token_scopes
  ) values ($1, $2, 'fake@example.invalid', 'fake-id', 'Fake calendar',
    'fake-access-ciphertext', 'fake-refresh-ciphertext', now() + interval '1 hour', 'fake')`,
  [workspace1, tutor1]);
  await db.exec(await readFile(new URL("../supabase/migrations/202612090004_security_hardening.sql", import.meta.url), "utf8"));
});

after(async () => {
  if (second) await second.end();
  if (db) await db.end();
  if (pg) await pg.stop();
  if (temporaryDir) await rm(temporaryDir, { recursive: true, force: true });
});

test("combined SQL is ordered, atomic, and rejects populated projects", async () => {
  const bundle = await readFile(new URL("../supabase/english_space_fresh_setup.sql", import.meta.url), "utf8");
  const migrations = [
    "202612090001_initial_schema.sql",
    "202612090002_localization.sql",
    "202612090003_google_calendar_oauth.sql",
    "202612090004_security_hardening.sql",
  ];
  let position = 0;
  for (const migration of migrations) {
    const start = `-- BEGIN ${migration}\n\n`;
    const end = `\n-- END ${migration}`;
    const index = bundle.indexOf(start, position);
    assert.ok(index >= position, `${migration} is missing or out of order`);
    const bodyStart = index + start.length;
    const bodyEnd = bundle.indexOf(end, bodyStart);
    assert.equal(bundle.slice(bodyStart, bodyEnd), await readFile(
      new URL(`../supabase/migrations/${migration}`, import.meta.url), "utf8",
    ));
    position = bodyEnd + end.length;
  }
  assert.match(bundle.slice(position), /^\s*commit;\s*$/i);

  await pg.createDatabase("combined_security_test");
  const combined = pg.getPgClient("combined_security_test");
  await combined.connect();
  try {
    await combined.query(supabaseFixture);
    await combined.query("insert into auth.users (id) values ($1)", [student1]);
    await assert.rejects(combined.query(bundle), /auth.users is not empty/);
    await combined.query("rollback");
    assert.equal((await combined.query("select to_regclass('public.profiles') as table_name")).rows[0].table_name, null);
    await combined.query("delete from auth.users where id = $1", [student1]);

    await combined.query("create table public.existing_data (id int)");
    await assert.rejects(combined.query(bundle), /public schema contains existing relations/);
    await combined.query("rollback");
    await combined.query("drop table public.existing_data");

    const broken = bundle.replace(
      "-- BEGIN 202612090004_security_hardening.sql",
      "select 1/0;\n-- BEGIN 202612090004_security_hardening.sql",
    );
    await assert.rejects(combined.query(broken), /division by zero/);
    await combined.query("rollback");
    assert.equal((await combined.query("select to_regclass('public.google_calendar_connections') as table_name")).rows[0].table_name, null);

    await combined.query(bundle);
    assert.ok((await combined.query("select to_regclass('private.google_calendar_tokens') as table_name")).rows[0].table_name);
    assert.equal((await combined.query(
      "select to_regprocedure('public.get_google_calendar_credentials(uuid)') as old_rpc",
    )).rows[0].old_rpc, null);
    assert.equal((await combined.query(
      "select public from storage.buckets where id = 'workspace-files'",
    )).rows[0].public, false);
    const root = fileURLToPath(new URL("..", import.meta.url));
    const files = (await Promise.all(["app", "lib"].map((directory) =>
      sourceFiles(join(root, directory))))).flat();
    const sources = await Promise.all(files.map((file) => readFile(file, "utf8")));
    const tables = new Set(sources.flatMap((source) =>
      [...source.matchAll(/\.from\("([a-z_]+)"\)/g)].map((match) => match[1])));
    const functions = new Set(sources.flatMap((source) =>
      [...source.matchAll(/\.rpc\("([a-z_]+)"/g)].map((match) => match[1])));
    for (const table of tables) {
      assert.ok((await combined.query("select to_regclass($1) as name", [`public.${table}`])).rows[0].name, table);
    }
    for (const name of functions) {
      const result = await combined.query(`select 1 from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = $1`, [name]);
      assert.equal(result.rows.length, 1, name);
    }
    await assert.rejects(combined.query(bundle), /public schema contains existing relations/);
    await combined.query("rollback");
    assert.ok((await combined.query("select to_regclass('public.workspaces') as table_name")).rows[0].table_name);
  } finally {
    await combined.end();
  }
});

test("students cannot read another student's records or private notes", async () => {
  await role("authenticated", student1);
  const students = await db.query("select id from public.students where id in ($1, $2)", [studentRow1, studentRow2]);
  assert.deepEqual(students.rows.map((row) => row.id), [studentRow1]);
  assert.equal((await db.query("select id from public.student_private_notes")).rows.length, 0);
  assert.equal((await db.query("select id from public.ai_reports")).rows.length, 0);
  assert.equal((await db.query("select id from storage.objects where name = $1", [storagePath])).rows.length, 0);
  await role("authenticated", student2);
  assert.equal((await db.query("select id from storage.objects where name = $1", [storagePath])).rows.length, 1);
});

test("clients cannot read, write, or invoke credential storage", async () => {
  for (const [userRole, user] of [["anon", ""], ["authenticated", student1], ["authenticated", tutor1]]) {
    await role(userRole, user);
    await assert.rejects(db.query("select * from private.google_calendar_tokens"));
    await assert.rejects(db.query("update private.google_calendar_tokens set refresh_token_ciphertext = 'fake'"));
    await assert.rejects(db.query("select access_token_ciphertext from public.google_calendar_connections"));
    await assert.rejects(db.query("select * from public.server_google_calendar_credentials($1, $2)", [workspace1, user]));
  }
  await role("service_role");
  const own = await db.query("select * from public.server_google_calendar_credentials($1, $2)", [workspace1, student1]);
  assert.equal(own.rows.length, 1);
  await assert.rejects(db.query("select * from public.server_google_calendar_credentials($1, $2)", [workspace1, tutor2]));
});

test("every application table has RLS and token columns have no client grants", async () => {
  await db.exec("reset role");
  const missingRls = await db.query(`select c.relname from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
  assert.deepEqual(missingRls.rows, []);
  for (const column of ["access_token_ciphertext", "refresh_token_ciphertext", "token_expires_at", "token_scopes"]) {
    const remaining = await db.query(`select 1 from pg_attribute
      where attrelid = 'public.google_calendar_connections'::regclass
        and attname = $1 and not attisdropped`, [column]);
    assert.equal(remaining.rows.length, 0, `${column} must not remain in the client-visible table`);
  }
  assert.equal((await db.query("select has_schema_privilege('authenticated', 'private', 'usage') as allowed"))
    .rows[0].allowed, false);
});

test("no server-only function is executable by client roles", async () => {
  await db.exec("reset role");
  const exposed = await db.query(`select p.proname from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'server\\_%' escape '\\'
      and (has_function_privilege('authenticated', p.oid, 'execute')
        or has_function_privilege('anon', p.oid, 'execute'))`);
  assert.deepEqual(exposed.rows, []);
});

test("tutors cannot read another workspace or its students", async () => {
  await role("authenticated", tutor2);
  assert.equal((await db.query("select id from public.workspaces where id = $1", [workspace1])).rows.length, 0);
  assert.equal((await db.query("select id from public.students where workspace_id = $1", [workspace1])).rows.length, 0);
  assert.equal((await db.query("select id from public.workspaces where id = $1", [workspace2])).rows.length, 1);
});

test("anonymous users and students cannot bypass booking or Google checks through the database", async () => {
  for (const [userRole, user] of [["anon", ""], ["authenticated", student1]]) {
    await role(userRole, user);
    await assert.rejects(db.query(`insert into public.bookings (workspace_id, student_id, starts_at, ends_at)
      values ($1, $2, '2026-12-14 10:00Z', '2026-12-14 11:00Z')`, [workspace1, studentRow1]));
    await assert.rejects(db.query(`select public.server_create_booking(
      $1, $2, '2026-12-14 10:00Z', '2026-12-14 11:00Z', '', null, null)`, [workspace1, student1]));
  }
  await role("service_role");
  await assert.rejects(db.query(`select public.server_create_booking(
    $1, $2, '2026-12-14 10:00Z', '2026-12-14 11:00Z', '', null, null)`, [workspace1, tutor2]));
  await assert.rejects(db.query(`select public.server_create_booking(
    $1, $2, '2026-12-14 10:00Z', '2026-12-14 11:00Z', '', null, null)`, [workspace1, student1]),
  /Calendar changed/);
});

test("concurrent database connections cannot book the same slot", async () => {
  await role("service_role");
  await second.query("set role service_role");
  const snapshot = (await db.query(`select tutor_user_id, connection_updated_at::text
    from public.server_google_calendar_credentials($1, $2)`, [workspace1, student1])).rows[0];
  const sql = `select public.server_create_booking($1, $2,
    '2026-12-14 10:00Z', '2026-12-14 11:00Z', '', $3, $4)`;
  await db.query("begin");
  try {
    bookingId = (await db.query(sql, [workspace1, student1, tutor1, snapshot.connection_updated_at])).rows[0].server_create_booking;
    let completed = false;
    const competing = second.query(sql, [workspace1, student2, tutor1, snapshot.connection_updated_at])
      .then(() => { completed = true; return null; }, (error) => { completed = true; return error; });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(completed, false, "the second transaction must wait for the first");
    await db.query("commit");
    const error = await competing;
    assert.ok(error);
    assert.match(error.message, /overlaps/);
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
});

test("booking mutations enforce tutor workspace ownership", async () => {
  await role("authenticated", tutor1);
  await assert.rejects(db.query("update public.bookings set status = 'approved' where id = $1", [bookingId]));
  await assert.rejects(db.query("select public.approve_booking($1)", [bookingId]));
  await assert.rejects(db.query("update public.lessons set starts_at = now()"));
  await assert.rejects(db.query("select public.reschedule_lesson($1, now(), now() + interval '1 hour')", [bookingId]));
  await role("service_role");
  await assert.rejects(db.query(`select public.server_review_booking($1, $2, $3, 'reject', '', null, null)`,
    [workspace1, tutor2, bookingId]), /access denied/);
});

test("stale Google connection snapshots cannot authorize a booking", async () => {
  await role("service_role");
  const snapshot = (await db.query(`select connection_updated_at::text from
    public.server_google_calendar_credentials($1, $2)`, [workspace1, student1])).rows[0];
  await role("authenticated", tutor1);
  await db.query("select public.update_google_calendar_sync_state($1, 'connected', '', false)", [workspace1]);
  await role("service_role");
  await assert.rejects(db.query(`select public.server_create_booking($1, $2,
    '2026-12-14 12:00Z', '2026-12-14 13:00Z', '', $3, $4)`,
  [workspace1, student1, tutor1, snapshot.connection_updated_at]), /Calendar changed/);
});

test("authorized approval, rescheduling, and cancellation keep booking and lesson consistent", async () => {
  await role("service_role");
  const snapshot = (await db.query(`select connection_updated_at::text from
    public.server_google_calendar_credentials($1, $2)`, [workspace1, tutor1])).rows[0];
  const approved = await db.query(`select public.server_review_booking($1, $2, $3, 'approve', '', $2, $4) as id`,
    [workspace1, tutor1, bookingId, snapshot.connection_updated_at]);
  const lessonId = approved.rows[0].id;
  await db.query(`select public.server_change_lesson($1, $2, $3, 'reschedule',
    '2026-12-14 11:00Z', '2026-12-14 12:00Z', $2, $4)`,
  [workspace1, tutor1, lessonId, snapshot.connection_updated_at]);
  await db.exec("reset role");
  const moved = await db.query(`select l.starts_at = b.starts_at as matches
    from public.lessons l join public.bookings b on b.id = l.booking_id where l.id = $1`, [lessonId]);
  assert.equal(moved.rows[0].matches, true);
  await role("service_role");
  await db.query("select public.server_change_lesson($1, $2, $3, 'cancel')", [workspace1, tutor1, lessonId]);
  await db.exec("reset role");
  const statuses = await db.query(`select l.status as lesson, b.status as booking
    from public.lessons l join public.bookings b on b.id = l.booking_id where l.id = $1`, [lessonId]);
  assert.deepEqual(statuses.rows[0], { lesson: "cancelled", booking: "cancelled" });
});

test("stale token refreshes cannot overwrite newer credentials", async () => {
  await role("service_role");
  const stored = (await db.query(`select access_token_ciphertext, refresh_token_ciphertext,
    connection_updated_at::text from public.server_google_calendar_credentials($1, $2)`,
  [workspace1, student1])).rows[0];
  const sql = `select public.server_update_google_calendar_tokens(
    $1, $2, $3, $4, $5, now() + interval '1 hour', $6, $7)`;
  const args = [workspace1, tutor1, tutor1, "new-fake-ciphertext",
    stored.refresh_token_ciphertext, stored.access_token_ciphertext, stored.connection_updated_at];
  await db.query(sql, args);
  await assert.rejects(db.query(sql, args), /credentials changed/);
});

test("removing workspace membership revokes access to records, messages, and files", async () => {
  await db.exec("reset role");
  await db.query("delete from public.workspace_members where workspace_id = $1 and user_id = $2", [workspace1, student2]);
  await role("authenticated", student2);
  assert.equal((await db.query("select id from public.students where id = $1", [studentRow2])).rows.length, 0);
  assert.equal((await db.query("select id from public.messages where workspace_id = $1", [workspace1])).rows.length, 0);
  assert.equal((await db.query("select id from public.notifications where workspace_id = $1", [workspace1])).rows.length, 0);
  assert.equal((await db.query("select id from storage.objects where name = $1", [storagePath])).rows.length, 0);
  await assert.rejects(db.query("select public.submit_homework($1, 'Answer')", [homeworkId]), /access denied/);
});
