"use client";

import Link from "next/link";
import { LanguageSelector, useI18n } from "@/components/locale-provider";

export function SetupNotice() {
  const { t } = useI18n();
  return (
    <main className="setup-page">
      <section className="setup-card">
        <div className="setup-header">
          <span className="brand-mark" aria-hidden="true">e</span>
          <LanguageSelector />
        </div>
        <p className="eyebrow">{t("setup.eyebrow")}</p>
        <h1>{t("setup.title")}</h1>
        <p>{t("setup.body")}</p>
        <pre><code>NEXT_PUBLIC_SUPABASE_URL={"<project URL>"}{"\n"}NEXT_PUBLIC_SUPABASE_ANON_KEY={"<publishable key>"}</code></pre>
        <p>{t("setup.applyMigration")}</p>
        <p><code>supabase/migrations/202612090001_initial_schema.sql</code></p>
        <p><code>supabase/migrations/202612090002_localization.sql</code></p>
        <p><code>supabase/migrations/202612090003_google_calendar_oauth.sql</code></p>
        <Link href="/" className="secondary-button">{t("setup.home")}</Link>
      </section>
    </main>
  );
}
