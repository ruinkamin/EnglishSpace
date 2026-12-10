import { after, test } from "node:test";
import assert from "node:assert/strict";
import { encryptGoogleToken, ensureGoogleTimeIsFree } from "../lib/google-calendar.ts";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-service-key";
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

const originalFetch = globalThis.fetch;
const owner = {
  user: { id: "student-id" },
  workspaceId: "workspace-id",
  timezone: "UTC",
  role: "student",
  supabase: {},
};
const start = "2026-12-14T10:00:00Z";
const end = "2026-12-14T11:00:00Z";
const credential = {
  tutor_user_id: "tutor-id",
  access_token_ciphertext: encryptGoogleToken("dummy-access-token"),
  refresh_token_ciphertext: encryptGoogleToken("dummy-refresh-token"),
  token_expires_at: "2099-01-01T00:00:00Z",
  selected_calendar_id: "calendar-id",
  selected_calendar_name: "Test",
  selected_calendar_can_write: true,
  connection_status: "connected",
  connection_updated_at: "2026-12-01T12:00:00.123456Z",
};

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockRequests(googleResponse, options = {}) {
  let credentialCalls = 0;
  let googleCalls = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "supabase.test.invalid") {
      assert.equal(url.pathname, "/rest/v1/rpc/server_google_calendar_credentials");
      credentialCalls += 1;
      if (options.disconnected) return json([]);
      return json([options.changed && credentialCalls >= 4
        ? { ...credential, connection_updated_at: "2026-12-01T12:00:01Z" }
        : credential]);
    }
    assert.equal(url.hostname, "www.googleapis.com");
    googleCalls += 1;
    return googleResponse(url, googleCalls);
  };
  return () => ({ credentialCalls, googleCalls });
}

after(() => {
  globalThis.fetch = originalFetch;
});

test("Google busy periods block a server-side booking check", async () => {
  const counts = mockRequests(() => json({
    calendars: { "calendar-id": { busy: [{ start, end }] } },
  }));
  await assert.rejects(ensureGoogleTimeIsFree(owner, start, end), /conflicts/);
  assert.equal(counts().googleCalls, 1);
});

test("a successful Google check returns only a connection snapshot", async () => {
  mockRequests(() => json({ calendars: { "calendar-id": { busy: [] } } }));
  assert.deepEqual(await ensureGoogleTimeIsFree(owner, start, end), {
    tutorId: "tutor-id",
    updatedAt: credential.connection_updated_at,
  });
});

test("Google outages and malformed busy responses fail closed", async () => {
  mockRequests(() => json({ error: "unavailable" }, 503));
  await assert.rejects(ensureGoogleTimeIsFree(owner, start, end), /failed/);
  mockRequests(() => json({ calendars: { "calendar-id": {} } }));
  await assert.rejects(ensureGoogleTimeIsFree(owner, start, end), /could not read/);
});

test("a calendar changed during a free/busy check invalidates the snapshot", async () => {
  mockRequests(() => json({ calendars: { "calendar-id": { busy: [] } } }), { changed: true });
  await assert.rejects(ensureGoogleTimeIsFree(owner, start, end), /changed/);
});

test("rescheduling checks every page of Google events", async () => {
  const counts = mockRequests((_url, page) => json(page === 1
    ? { items: [{ id: "own-event" }], nextPageToken: "page-two" }
    : { items: [{ id: "another-event" }] }));
  await assert.rejects(ensureGoogleTimeIsFree(owner, start, end, "own-event"), /conflicts/);
  assert.equal(counts().googleCalls, 2);
});

test("a disconnected calendar allows internal booking without a Google request", async () => {
  const counts = mockRequests(() => { throw new Error("Unexpected Google request"); }, { disconnected: true });
  assert.equal(await ensureGoogleTimeIsFree(owner, start, end), null);
  assert.equal(counts().googleCalls, 0);
});
