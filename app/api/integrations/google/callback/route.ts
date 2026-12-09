import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  googleOAuthConfig,
  listGoogleCalendars,
  saveGoogleOAuthConnection,
} from "@/lib/google-calendar";
import { getWorkspaceContext } from "@/lib/workspace";

export const runtime = "nodejs";

const stateCookie = "english-space-google-oauth";

type OAuthState = {
  state: string;
  userId: string;
  workspaceId: string;
};

function redirect(request: NextRequest, status: string) {
  const response = NextResponse.redirect(
    new URL(`/dashboard/settings?calendar=${status}`, request.url),
  );
  response.cookies.set(stateCookie, "", {
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "lax",
    path: "/api/integrations/google",
    maxAge: 0,
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function decodeState(value: string | undefined): OAuthState | null {
  if (!value) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (
      typeof parsed === "object" && parsed !== null
      && "state" in parsed && typeof parsed.state === "string"
      && "userId" in parsed && typeof parsed.userId === "string"
      && "workspaceId" in parsed && typeof parsed.workspaceId === "string"
    ) {
      return parsed as OAuthState;
    }
  } catch {
    return null;
  }
  return null;
}

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function isDuplicateGoogleAccount(error: unknown) {
  return typeof error === "object" && error !== null
    && "code" in error && error.code === "23505";
}

export async function GET(request: NextRequest) {
  const providerError = request.nextUrl.searchParams.get("error");
  if (providerError) {
    return redirect(request, "oauth_denied");
  }

  const code = request.nextUrl.searchParams.get("code");
  const returnedState = request.nextUrl.searchParams.get("state");
  const savedState = decodeState(request.cookies.get(stateCookie)?.value);
  if (!code || !returnedState || !savedState || !safeEqual(returnedState, savedState.state)) {
    return redirect(request, "state_error");
  }

  const current = await getWorkspaceContext();
  if (
    !current || current.role !== "tutor"
    || current.user.id !== savedState.userId
    || current.workspaceId !== savedState.workspaceId
  ) {
    return redirect(request, "state_error");
  }

  try {
    const config = googleOAuthConfig();
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
      }),
      cache: "no-store",
    });
    const tokens = await tokenResponse.json() as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    if (!tokenResponse.ok || !tokens.access_token || !tokens.expires_in) {
      return redirect(request, "oauth_error");
    }
    const grantedScopes = new Set((tokens.scope ?? "").split(/\s+/));
    if (
      !grantedScopes.has("https://www.googleapis.com/auth/calendar.events")
      || !grantedScopes.has("https://www.googleapis.com/auth/calendar.calendarlist.readonly")
    ) {
      return redirect(request, "oauth_error");
    }

    const userInfoResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      cache: "no-store",
    });
    const userInfo = await userInfoResponse.json() as { email?: string; email_verified?: boolean };
    if (!userInfoResponse.ok || !userInfo.email || userInfo.email_verified !== true) {
      return redirect(request, "oauth_error");
    }

    const calendars = await listGoogleCalendars(tokens.access_token);
    await saveGoogleOAuthConnection(current, {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresIn: tokens.expires_in,
      scopes: tokens.scope ?? "",
      accountEmail: userInfo.email,
      calendars,
    });
  } catch (error) {
    return redirect(request, isDuplicateGoogleAccount(error) ? "account_in_use" : "oauth_error");
  }

  return redirect(request, "connected");
}
