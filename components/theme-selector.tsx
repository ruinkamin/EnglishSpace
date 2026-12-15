"use client";

import { useEffect, useRef } from "react";
import { useI18n } from "@/components/locale-provider";
import { isTheme, themeCookieHeader, THEMES, type Theme } from "@/lib/theme";

export function ThemeSelector() {
  const { t } = useI18n();
  const selectRef = useRef<HTMLSelectElement>(null);

  // The server renders the cookie theme; sync once if it differs (no re-render needed).
  useEffect(() => {
    const stored = document.documentElement.dataset.theme;
    if (selectRef.current && isTheme(stored)) {
      selectRef.current.value = stored;
    }
  }, []);

  const apply = (next: Theme) => {
    document.documentElement.dataset.theme = next;
    document.cookie = themeCookieHeader(next);
    try {
      window.localStorage.setItem("english-space-theme", next);
    } catch {
      // Storage can be unavailable (private mode); the cookie still persists.
    }
  };

  return (
    <label className="language-selector theme-selector">
      <span>{t("theme.label")}</span>
      <select
        ref={selectRef}
        aria-label={t("theme.label")}
        defaultValue="light"
        onChange={(event) => {
          const next = event.target.value;
          if (isTheme(next)) {
            apply(next);
          }
        }}
      >
        {THEMES.map((value) => (
          <option key={value} value={value}>
            {t(`theme.${value === "semi-dark" ? "semiDark" : value}`)}
          </option>
        ))}
      </select>
    </label>
  );
}
