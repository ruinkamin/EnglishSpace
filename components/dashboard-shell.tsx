"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { signOutAction } from "@/app/actions/auth";
import { LanguageSelector, useI18n } from "@/components/locale-provider";
import { ThemeSelector } from "@/components/theme-selector";
import type { WorkspaceRole } from "@/lib/workspace";

type NavItem = readonly [label: string, href: string, icon: string];

const tutorLinks: readonly NavItem[] = [
  ["nav.overview", "/dashboard", "overview"],
  ["nav.calendar", "/dashboard/calendar", "calendar"],
  ["nav.students", "/dashboard/students", "students"],
  ["nav.messages", "/dashboard/messages", "messages"],
  ["nav.library", "/dashboard/library", "library"],
  ["nav.finances", "/dashboard/finances", "finances"],
  ["nav.notifications", "/dashboard/notifications", "bell"],
];

const studentLinks: readonly NavItem[] = [
  ["nav.overview", "/dashboard", "overview"],
  ["nav.calendar", "/dashboard/calendar", "calendar"],
  ["nav.homework", "/dashboard/homework", "homework"],
  ["nav.vocabulary", "/dashboard/vocabulary", "vocabulary"],
  ["nav.library", "/dashboard/library", "library"],
  ["nav.messages", "/dashboard/messages", "messages"],
  ["nav.payments", "/dashboard/finances", "finances"],
];

const icons: Record<string, string> = {
  overview: "M4 13h6V4H4v9Zm0 7h6v-5H4v5Zm9 0h7v-9h-7v9Zm0-16v5h7V4h-7Z",
  calendar: "M7 3v3M17 3v3M4 9h16M5 6h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z",
  students: "M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM17 11a3 3 0 1 0 0-6M21 19v-1a4 4 0 0 0-3-3.9",
  messages: "M20 15a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9Z",
  library: "M12 6.5A4.5 4.5 0 0 0 7.5 4H4v14h4a3 3 0 0 1 4 2.5V6.5ZM12 6.5A4.5 4.5 0 0 1 16.5 4H20v14h-4a3 3 0 0 0-4 2.5",
  finances: "M12 6v12M15.5 9.2c-.6-1-1.9-1.7-3.5-1.7-2 0-3.5.9-3.5 2.3 0 3.2 7 1.6 7 4.7 0 1.4-1.5 2.3-3.5 2.3-1.6 0-2.9-.7-3.5-1.7",
  homework: "M8 4h8a1 1 0 0 1 1 1v15l-5-3-5 3V5a1 1 0 0 1 1-1Z",
  vocabulary: "M4 5h7a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H4V5Zm16 0h-7a2 2 0 0 0-2 2v12a2 2 0 0 1 2-2h7V5Z",
  bell: "M18 15V10a6 6 0 1 0-12 0v5l-2 3h16l-2-3ZM10 21h4",
  settings: "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm8-3.5c0-.6-.1-1.2-.2-1.7l2-1.4-2-3.4-2.3 1a8 8 0 0 0-3-1.7L14 2h-4l-.5 2.4a8 8 0 0 0-3 1.7l-2.3-1-2 3.4 2 1.4a8.6 8.6 0 0 0 0 3.4l-2 1.4 2 3.4 2.3-1a8 8 0 0 0 3 1.7L10 22h4l.5-2.4a8 8 0 0 0 3-1.7l2.3 1 2-3.4-2-1.4c.1-.5.2-1.1.2-1.7Z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5.5-1.5L21 21",
};

function NavIcon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="nav-icon">
      <path d={icons[name] ?? icons.overview} />
    </svg>
  );
}

function GlobalSearch({ placeholder }: { placeholder: string }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  return (
    <form
      className="toolbar-search"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = query.trim();
        if (trimmed) router.push(`/dashboard/search?q=${encodeURIComponent(trimmed)}`);
      }}
    >
      <NavIcon name="search" />
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        type="search"
      />
    </form>
  );
}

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
          {links.map(([label, href, icon]) => {
            const active = href === "/dashboard" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                className={`nav-item${active ? " active" : ""}`}
                href={href}
                key={href}
                aria-current={active ? "page" : undefined}
              >
                <NavIcon name={icon} />
                <span>{t(label)}</span>
              </Link>
            );
          })}
        </nav>
        <div className="sidebar-account">
          <Link className="sidebar-account-main" href={role === "tutor" ? "/dashboard/profile" : "/dashboard/settings"}>
            {avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="avatar-photo" src={avatarUrl} alt="" />
            ) : (
              <span className="avatar" aria-hidden="true">{initials}</span>
            )}
            <span className="account-copy">
              <strong>{fullName || "English Space"}</strong>
              <small>{t(role === "tutor" ? "common.teacher" : "common.student")}</small>
            </span>
          </Link>
          <Link className="sidebar-settings-link" href="/dashboard/settings">
            <NavIcon name="settings" />
            <span>{t("nav.settings")}</span>
          </Link>
        </div>
      </aside>
      <main className="dashboard-content">
        <div className="dashboard-toolbar">
          <GlobalSearch placeholder={t("search.placeholder")} />
          <div className="toolbar-actions">
            {role === "tutor" && (
              <div className="quick-add" role="group" aria-label={t("quick.add")}>
                <Link className="primary-button compact-button" href="/dashboard/students">{t("quick.addStudent")}</Link>
                <Link className="secondary-button compact-button" href="/dashboard/calendar">{t("quick.addLesson")}</Link>
                <Link className="secondary-button compact-button" href="/dashboard/finances">{t("quick.addPayment")}</Link>
              </div>
            )}
            <div className="account-menu-wrap" ref={menuRef}>
              <button
                type="button"
                className="account-menu-button"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={t("nav.myProfile")}
                onClick={() => setMenuOpen((value) => !value)}
              >
                <span className="account-menu-caret" aria-hidden="true">⋯</span>
              </button>
              {menuOpen && (
                <div className="account-menu" role="menu">
                  <div className="account-menu-head">
                    <strong>{fullName || t("nav.myProfile")}</strong>
                    <small>{t(role === "tutor" ? "common.teacher" : "common.student")}</small>
                  </div>
                  <Link className="account-menu-item" href={role === "tutor" ? "/dashboard/profile" : "/dashboard/settings"} role="menuitem">
                    {t("nav.myProfile")}
                  </Link>
                  <Link className="account-menu-item" href="/dashboard/settings" role="menuitem">
                    {t("nav.accountSettings")}
                  </Link>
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
            </div>
          </div>
        </div>
        {children}
      </main>
    </div>
  );
}
