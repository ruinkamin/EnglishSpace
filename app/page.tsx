import { redirect } from "next/navigation";
import { LandingContent } from "@/components/landing-content";
import { createSupabaseServerClient, getSupabaseConfig } from "@/lib/supabase/server";

export default async function HomePage() {
  if (getSupabaseConfig()) {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase!.auth.getUser();
    if (user) {
      redirect("/dashboard");
    }
  }

  return (
    <LandingContent configured={Boolean(getSupabaseConfig())} />
  );
}
