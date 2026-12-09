import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { WorkspaceContext } from "@/lib/workspace";

export type GoogleCalendarItem = {
  id: string;
  summary: string;
  primary: boolean;
  accessRole: "owner" | "writer" | "reader" | "freeBusyReader";
  canWrite: boolean;
};

export type GoogleCalendarConnection = {
  account_email: string;
  selected_calendar_id: string;
  selected_calendar_name: string;
  selected_calendar_can_write: boolean;
  calendars: GoogleCalendarItem[];
  connection_status: "connected" | "error" | "reauthorization_required";
  last_synced_at: string | null;
  last_error: string;
};

type GoogleCalendarOwner = Pick<WorkspaceContext, "supabase" | "workspaceId" | "timezone" | "role">;

type GoogleCredential = {
  access_token_ciphertext: string;
  refresh_token_ciphertext: string;
  token_expires_at: string;
  selected_calendar_id: string;
  selected_calendar_name: string;
  selected_calendar_can_write: boolean;
  connection_status: GoogleCalendarConnection["connection_status"];
};

type GoogleTokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
};

export class GoogleCalendarError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly reauthorizationRequired = false,
  ) {
    super(message);
    this.name = "GoogleCalendarError";
  }
}

function encryptionKey() {
  const configured = process.env.APP_ENCRYPTION_KEY;
  if (!configured) {
    throw new Error("Google Calendar token encryption is not configured.");
  }
  const key = /^[\da-f]{64}$/i.test(configured)
    ? Buffer.from(configured, "hex")
    : Buffer.from(configured, "base64");
  if (key.length !== 32) {
    throw new Error("APP_ENCRYPTION_KEY must encode exactly 32 bytes.");
  }
  return key;
}

export function encryptGoogleToken(token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

function decryptGoogleToken(value: string) {
  const [version, encodedIv, encodedTag, encodedData] = value.split(".");
  if (version !== "v1" || !encodedIv || !encodedTag || !encodedData) {
    throw new Error("Stored Google Calendar credentials are invalid.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(encodedIv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encodedData, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function googleOAuthConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI;
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;

  if (!clientId || !clientSecret) {
    throw new Error("Google OAuth client credentials are not configured.");
  }
  if (!process.env.APP_ENCRYPTION_KEY) {
    throw new Error("Google Calendar token encryption is not configured.");
  }
  encryptionKey();

  const baseUrl = redirectUri || new URL(
    "/api/integrations/google/callback",
    siteUrl || "http://localhost:3000",
  ).toString();
  const parsedRedirect = new URL(baseUrl);
  if (parsedRedirect.protocol !== "https:" && parsedRedirect.hostname !== "localhost" && parsedRedirect.hostname !== "127.0.0.1") {
    throw new Error("Google OAuth redirect URI must use HTTPS.");
  }

  return { clientId, clientSecret, redirectUri: parsedRedirect.toString() };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function credentials(owner: GoogleCalendarOwner): Promise<GoogleCredential | null> {
  const { data, error } = await owner.supabase.rpc("get_google_calendar_credentials", {
    target_workspace: owner.workspaceId,
  });
  if (error) {
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!isRecord(row)) {
    return null;
  }
  if (
    typeof row.access_token_ciphertext !== "string" ||
    typeof row.refresh_token_ciphertext !== "string" ||
    typeof row.token_expires_at !== "string" ||
    typeof row.selected_calendar_id !== "string" ||
    typeof row.selected_calendar_name !== "string" ||
    typeof row.selected_calendar_can_write !== "boolean" ||
    typeof row.connection_status !== "string"
  ) {
    throw new Error("Google Calendar connection data is incomplete.");
  }
  if (!["connected", "error", "reauthorization_required"].includes(row.connection_status)) {
    throw new Error("Google Calendar connection status is invalid.");
  }
  return row as GoogleCredential;
}

export async function getGoogleCalendarConnection(
  owner: GoogleCalendarOwner,
): Promise<GoogleCalendarConnection | null> {
  const { data, error } = await owner.supabase
    .from("google_calendar_connections")
    .select("account_email, selected_calendar_id, selected_calendar_name, selected_calendar_can_write, calendars, connection_status, last_synced_at, last_error")
    .eq("workspace_id", owner.workspaceId)
    .maybeSingle();
  if (error) {
    throw error;
  }
  if (!data) {
    return null;
  }
  return {
    account_email: data.account_email,
    selected_calendar_id: data.selected_calendar_id,
    selected_calendar_name: data.selected_calendar_name,
    selected_calendar_can_write: data.selected_calendar_can_write,
    calendars: parseCalendarItems(data.calendars),
    connection_status: data.connection_status as GoogleCalendarConnection["connection_status"],
    last_synced_at: data.last_synced_at,
    last_error: data.last_error,
  };
}

function parseCalendarItems(value: unknown): GoogleCalendarItem[] {
  if (!Array.isArray(value)) {
    throw new Error("Google Calendar list is invalid.");
  }
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.summary !== "string") {
      return [];
    }
    if (!["owner", "writer", "reader", "freeBusyReader"].includes(String(item.accessRole))) {
      return [];
    }
    return [{
      id: item.id,
      summary: item.summary,
      primary: item.primary === true,
      accessRole: item.accessRole as GoogleCalendarItem["accessRole"],
      canWrite: item.canWrite === true,
    }];
  });
}

async function updateSyncState(
  owner: GoogleCalendarOwner,
  status: GoogleCalendarConnection["connection_status"],
  message: string,
  synced = false,
) {
  const { error } = await owner.supabase.rpc("update_google_calendar_sync_state", {
    target_workspace: owner.workspaceId,
    target_status: status,
    target_error: message,
    mark_synced: synced,
  });
  if (error) {
    throw error;
  }
}

async function refreshGoogleToken(
  owner: GoogleCalendarOwner,
  stored: GoogleCredential,
): Promise<string> {
  const { clientId, clientSecret } = googleOAuthConfig();
  const refreshToken = decryptGoogleToken(stored.refresh_token_ciphertext);
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  });
  const payload = await response.json() as GoogleTokenResponse;
  if (!response.ok || !payload.access_token || !payload.expires_in) {
    const revoked = payload.error === "invalid_grant";
    const message = revoked
      ? "Google authorization expired or was revoked. Reconnect your calendar."
      : "Google could not refresh calendar access. Try reconnecting the calendar.";
    if (owner.role === "tutor") {
      await updateSyncState(
        owner,
        revoked ? "reauthorization_required" : "error",
        message,
      );
    }
    throw new GoogleCalendarError(message, response.status, revoked);
  }

  if (owner.role === "tutor") {
    const { error } = await owner.supabase.rpc("update_google_calendar_tokens", {
      target_workspace: owner.workspaceId,
      target_access_token_ciphertext: encryptGoogleToken(payload.access_token),
      target_refresh_token_ciphertext: stored.refresh_token_ciphertext,
      target_token_expires_at: new Date(Date.now() + payload.expires_in * 1000).toISOString(),
    });
    if (error) {
      throw error;
    }
    await updateSyncState(owner, "connected", "");
  }
  return payload.access_token;
}

