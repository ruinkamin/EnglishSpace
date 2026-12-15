export const SUPPORTED_CURRENCIES = [
  { code: "UAH", symbol: "₴" },
  { code: "USD", symbol: "$" },
  { code: "EUR", symbol: "€" },
] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number]["code"];

export const DEFAULT_CURRENCY: SupportedCurrency = "UAH";

export function isSupportedCurrency(value: unknown): value is SupportedCurrency {
  return SUPPORTED_CURRENCIES.some((c) => c.code === value);
}

/**
 * Returns the value when it is a supported currency, otherwise the fallback.
 * Historical payments in other currencies (e.g. RUB) are never converted;
 * this only governs which currency new settings/payments may use.
 */
export function normalizeCurrency(
  value: unknown,
  fallback: SupportedCurrency = DEFAULT_CURRENCY,
): SupportedCurrency {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return isSupportedCurrency(code) ? code : fallback;
}
