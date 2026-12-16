import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { runGoogleCalendarSync } from "@/lib/google-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Scheduled two-way sync for every connected workspace.
 * Vercel calls this with `Authorization: Bearer <CRON_SECRET>`.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const supabase = createSupabaseAdminClient();
  const { data, error } = await supabase.rpc("server_google_calendar_connections");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const connections = (data ?? []) as {
    workspace_id: string;
    tutor_user_id: string;
    timezone: string | null;
    selected_calendar_id: string | null;
  }[];

  const results: { workspaceId: string; status: string; summary?: unknown }[] = [];
  for (const connection of connections) {
    try {
      const summary = await runGoogleCalendarSync({
        supabase,
        workspaceId: connection.workspace_id,
        timezone: connection.timezone ?? "Europe/Kyiv",
        role: "tutor",
        user: { id: connection.tutor_user_id } as User,
      });
      results.push({ workspaceId: connection.workspace_id, status: "ok", summary });
    } catch (syncError) {
      results.push({
        workspaceId: connection.workspace_id,
        status: syncError instanceof Error ? syncError.message : "failed",
      });
    }
  }

  return NextResponse.json({ connections: connections.length, results }, {
    headers: { "Cache-Control": "no-store" },
  });
}
