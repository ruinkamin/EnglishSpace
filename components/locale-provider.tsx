"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { savePreferredLanguageAction } from "@/app/actions/preferences";
import {
  isLocale,
  languageOptions,
  localeTag,
  translate,
  type Locale,
  type TranslationKey,
  type TranslationParams,
} from "@/lib/i18n/messages";

type LocaleContextValue = {
  locale: Locale;
  setLocale: (locale: Locale) => Promise<void>;
  t: (key: TranslationKey | string, params?: TranslationParams) => string;
  saveError: boolean;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function LocaleProvider({
  children,
  initialLocale,
  userId,
}: {
  children: ReactNode;
  initialLocale: Locale;
  userId: string | null;
}) {
  const [locale, setCurrentLocale] = useState(initialLocale);
  const [saveError, setSaveError] = useState(false);

  const setLocale = useCallback(async (nextLocale: Locale) => {
    setCurrentLocale(nextLocale);
    setSaveError(false);
    document.documentElement.lang = localeTag(nextLocale);
    const storageKey = `english-space-language:${userId ?? "guest"}`;
    window.localStorage.setItem(storageKey, nextLocale);

    if (userId) {
      try {
        const result = await savePreferredLanguageAction(nextLocale);
        if (!result.ok) {
          setSaveError(true);
        }
      } catch {
        setSaveError(true);
      }
    } else {
      document.cookie = [
        `english-space-locale=${nextLocale}`,
        "Path=/",
        "Max-Age=31536000",
        "SameSite=Lax",
        ...(window.location.protocol === "https:" ? ["Secure"] : []),
      ].join("; ");
    }
  }, [userId]);

  const t = useCallback(
    (key: TranslationKey | string, params?: TranslationParams) =>
      translate(locale, key, params),
    [locale],
  );
  const value = useMemo(
    () => ({ locale, setLocale, t, saveError }),
    [locale, setLocale, t, saveError],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useI18n() {
  const value = useContext(LocaleContext);
  if (!value) {
    throw new Error("useI18n must be used within LocaleProvider.");
  }
  return value;
}

export function LanguageSelector({ className = "" }: { className?: string }) {
  const { locale, setLocale, t, saveError } = useI18n();

  return (
    <label className={`language-selector ${className}`.trim()}>
      <span>{t("language.label")}</span>
      <select
        aria-label={t("language.label")}
        value={locale}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (isLocale(value)) {
            void setLocale(value);
          }
        }}
      >
        {languageOptions.map((option) => (
          <option value={option.value} key={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {saveError && (
        <small className="language-save-error" role="status">
          {t("language.saveError")}
        </small>
      )}
    </label>
  );
}
