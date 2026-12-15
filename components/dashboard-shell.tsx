"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOutAction } from "@/app/actions/auth";
import { LanguageSelector, useI18n } from "@/components/locale-provider";
import { ThemeSelector } from "@/components/theme-selector";
import type { WorkspaceRole } from "@/lib/workspace";

const tutorLinks = [
  ["nav.overview", "/dashboard"],
  ["nav.notifications", "/dashboard/notifications"],
  ["nav.students", "/dashboard/students"],
  ["nav.calendar", "/dashboard/calendar"],
  ["nav.lessons", "/dashboard/lessons"],
  ["nav.bookings", "/dashboard/bookings"],
  ["nav.homework", "/dashboard/homework"],
  ["nav.vocabulary", "/dashboard/vocabulary"],
  ["nav.payments", "/dashboard/payments"],
  ["nav.library", "/dashboard/library"],
  ["nav.reports", "/dashboard/reports"],
  ["nav.messages", "/dashboard/messages"],
  ["nav.profile", "/dashboard/profile"],
        ["nav.settings", "/dashboard/settings"],
] as const;

const studentLinks = [
  ["nav.overview", "/dashboard"],
  ["nav.notifications", "/dashboard/notifications"],
  ["nav.calendar", "/dashboard/calendar"],
  ["nav.homework", "/dashboard/homework"],
  ["nav.lessons", "/dashboard/lessons"],
  ["nav.vocabulary", "/dashboard/vocabulary"],
  ["nav.payments", "/dashboard/payments"],
  ["nav.library", "/dashboard/library"],
  ["nav.reports", "/dashboard/reports"],
  ["nav.messages", "/dashboard/messages"],
] as const;

export function DashboardShell({
  children,
  role,
  fullName,
}: {
  children: React.ReactNode;
  role: WorkspaceRole;
  fullName: string;
}) {
  const pathname = usePathname();
  const { t } = useI18n();
  const links = role === "tutor" ? tutorLinks : studentLinks;
  const initials = fullName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("") || "ES";

  return (
    <div className="dashboard-shell">
      <aside className="sidebar dashboard-sidebar">
        <Link className="brand" href="/dashboard">
          <span className="brand-mark" aria-hidden="true">e</span>
          <span>English Space</span>
        </Link>
        <nav className="navigation" aria-label={t("nav.primary")}>
          {links.map(([label, href]) => (
            <Link
              className={`nav-item${pathname === href ? " active" : ""}`}
              href={href}
              key={href}
              aria-current={pathname === href ? "page" : undefined}
            >
              {t(label)}
            </Link>
          ))}
        </nav>
        <div className="sidebar-account">
          <span className="avatar">{initials}</span>
          <span className="account-copy">
            <strong>{fullName || t("nav.profile")}</strong>
            <small>{role === "tutor" ? t("common.teacher") : t("common.student")}</small>
          </span>
          <form action={signOutAction}>
            <button className="icon-button" aria-label={t("nav.signOut")} title={t("nav.signOut")}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
                <path d="M10 4H5.5A1.5 1.5 0 0 0 4 5.5v13A1.5 1.5 0 0 0 5.5 20H10" />
                <path d="M14 8l4 4-4 4M18 12H9" />
              </svg>
            </button>
          </form>
        </div>
      </aside>
      <main className="dashboard-content">
        <div className="dashboard-toolbar"><ThemeSelector /><LanguageSelector /></div>
        {children}
      </main>
    </div>
  );
}
