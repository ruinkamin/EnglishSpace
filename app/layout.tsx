import type { Metadata } from "next";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { LocaleProvider } from "@/components/locale-provider";
import { isLocale, localeTag, type Locale } from "@/lib/i18n/messages";
import { isTheme, THEME_COOKIE, type Theme } from "@/lib/theme";
import { createSupabaseServerClient, getSupabaseConfig } from "@/lib/supabase/server";
import "./globals.css";

export const metadata: Metadata = {
  title: "English Space — learning workspace",
  description: "Manage lessons, students, and learning progress in one place.",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const cookieStore = await cookies();
  const cookieLocale = cookieStore.get("english-space-locale")?.value;
  const cookieTheme = cookieStore.get(THEME_COOKIE)?.value;
  const theme: Theme = isTheme(cookieTheme) ? cookieTheme : "light";
  let locale: Locale = isLocale(cookieLocale) ? cookieLocale : "en";
  let userId: string | null = null;

  if (getSupabaseConfig()) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();
      if (userError && !isAuthSessionMissingError(userError)) {
        throw userError;
      }
      if (user) {
        userId = user.id;
        const { data: profile, error: profileError } = await supabase
          .from("profiles")
          .select("preferred_language")
          .eq("id", user.id)
          .maybeSingle();
        if (profileError) {
          throw profileError;
        }
        if (isLocale(profile?.preferred_language)) {
          locale = profile.preferred_language;
        }
      }
    }
  }

  return (
    <html lang={localeTag(locale)} data-theme={theme} suppressHydrationWarning>
      <body>
        <LocaleProvider initialLocale={locale} userId={userId}>
          {children}
        </LocaleProvider>
      </body>
    </html>
  );
}
