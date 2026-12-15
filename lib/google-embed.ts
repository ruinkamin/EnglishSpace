// Helpers for the simplified public Google Calendar display.
// A teacher pastes an ordinary calendar link (e.g.
// https://calendar.google.com/calendar/u/0?cid=...) of a PUBLIC calendar;
// we derive the Embed URL for an iframe and, best-effort, the public
// basic.ics feed for read-only busy-period import. No OAuth, no secrets.

export type PublicGoogleCalendar = {
  calendarId: string;
  embedUrl: string;
  publicIcalUrl: string;
};

function decodeCid(cid: string): string {
  const cleaned = cid.replace(/-/g, "+").replace(/_/g, "/");
  const padded = cleaned + "=".repeat((4 - (cleaned.length % 4)) % 4);
  try {
    const decoded = Buffer.from(padded, "base64").toString("utf8");
    // Calendar ids decode to an email-like id (user@... or ...@group.calendar.google.com).
    if (/^[^\s@/]+@[^\s@/]+$/.test(decoded)) {
      return decoded;
    }
  } catch {
    // fall through to the raw value
  }
  return cid;
}

function isValidCalendarId(id: string): boolean {
  return id.length >= 3 && id.length <= 200 && /^[A-Za-z0-9._%+-]+(@[A-Za-z0-9.-]+)?$/.test(id);
}

export function googleEmbedUrlForId(calendarId: string): string {
  return `https://calendar.google.com/calendar/embed?src=${encodeURIComponent(calendarId)}`;
}

export function parseGoogleCalendarLink(input: string): PublicGoogleCalendar | null {
  const raw = input.trim();
  if (!raw) return null;

  let calendarId: string | null = null;

  if (/^https?:\/\//i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (!/(^|\.)google\.com$/i.test(url.hostname) && !/google\./i.test(url.hostname)) {
      return null;
    }
    const cid = url.searchParams.get("cid");
    const src = url.searchParams.get("src");
    if (src) {
      calendarId = src;
    } else if (cid) {
      calendarId = decodeCid(cid);
    } else {
      const icalMatch = /\/calendar\/ical\/([^/]+)\//.exec(url.pathname);
      if (icalMatch) {
        try {
          calendarId = decodeURIComponent(icalMatch[1]);
        } catch {
          calendarId = icalMatch[1];
        }
      }
    }
    if (!calendarId) return null;
  } else if (/^[^\s@]+@[^\s@]+$/.test(raw)) {
    calendarId = raw;
  } else {
    return null;
  }

  if (!isValidCalendarId(calendarId)) return null;

  return {
    calendarId,
    embedUrl: googleEmbedUrlForId(calendarId),
    publicIcalUrl: `https://calendar.google.com/calendar/ical/${encodeURIComponent(calendarId)}/public/basic.ics`,
  };
}
