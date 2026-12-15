import "server-only";
import { lookup } from "node:dns/promises";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { decryptGoogleToken, encryptGoogleToken } from "@/lib/google-calendar";

export type BusyPeriod = { start: string; end: string };

const REFRESH_AFTER_MS = 15 * 60 * 1000;
const MAX_FEED_CHARS = 2_000_000;
const MAX_PERIODS = 1000;
const WINDOW_PAST_MS = 30 * 24 * 60 * 60 * 1000;
const WINDOW_FUTURE_MS = 180 * 24 * 60 * 60 * 1000;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    a >= 224
  );
}

function isPrivateIp(ip: string): boolean {
  if (ip.includes(".")) {
    const mapped = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
    return isPrivateIpv4(mapped);
  }
  const lower = ip.toLowerCase();
  return (
    lower === "::1" || lower === "::" ||
    lower.startsWith("fe8") || lower.startsWith("fe9") ||
    lower.startsWith("fea") || lower.startsWith("feb") ||
    lower.startsWith("fc") || lower.startsWith("fd")
  );
}

/** SSRF guard: https only, port 443, no embedded credentials, publicly resolvable host. */
export async function validateIcalUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Некорректная ссылка iCal.");
  }
  if (url.protocol !== "https:") {
    throw new Error("Ссылка iCal должна начинаться с https://");
  }
  if (url.username || url.password) {
    throw new Error("Ссылка iCal не должна содержать логин или пароль.");
  }
  if (url.port && url.port !== "443") {
    throw new Error("Порт в ссылке iCal должен быть 443.");
  }
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Локальные адреса запрещены.");
  }
  const addresses = await lookup(host, { all: true }).catch(() => {
    throw new Error("Не удалось определить адрес сервера календаря.");
  });
  if (!addresses.length || addresses.some((entry) => isPrivateIp(entry.address))) {
    throw new Error("Адрес календаря недоступен или запрещён.");
  }
  return url;
}

async function fetchIcalText(rawUrl: string): Promise<string> {
  let current = rawUrl;
  for (let attempt = 0; attempt <= 3; attempt += 1) {
    const url = await validateIcalUrl(current);
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      headers: { Accept: "text/calendar, text/plain", "User-Agent": "EnglishSpace-iCal/1.0" },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error("Календарь вернул некорректный редирект.");
      current = new URL(location, url).toString();
      continue;
    }
    if (!response.ok) {
      throw new Error(`Календарь недоступен (HTTP ${response.status}).`);
    }
    const text = await response.text();
    if (text.length > MAX_FEED_CHARS) {
      throw new Error("Файл календаря слишком большой.");
    }
    return text;
  }
  throw new Error("Слишком много перенаправлений календаря.");
}

/** Wall-clock time in an IANA zone -> UTC epoch ms (via Intl offset probing). */
function zonedWallTimeToUtcMs(
  year: number, monthIdx: number, day: number,
  hour: number, minute: number, second: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, monthIdx, day, hour, minute, second);
  try {
    const dtf = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    const parts = Object.fromEntries(dtf.formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day),
      Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
    return guess - (asUtc - guess);
  } catch {
    return guess;
  }
}

function parseICalDateTime(value: string, timeZone?: string): Date | null {
  const v = value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (dateOnly) {
    return new Date(Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])));
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(v);
  if (!m) return null;
  const [y, mo, d, h, mi, sec] = [Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])];
  // TZID-aware feeds (e.g. Google Calendar) carry local wall times: convert properly.
  // UTC (Z) and floating times keep the previous UTC interpretation.
  if (timeZone && !m[7]) {
    return new Date(zonedWallTimeToUtcMs(y, mo, d, h, mi, sec, timeZone));
  }
  return new Date(Date.UTC(y, mo, d, h, mi, sec));
}

function parseDuration(value: string): number {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m) return 60 * 60 * 1000;
  const [, weeks, days, hours, minutes, seconds] = m;
  return (
    Number(weeks ?? 0) * 7 * 24 * 3600_000 +
    Number(days ?? 0) * 24 * 3600_000 +
    Number(hours ?? 0) * 3600_000 +
    Number(minutes ?? 0) * 60_000 +
    Number(seconds ?? 0) * 1000
  );
}

