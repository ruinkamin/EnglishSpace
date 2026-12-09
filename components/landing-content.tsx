"use client";

import Link from "next/link";
import { LanguageSelector, useI18n } from "@/components/locale-provider";

export function LandingContent({ configured }: { configured: boolean }) {
  const { t } = useI18n();

  return (
    <main className="landing-page">
      <header className="landing-header">
        <Link className="brand" href="/">
          <span className="brand-mark" aria-hidden="true">e</span>
          <span>English Space</span>
        </Link>
        <nav className="landing-nav" aria-label={t("nav.primary")}>
          <Link href="#features">{t("landing.featuresNav")}</Link>
          <Link href="/login">{t("landing.signIn")}</Link>
          <LanguageSelector className="landing-language" />
          <Link className="primary-button compact-button" href="/register">{t("landing.getStarted")}</Link>
        </nav>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">{t("landing.eyebrow")}</p>
          <h1>{t("landing.headline")}</h1>
          <p className="hero-description">{t("landing.description")}</p>
          <div className="hero-actions">
            <Link className="primary-button" href="/register">{t("landing.createWorkspace")}</Link>
            <Link className="secondary-button" href="/register/student">{t("landing.student")}</Link>
          </div>
          {!configured && (
            <p className="setup-notice" role="status">{t("landing.setupNotice")}</p>
          )}
        </div>
      </section>

      <section className="landing-features" id="features" aria-label={t("landing.features")}>
        <article><span className="feature-index">01</span><h2>{t("landing.featureCalendar.title")}</h2><p>{t("landing.featureCalendar.body")}</p></article>
        <article><span className="feature-index">02</span><h2>{t("landing.featureStudent.title")}</h2><p>{t("landing.featureStudent.body")}</p></article>
        <article><span className="feature-index">03</span><h2>{t("landing.featureProgress.title")}</h2><p>{t("landing.featureProgress.body")}</p></article>
      </section>
    </main>
  );
}
