import { redirect } from "next/navigation";
import { SetupNotice } from "@/components/setup-notice";
import { getSupabaseConfig } from "@/lib/supabase/server";
import { getWorkspaceContext } from "@/lib/workspace";

export default async function CalendarEntryPage() {
  if (!getSupabaseConfig()) {
    return <SetupNotice />;
  }
  const context = await getWorkspaceContext();
  if (!context) {
    redirect("/login");
  }
  redirect("/dashboard/calendar");
}