async function accessToken(owner: GoogleCalendarOwner, forceRefresh = false) {
  const stored = await credentials(owner);
  if (!stored) {
    throw new GoogleCalendarError("Google Calendar is not connected.");
  }
  if (stored.connection_status === "reauthorization_required") {
    throw new GoogleCalendarError(
      "Google authorization expired or was revoked. Reconnect your calendar.",
      401,
      true,
    );
  }
  if (forceRefresh || new Date(stored.token_expires_at).getTime() <= Date.now() + 60_000) {
    return refreshGoogleToken(owner, stored);
  }
  return decryptGoogleToken(stored.access_token_ciphertext);
}

async function googleRequest<T>(
  owner: GoogleCalendarOwner,
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const send = async (token: string) => fetch(url, {
    ...init,
    headers: {
      ...init.headers,
      Authorization: `Bearer ${token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    cache: "no-store",
  });

  let token = await accessToken(owner);
  let response = await send(token);
  if (response.status === 401) {
    token = await accessToken(owner, true);
    response = await send(token);
  }
  if (!response.ok) {
    if (response.status === 401) {
      const message = "Google authorization expired or was revoked. Reconnect your calendar.";
      if (owner.role === "tutor") {
        await updateSyncState(owner, "reauthorization_required", message);
      }
      throw new GoogleCalendarError(message, 401, true);
    }
    const message = response.status === 403
      ? "Google denied access to the selected calendar. Check its permissions."
      : response.status === 404
        ? "The selected Google Calendar or event could not be found."
        : `Google Calendar request failed (${response.status}).`;
    throw new GoogleCalendarError(message, response.status);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

export async function listGoogleCalendars(accessTokenValue: string) {
  const items: GoogleCalendarItem[] = [];
  let pageToken: string | undefined;
  do {
    const url = new URL("https://www.googleapis.com/calendar/v3/users/me/calendarList");
    url.searchParams.set("maxResults", "250");
    if (pageToken) {
      url.searchParams.set("pageToken", pageToken);
    }
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessTokenValue}` },
      cache: "no-store",
    });
    if (!response.ok) {
      throw new GoogleCalendarError(
        `Google could not load your calendar list (${response.status}).`,
        response.status,
      );
    }
    const payload = await response.json() as {
      items?: Array<{
        id?: string;
        summary?: string;
        primary?: boolean;
        accessRole?: GoogleCalendarItem["accessRole"];
      }>;
      nextPageToken?: string;
    };
    for (const item of payload.items ?? []) {
      if (!item.id || !item.summary || !item.accessRole) {
        continue;
      }
      items.push({
        id: item.id,
        summary: item.summary,
        primary: item.primary === true,
        accessRole: item.accessRole,
        canWrite: item.accessRole === "owner" || item.accessRole === "writer",
      });
    }
    pageToken = payload.nextPageToken;
  } while (pageToken);
  return items;
}

