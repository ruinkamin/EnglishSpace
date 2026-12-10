"use server";

import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isLocale, type Locale } from "@/lib/i18n/messages";

export async function savePreferredLanguageAction(value: Locale) {
  if (!isLocale(value)) {
    return { ok: false as const };
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { ok: false as const };
  }

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError && !isAuthSessionMissingError(userError)) {
    throw userError;
  }
  if (!user) {
    return { ok: true as const };
  }

  const { data, error } = await supabase
    .from("profiles")
    .update({ preferred_language: value })
    .eq("id", user.id)
    .select("id")
    .maybeSingle();

  if (error) {
    throw error;
  }
  if (!data) {
    return { ok: false as const };
  }
  return { ok: true as const };
}