const DAY_CODES: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** Parses an iCal feed into busy periods only — titles/descriptions/guests are dropped. */
export function parseIcalBusyPeriods(feed: string): BusyPeriod[] {
  const unfolded = feed.replace(/\r?\n[ \t]/g, "");
  const now = Date.now();
  const windowStart = now - WINDOW_PAST_MS;
  const windowEnd = now + WINDOW_FUTURE_MS;
  const periods: BusyPeriod[] = [];

  for (const block of unfolded.split("BEGIN:VEVENT")) {
    const eventText = block.split("END:VEVENT")[0];
    if (!eventText) continue;
    const props = new Map<string, string>();
    const exdateMs = new Set<number>();
    for (const line of eventText.split(/\r?\n/)) {
      const sep = line.indexOf(":");
      const semi = line.indexOf(";");
      if (sep < 0) continue;
      const name = (semi >= 0 && semi < sep ? line.slice(0, semi) : line.slice(0, sep)).toUpperCase();
      const params = semi >= 0 && semi < sep ? line.slice(semi + 1, sep) : "";
      const tzidMatch = /TZID=([^;:]+)/i.exec(params);
      const value = line.slice(sep + 1).trim();
      if (name === "EXDATE") {
        for (const candidate of value.split(",")) {
          const parsed = parseICalDateTime(candidate, tzidMatch?.[1]);
          if (parsed) exdateMs.add(parsed.getTime());
        }
        continue;
      }
      if (!props.has(name)) props.set(name, value);
      if (tzidMatch && !props.has(`${name}_TZID`)) props.set(`${name}_TZID`, tzidMatch[1]);
    }
    const startRaw = props.get("DTSTART");
    if (!startRaw) continue;
    const firstStart = parseICalDateTime(startRaw, props.get("DTSTART_TZID"));
    if (!firstStart) continue;
    const isDateOnly = /^\d{8}$/.test(startRaw.trim());
    let durationMs: number;
    const end = props.get("DTEND") ? parseICalDateTime(props.get("DTEND")!, props.get("DTEND_TZID")) : null;
    if (end) durationMs = end.getTime() - firstStart.getTime();
    else if (props.get("DURATION")) durationMs = parseDuration(props.get("DURATION")!);
    else durationMs = isDateOnly ? 24 * 3600_000 : 3600_000;
    if (durationMs <= 0) durationMs = 3600_000;

    const push = (startMs: number) => {
      if (exdateMs.has(startMs)) return;
      if (periods.length >= MAX_PERIODS) return;
      const endMs = startMs + durationMs;
      if (endMs < windowStart || startMs > windowEnd) return;
      periods.push({ start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() });
    };

    const rrule = props.get("RRULE");
    if (!rrule) {
      push(firstStart.getTime());
      continue;
    }
    const rule = new Map<string, string>();
    for (const part of rrule.split(";")) {
      const eq = part.indexOf("=");
      if (eq > 0) rule.set(part.slice(0, eq).toUpperCase(), part.slice(eq + 1).toUpperCase());
    }
    const freq = rule.get("FREQ") ?? "DAILY";
    const interval = Math.max(1, Number(rule.get("INTERVAL") ?? 1) || 1);
    const count = rule.get("COUNT") ? Number(rule.get("COUNT")) : Number.POSITIVE_INFINITY;
    const untilRaw = rule.get("UNTIL");
    const until = untilRaw ? parseICalDateTime(untilRaw)?.getTime() ?? Number.POSITIVE_INFINITY : Number.POSITIVE_INFINITY;
    let produced = 0;

    const consider = (startMs: number): boolean => {
      if (produced >= count || startMs > until || startMs > windowEnd) return false;
      produced += 1;
      push(startMs);
      return true;
    };

    if (freq === "WEEKLY") {
      const byday = (rule.get("BYDAY") ?? "").split(",")
        .map((code) => DAY_CODES[code.replace(/\d+$/, "")])
        .filter((n) => n !== undefined);
      const weekdays = byday.length ? byday : [firstStart.getUTCDay()];
      const baseDayStart = Date.UTC(firstStart.getUTCFullYear(), firstStart.getUTCMonth(), firstStart.getUTCDate());
      const timeOfDay = firstStart.getTime() - baseDayStart;
      const weekStart = baseDayStart - firstStart.getUTCDay() * 86400_000;
      let week = 0;
      let alive = true;
      while (alive && produced < count && periods.length < MAX_PERIODS) {
        const offsetDays = [...weekdays].sort().map((d) => d);
        alive = false;
        for (const weekdayOffset of offsetDays) {
          const candidate = weekStart + week * 7 * 86400_000 + weekdayOffset * 86400_000 + timeOfDay;
          if (candidate < firstStart.getTime()) continue;
          if (consider(candidate)) alive = true;
        }
        week += interval;
        if (weekStart + week * 7 * 86400_000 > windowEnd) break;
      }
    } else {
      const stepMs = freq === "DAILY" ? interval * 86400_000
        : freq === "MONTHLY" ? 0
        : freq === "YEARLY" ? 0
        : interval * 86400_000;
      let cursor = firstStart.getTime();
      let guard = 0;
      while (produced < count && periods.length < MAX_PERIODS && guard < 600) {
        guard += 1;
        if (!consider(cursor)) break;
        if (freq === "MONTHLY") {
          const d = new Date(cursor);
          cursor = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + interval, d.getUTCDate(),
            d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
        } else if (freq === "YEARLY") {
          const d = new Date(cursor);
          cursor = Date.UTC(d.getUTCFullYear() + interval, d.getUTCMonth(), d.getUTCDate(),
            d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
        } else {
          cursor += stepMs;
        }
      }
    }
  }

  return periods.sort((a, b) => a.start.localeCompare(b.start));
}

type IcalRow = {
  encrypted_url: string;
  busy_periods: BusyPeriod[] | null;
  last_synced_at: string | null;
  status: string;
  last_error: string;
};

async function loadRow(workspaceId: string): Promise<IcalRow | null> {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase
    .from("ical_connections")
    .select("encrypted_url, busy_periods, last_synced_at")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return (data as IcalRow | null) ?? null;
}

export async function connectIcalFeed(workspaceId: string, rawUrl: string): Promise<BusyPeriod[]> {
  const url = await validateIcalUrl(rawUrl);
  const feed = await fetchIcalText(url.toString());
  const periods = parseIcalBusyPeriods(feed);
  const supabase = createSupabaseAdminClient();
  const { error } = await supabase.from("ical_connections").upsert({
    workspace_id: workspaceId,
    encrypted_url: encryptGoogleToken(url.toString()),
    status: "connected",
    last_error: "",
    busy_periods: periods,
    last_synced_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (error) throw error;
  return periods;
}

export async function disconnectIcalFeed(workspaceId: string): Promise<void> {
  const supabase = createSupabaseAdminClient();
  const { error } = await supabase.from("ical_connections").delete().eq("workspace_id", workspaceId);
  if (error) throw error;
}

export async function getIcalBusyPeriods(
  workspaceId: string,
  forceRefresh = false,
): Promise<BusyPeriod[]> {
  const row = await loadRow(workspaceId).catch(() => null);
  if (!row) return [];
  const stale = !row.last_synced_at
    || Date.now() - new Date(row.last_synced_at).getTime() > REFRESH_AFTER_MS;
  if (forceRefresh || stale) {
    try {
      const url = decryptGoogleToken(row.encrypted_url);
      const feed = await fetchIcalText(url);
      const periods = parseIcalBusyPeriods(feed);
      const supabase = createSupabaseAdminClient();
      await supabase.from("ical_connections").update({
        busy_periods: periods,
        last_synced_at: new Date().toISOString(),
        status: "connected",
        last_error: "",
        updated_at: new Date().toISOString(),
      }).eq("workspace_id", workspaceId);
      return periods;
    } catch (error) {
      const supabase = createSupabaseAdminClient();
      await supabase.from("ical_connections").update({
        status: "error",
        last_error: error instanceof Error ? error.message.slice(0, 300) : "Ошибка обновления календаря",
        updated_at: new Date().toISOString(),
      }).eq("workspace_id", workspaceId);
      return Array.isArray(row.busy_periods) ? row.busy_periods : [];
    }
  }
  return Array.isArray(row.busy_periods) ? row.busy_periods : [];
}

export async function isExternallyBusy(
  workspaceId: string,
  startsAt: string,
  endsAt: string,
): Promise<boolean> {
  let periods: BusyPeriod[] = [];
  try {
    periods = await getIcalBusyPeriods(workspaceId);
  } catch {
    periods = [];
  }
  try {
    periods = periods.concat(await getPreplyBusyPeriods(workspaceId));
  } catch {
    // Preply cache is optional; iCal periods above still apply.
  }
  const start = new Date(startsAt).getTime();
  const end = new Date(endsAt).getTime();
  return periods.some((p) => new Date(p.start).getTime() < end && new Date(p.end).getTime() > start);
}


export type IcalConnectionStatus = {
  status: string;
  last_error: string;
  last_synced_at: string | null;
};

/** Status only — the encrypted feed URL never leaves the server. */
export async function getIcalConnection(workspaceId: string): Promise<IcalConnectionStatus | null> {
  const row = await loadRow(workspaceId).catch(() => null);
  if (!row) {
    return null;
  }
  return { status: row.status, last_error: row.last_error, last_synced_at: row.last_synced_at };
}

// --- Preply ICS (optional external schedule source) ---
// Preply has no official public calendar API. If the teacher can copy an
// iCal/ICS feed URL from Preply, it is stored encrypted and its busy
// periods block bookings exactly like the Google iCal feed. No passwords,
// no scraping: only a URL the teacher pastes themselves.

type PreplyRow = {
  preply_ics_encrypted: string | null;
  preply_busy_periods: BusyPeriod[] | null;
  preply_last_synced_at: string | null;
  preply_status: string | null;
  preply_last_error: string | null;
};

async function loadPreplyRow(workspaceId: string): Promise<PreplyRow | null> {
  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase.from("workspace_settings")
    .select("preply_ics_encrypted, preply_busy_periods, preply_last_synced_at, preply_status, preply_last_error")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  return (data ?? null) as PreplyRow | null;
}

export async function connectPreplyFeed(workspaceId: string, rawUrl: string): Promise<BusyPeriod[]> {
  const url = await validateIcalUrl(rawUrl);
  const feed = await fetchIcalText(url.toString());
  const periods = parseIcalBusyPeriods(feed);
  const supabase = createSupabaseAdminClient();
  const { error } = await supabase.from("workspace_settings").update({
    preply_ics_encrypted: encryptGoogleToken(url.toString()),
    preply_busy_periods: periods,
    preply_last_synced_at: new Date().toISOString(),
    preply_status: "connected",
    preply_last_error: "",
  }).eq("workspace_id", workspaceId);
  if (error) throw error;
  return periods;
}

export async function disconnectPreplyFeed(workspaceId: string): Promise<void> {
  const supabase = createSupabaseAdminClient();
  const { error } = await supabase.from("workspace_settings").update({
    preply_ics_encrypted: null,
    preply_busy_periods: [],
    preply_last_synced_at: null,
    preply_status: "",
    preply_last_error: "",
  }).eq("workspace_id", workspaceId);
  if (error) throw error;
}

export async function getPreplyBusyPeriods(workspaceId: string): Promise<BusyPeriod[]> {
  const row = await loadPreplyRow(workspaceId).catch(() => null);
  if (!row?.preply_ics_encrypted) return [];
  const stale = !row.preply_last_synced_at
    || Date.now() - new Date(row.preply_last_synced_at).getTime() > REFRESH_AFTER_MS;
  if (stale) {
    try {
      const url = decryptGoogleToken(row.preply_ics_encrypted);
      const feed = await fetchIcalText(url);
      const periods = parseIcalBusyPeriods(feed);
      const supabase = createSupabaseAdminClient();
      await supabase.from("workspace_settings").update({
        preply_busy_periods: periods,
        preply_last_synced_at: new Date().toISOString(),
        preply_status: "connected",
        preply_last_error: "",
      }).eq("workspace_id", workspaceId);
      return periods;
    } catch (error) {
      const supabase = createSupabaseAdminClient();
      try {
        await supabase.from("workspace_settings").update({
          preply_status: "error",
          preply_last_error: error instanceof Error ? error.message.slice(0, 300) : "Ошибка обновления календаря Preply",
        }).eq("workspace_id", workspaceId);
      } catch {
        // Cache update is best-effort.
      }
      return Array.isArray(row.preply_busy_periods) ? row.preply_busy_periods : [];
    }
  }
  return Array.isArray(row.preply_busy_periods) ? row.preply_busy_periods : [];
}

export async function getPreplyConnection(workspaceId: string): Promise<PreplyRow | null> {
  return loadPreplyRow(workspaceId).catch(() => null);
}
