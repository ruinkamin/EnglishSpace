export const THEMES = ["light", "semi-dark", "dark"] as const;

export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = "english-space-theme";

export function isTheme(value: string | undefined | null): value is Theme {
  return value === "light" || value === "semi-dark" || value === "dark";
}

export function themeCookieHeader(theme: Theme): string {
  const parts = [
    `${THEME_COOKIE}=${theme}`,
    "Path=/",
    "Max-Age=31536000",
    "SameSite=Lax",
  ];
  if (typeof window !== "undefined" && window.location.protocol === "https:") {
    parts.push("Secure");
  }
  return parts.join("; ");
}
