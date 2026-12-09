import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getWorkspaceContext } from "@/lib/workspace";
import { googleOAuthConfig } from "@/lib/google-calendar";

export const runtime = "nodejs";

const stateCookie = "english-space-google-oauth";
const scopes = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
].join(" ");

function settingsRedirect(request: NextRequest, status: string) {
  return NextResponse.redirect(new URL(`/dashboard/settings?calendar=${status}`, request.url));
}

export async function GET(request: NextRequest) {
  const context = await getWorkspaceContext();
  if (!context) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (context.role !== "tutor") {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  let config: ReturnType<typeof googleOAuthConfig>;
  try {
    config = googleOAuthConfig();
  } catch {
    return settingsRedirect(request, "setup_required");
  }

  const state = randomBytes(32).toString("base64url");
  const statePayload = Buffer.from(JSON.stringify({
    state,
    userId: context.user.id,
    workspaceId: context.workspaceId,
  })).toString("base64url");
  const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizationUrl.searchParams.set("client_id", config.clientId);
  authorizationUrl.searchParams.set("redirect_uri", config.redirectUri);
  authorizationUrl.searchParams.set("response_type", "code");
  authorizationUrl.searchParams.set("scope", scopes);
  authorizationUrl.searchParams.set("state", state);
  authorizationUrl.searchParams.set("access_type", "offline");
  authorizationUrl.searchParams.set("prompt", "consent");
  authorizationUrl.searchParams.set("include_granted_scopes", "true");

  const response = NextResponse.redirect(authorizationUrl);
  response.cookies.set(stateCookie, statePayload, {
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "lax",
    path: "/api/integrations/google",
    maxAge: 600,
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