export async function saveGoogleOAuthConnection(
  owner: GoogleCalendarOwner,
  input: {
    accessToken: string;
    refreshToken?: string;
    expiresIn: number;
    scopes: string;
    accountEmail: string;
    calendars: GoogleCalendarItem[];
  },
) {
  const primary = input.calendars.find((calendar) => calendar.primary);
  const selected = primary
    ?? input.calendars.find((calendar) => calendar.canWrite)
    ?? input.calendars[0];
  if (!selected) {
    throw new GoogleCalendarError("No accessible Google Calendars were found.");
  }

  let refreshToken = input.refreshToken;
  if (!refreshToken) {
    const existing = await getGoogleCalendarConnection(owner);
    if (!existing || existing.account_email.toLowerCase() !== input.accountEmail.toLowerCase()) {
      throw new GoogleCalendarError("Google did not provide offline access. Revoke English Space in your Google Account and reconnect.");
    }
    const stored = await credentials(owner);
    if (!stored) {
      throw new GoogleCalendarError("Reconnect Google Calendar to restore offline access.");
    }
    refreshToken = decryptGoogleToken(stored.refresh_token_ciphertext);
  }

  const { error } = await owner.supabase.rpc("save_google_calendar_connection", {
    target_workspace: owner.workspaceId,
    google_account_email: input.accountEmail,
    selected_calendar_id: selected.id,
    calendars: input.calendars,
    access_token_ciphertext: encryptGoogleToken(input.accessToken),
    refresh_token_ciphertext: encryptGoogleToken(refreshToken),
    token_expires_at: new Date(Date.now() + input.expiresIn * 1000).toISOString(),
    token_scopes: input.scopes,
  });
  if (error) {
    throw error;
  }
}

export async function getGoogleFreeBusy(
  owner: GoogleCalendarOwner,
  start: string,
  end: string,
) {
  const connection = await credentials(owner);
  if (!connection) {
    return [];
  }
  const result = await googleRequest<{
    calendars?: Record<string, { busy?: Array<{ start: string; end: string }>; errors?: unknown[] }>;
  }>(owner, "https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    body: JSON.stringify({
      timeMin: start,
      timeMax: end,
      items: [{ id: connection.selected_calendar_id }],
    }),
  });
  const selected = result.calendars?.[connection.selected_calendar_id];
  if (!selected || selected.errors?.length) {
    throw new GoogleCalendarError("Google could not read busy periods for the selected calendar.");
  }
  return selected.busy ?? [];
}

