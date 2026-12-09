import { redirect } from "next/navigation";
import { DashboardShell } from "@/components/dashboard-shell";
import { SetupNotice } from "@/components/setup-notice";
import { getWorkspaceContext } from "@/lib/workspace";
import { getSupabaseConfig } from "@/lib/supabase/server";

export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  if (!getSupabaseConfig()) {
    return <SetupNotice />;
  }

  const context = await getWorkspaceContext();
  if (!context) {
    redirect("/login");
  }

  const fullName = typeof context.user.user_metadata.full_name === "string"
    ? context.user.user_metadata.full_name
    : context.user.email ?? "";

  return (
    <DashboardShell
      role={context.role}
      fullName={fullName}
    >
      {children}
    </DashboardShell>
  );
}
