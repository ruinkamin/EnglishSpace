"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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
  ["nav.announcements", "/dashboard/announcements"],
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
  avatarUrl = "",
}: {
  children: React.ReactNode;
  role: WorkspaceRole;
  fullName: string;
  avatarUrl?: string;
}) {
  const pathname = usePathname();
  const { t } = useI18n();
  const links = role === "tutor" ? tutorLinks : studentLinks;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const initials = fullName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("") || "ES";

  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    setMenuOpen(false);
  }

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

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
          {role === "tutor" ? (
            <Link className="sidebar-account-main" href="/dashboard/profile">
              <span className="avatar" aria-hidden="true">{initials}</span>
              <span className="account-copy">
                <strong>{fullName || "English Space"}</strong>
                <small>{t("common.teacher")}</small>
              </span>
            </Link>
          ) : (
            <>
              <span className="avatar" aria-hidden="true">{initials}</span>
              <span className="account-copy">
                <strong>{fullName || "English Space"}</strong>
                <small>{t("common.student")}</small>
              </span>
            </>
          )}
          {role === "tutor" && (
            <span className="sidebar-account-links">
              <Link href="/dashboard/settings">{t("nav.accountSettings")}</Link>
            </span>
          )}
        </div>
      </aside>
      <main className="dashboard-content">
        <div className="dashboard-toolbar">
          {role !== "tutor" && <div className="account-menu-wrap" ref={menuRef}>
            <button
              type="button"
              className="account-menu-button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={t("nav.myProfile")}
              onClick={() => setMenuOpen((value) => !value)}
            >
              {avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="avatar-photo" src={avatarUrl} alt="" />
              ) : (
                <span className="avatar" aria-hidden="true">{initials}</span>
              )}
              <span className="account-menu-caret" aria-hidden="true">▾</span>
            </button>
            {menuOpen && (
              <div className="account-menu" role="menu">
                <div className="account-menu-head">
                  <strong>{fullName || t("nav.myProfile")}</strong>
                  <small>{t("common.student")}</small>
                </div>
                <div className="account-menu-row">
                  <ThemeSelector />
                </div>
                <div className="account-menu-row">
                  <LanguageSelector />
                </div>
                <form action={signOutAction}>
                  <button className="account-menu-item account-menu-signout" type="submit" role="menuitem">
                    {t("nav.signOut")}
                  </button>
                </form>
              </div>
            )}
          </div>}
        </div>
        {children}
      </main>
    </div>
  );
}
