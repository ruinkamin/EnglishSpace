import { isAuthSessionMissingError, type User } from "@supabase/supabase-js";
import { isLocale, type Locale } from "@/lib/i18n/messages";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type WorkspaceRole = "tutor" | "student" | "parent";

export type WorkspaceContext = {
  supabase: NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>;
  user: User;
  workspaceId: string;
  timezone: string;
  role: WorkspaceRole;
  preferredLanguage: Locale;
};

export async function getWorkspaceContext(): Promise<WorkspaceContext | null> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return null;
  }

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError && !isAuthSessionMissingError(userError)) {
    throw userError;
  }
  if (!user) {
    return null;
  }

  const [membershipResult, profileResult] = await Promise.all([
    supabase
      .from("workspace_members")
      .select("workspace_id, role, workspaces(timezone)")
      .eq("user_id", user.id)
      .limit(1)
      .maybeSingle(),
    supabase
      .from("profiles")
      .select("preferred_language")
      .eq("id", user.id)
      .maybeSingle(),
  ]);

  if (membershipResult.error) {
    throw membershipResult.error;
  }
  if (profileResult.error) {
    throw profileResult.error;
  }
  if (!membershipResult.data) {
    return null;
  }

  const membership = membershipResult.data;
  const workspace = membership.workspaces as { timezone?: string } | null;
  return {
    supabase,
    user,
    workspaceId: membership.workspace_id,
    timezone: workspace?.timezone ?? "UTC",
    role: membership.role as WorkspaceRole,
    preferredLanguage: isLocale(profileResult.data?.preferred_language)
      ? profileResult.data.preferred_language
      : "en",
  };
}

export function requireTutor(role: WorkspaceRole) {
  if (role !== "tutor") {
    throw new Error("Эта функция доступна только преподавателю.");
  }
}