export async function ensureGoogleTimeIsFree(
  owner: GoogleCalendarOwner,
  start: string,
  end: string,
  excludeEventId?: string | null,
) {
  const connection = await credentials(owner);
  if (!connection) {
    return;
  }

  if (!excludeEventId) {
    const busy = await getGoogleFreeBusy(owner, start, end);
    if (busy.some((period) =>
      new Date(period.start).getTime() < new Date(end).getTime()
      && new Date(period.end).getTime() > new Date(start).getTime()
    )) {
      throw new GoogleCalendarError("This time conflicts with an event on your Google Calendar.");
    }
    return;
  }

  const url = new URL(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(connection.selected_calendar_id)}/events`,
  );
  url.searchParams.set("timeMin", start);
  url.searchParams.set("timeMax", end);
  url.searchParams.set("singleEvents", "true");
  url.searchParams.set("maxResults", "2500");
  const result = await googleRequest<{
    items?: Array<{
      id?: string;
      status?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
    }>;
  }>(owner, url.toString());
  const conflict = (result.items ?? []).some((event) => {
    if (!event.id || event.id === excludeEventId || event.status === "cancelled") {
      return false;
    }
    const eventStart = event.start?.dateTime ?? event.start?.date;
    const eventEnd = event.end?.dateTime ?? event.end?.date;
    return Boolean(eventStart && eventEnd
      && new Date(eventStart).getTime() < new Date(end).getTime()
      && new Date(eventEnd).getTime() > new Date(start).getTime());
  });
  if (conflict) {
    throw new GoogleCalendarError("This time conflicts with another event on your Google Calendar.");
  }
}

export type GoogleLessonDetails = {
  id: string;
  starts_at: string;
  ends_at: string;
  topic: string;
  student_name: string;
};

function googleEventBody(owner: GoogleCalendarOwner, lesson: GoogleLessonDetails) {
  return {
    summary: lesson.topic || "English Space lesson",
    description: lesson.student_name
      ? `English Space lesson with ${lesson.student_name}.`
      : "English Space lesson.",
    start: { dateTime: lesson.starts_at, timeZone: owner.timezone },
    end: { dateTime: lesson.ends_at, timeZone: owner.timezone },
    extendedProperties: { private: { englishSpaceLessonId: lesson.id } },
  };
}

export async function upsertGoogleLessonEvent(
  owner: GoogleCalendarOwner,
  lesson: GoogleLessonDetails,
  eventId?: string | null,
  eventCalendarId?: string | null,
) {
  const connection = await credentials(owner);
  if (!connection) {
    return { eventId: null, calendarId: null, skipped: true };
  }
  if (!connection.selected_calendar_can_write) {
    return { eventId: null, calendarId: connection.selected_calendar_id, skipped: true };
  }

  const existingEventId = eventCalendarId === connection.selected_calendar_id ? eventId : null;
  await ensureGoogleTimeIsFree(
    owner,
    lesson.starts_at,
    lesson.ends_at,
    existingEventId,
  );
  const calendarId = encodeURIComponent(connection.selected_calendar_id);
  const body = JSON.stringify(googleEventBody(owner, lesson));
  if (existingEventId) {
    const url = `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events/${encodeURIComponent(existingEventId)}`;
    try {
      const result = await googleRequest<{ id: string }>(owner, url, {
        method: "PATCH",
        body,
      });
      return { eventId: result.id, calendarId: connection.selected_calendar_id, skipped: false };
    } catch (error) {
      if (!(error instanceof GoogleCalendarError) || error.status !== 404) {
        throw error;
      }
    }
  }
  const result = await googleRequest<{ id: string }>(
    owner,
    `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`,
    { method: "POST", body },
  );
  return { eventId: result.id, calendarId: connection.selected_calendar_id, skipped: false };
}

export async function deleteGoogleLessonEvent(
  owner: GoogleCalendarOwner,
  eventId: string | null | undefined,
  calendarId?: string | null,
) {
  if (!eventId) {
    return;
  }
  const connection = calendarId ? null : await credentials(owner);
  const targetCalendar = calendarId ?? connection?.selected_calendar_id;
  if (!targetCalendar) {
    return;
  }
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(targetCalendar)}/events/${encodeURIComponent(eventId)}`;
  try {
    await googleRequest<void>(owner, url, { method: "DELETE" });
  } catch (error) {
    if (!(error instanceof GoogleCalendarError) || (error.status !== 404 && error.status !== 410)) {
      throw error;
    }
  }
}

export async function syncGoogleLessonEvent(
  owner: GoogleCalendarOwner,
  lesson: GoogleLessonDetails,
  existingEventId?: string | null,
  existingCalendarId?: string | null,
) {
  const connection = await getGoogleCalendarConnection(owner);
  if (!connection) {
    return { status: "disconnected" as const, eventId: null, calendarId: null };
  }
  if (!connection.selected_calendar_can_write) {
    return {
      status: "read_only" as const,
      eventId: existingEventId ?? null,
      calendarId: existingCalendarId ?? null,
    };
  }

  const result = await upsertGoogleLessonEvent(
    owner,
    lesson,
    existingEventId,
    existingCalendarId,
  );
  if (!result.eventId || !result.calendarId) {
    throw new GoogleCalendarError("Google Calendar did not return an event ID.");
  }
  const { error } = await owner.supabase.from("lessons")
    .update({
      google_event_id: result.eventId,
      google_calendar_id: result.calendarId,
    })
    .eq("id", lesson.id)
    .eq("workspace_id", owner.workspaceId);
  if (error) {
    throw error;
  }

  if (
    existingEventId && existingCalendarId
    && existingCalendarId !== result.calendarId
  ) {
    await deleteGoogleLessonEvent(owner, existingEventId, existingCalendarId);
  }
  await markGoogleCalendarSyncSuccess(owner);
  return {
    status: "synced" as const,
    eventId: result.eventId,
    calendarId: result.calendarId,
  };
}

export async function markGoogleCalendarSyncSuccess(owner: GoogleCalendarOwner) {
  await updateSyncState(owner, "connected", "", true);
}

export async function markGoogleCalendarSyncError(owner: GoogleCalendarOwner, error: unknown) {
  const message = error instanceof Error ? error.message : "Google Calendar synchronization failed.";
  await updateSyncState(
    owner,
    error instanceof GoogleCalendarError && error.reauthorizationRequired
      ? "reauthorization_required"
      : "error",
    message,
  );
  return message;
}
