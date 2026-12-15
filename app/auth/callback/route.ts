import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { linkStudentCard } from "@/app/actions/auth";

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const requestedNext = request.nextUrl.searchParams.get("next") ?? "/dashboard";
  const requestedUrl = new URL(requestedNext, request.url);
  const next = requestedNext.startsWith("/") && requestedUrl.origin === request.nextUrl.origin
    ? requestedUrl
    : new URL("/dashboard", request.url);

  if (code) {
    const supabase = await createSupabaseServerClient();
    if (!supabase) {
      return NextResponse.redirect(new URL("/login?setup=required", request.url));
    }
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      const { data } = await supabase.auth.getUser();
      if (data.user) {
        await linkStudentCard(supabase, data.user);
      }
      return NextResponse.redirect(next);
    }
  }

  return NextResponse.redirect(new URL("/login?auth=failed", request.url));
}
