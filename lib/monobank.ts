import { createPublicKey, verify as verifySignature, type KeyObject } from "node:crypto";

const MONOBANK_API = "https://api.monobank.ua/api/merchant/invoice";
export const MONOBANK_PUBKEY_URL = "https://api.monobank.ua/api/merchant/pubkey";
const UAH_CCY = 980;
const PUBKEY_TTL_MS = 24 * 60 * 60 * 1000;
const PUBKEY_FORCE_REFRESH_COOLDOWN_MS = 60 * 1000;

export type MonobankInvoice = { invoiceId: string; pageUrl: string };
export type MonobankStatus =
  | "created"
  | "processing"
  | "hold"
  | "success"
  | "failure"
  | "reversed"
  | "expired";
export type MonobankInvoiceStatus = {
  invoiceId: string;
  status: MonobankStatus;
  amount: number;
  ccy: number;
  reference: string | null;
  failureReason: string | null;
};

export function monobankToken(): string | null {
  const token = process.env.MONOBANK_ACQUIRING_TOKEN?.trim();
  return token ? token : null;
}

type MonobankKeyState = {
  cached: { key: KeyObject; fetchedAt: number } | null;
  inFlight: Promise<KeyObject> | null;
  lastForcedRefreshAt: number;
};

const keyState: MonobankKeyState = ((globalThis as typeof globalThis & { __monobankPubKeyState?: MonobankKeyState }).__monobankPubKeyState ??= {
  cached: null,
  inFlight: null,
  lastForcedRefreshAt: 0,
});

/** GET /api/merchant/pubkey returns the X.509 ECDSA public key as base64-encoded PEM. */
export function monobankPublicKeyFromBase64(keyBase64: string): KeyObject {
  const trimmed = keyBase64.trim();
  if (!trimmed) throw new Error("Monobank returned an empty public key.");
  const pem = Buffer.from(trimmed, "base64").toString("utf8");
  if (!pem.includes("-----BEGIN PUBLIC KEY-----")) {
    throw new Error("Monobank returned an unexpected public key format.");
  }
  return createPublicKey(pem);
}

async function fetchMonobankPublicKey(token: string): Promise<KeyObject> {
  const response = await fetch(MONOBANK_PUBKEY_URL, { headers: { "X-Token": token }, cache: "no-store" });
  const text = await response.text();
  if (!response.ok) throw new Error(`Monobank public key request failed (${response.status}).`);
  let parsed: { key?: unknown };
  try {
    parsed = JSON.parse(text) as { key?: unknown };
  } catch {
    throw new Error("Monobank returned an invalid public key response.");
  }
  if (typeof parsed?.key !== "string") throw new Error("Monobank returned an empty public key.");
  return monobankPublicKeyFromBase64(parsed.key);
}

/** Cached ECDSA public key. Monobank asks to cache it and only fetch a new one when verification stops working. */
export async function getMonobankPublicKey(token: string, forceRefresh = false): Promise<KeyObject> {
  if (!forceRefresh && keyState.cached && Date.now() - keyState.cached.fetchedAt < PUBKEY_TTL_MS) {
    return keyState.cached.key;
  }
  if (keyState.inFlight) return keyState.inFlight;
  const request = fetchMonobankPublicKey(token)
    .then((key) => {
      keyState.cached = { key, fetchedAt: Date.now() };
      return key;
    })
    .finally(() => {
      if (keyState.inFlight === request) keyState.inFlight = null;
    });
  keyState.inFlight = request;
  return request;
}

export function clearMonobankPublicKeyCache(): void {
  keyState.cached = null;
  keyState.inFlight = null;
  keyState.lastForcedRefreshAt = 0;
}

/**
 * X-Sign = base64(ECDSA SHA-256 ASN.1 DER signature over the raw request body bytes),
 * verified with the public key from GET /api/merchant/pubkey.
 * https://monobank.ua/api-docs/acquiring/dev/webhooks/verify
 */
export function verifyMonobankSignature(rawBody: Uint8Array, xSign: string | null, publicKey: KeyObject): boolean {
  if (!xSign || rawBody.length === 0) return false;
  const signatureText = xSign.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signatureText)) return false;
  const signature = Buffer.from(signatureText, "base64");
  if (signature.length < 8 || signature.length > 160) return false;
  try {
    return verifySignature("sha256", rawBody, publicKey, signature);
  } catch {
    return false;
  }
}

/**
 * Verifies a webhook with the cached key. If the signature no longer matches (Monobank rotated
 * its key), fetches a fresh key and retries — at most once per minute to avoid hammering the API.
 * Throws only when the public key itself cannot be obtained.
 */
export async function verifyMonobankWebhookSignature(rawBody: Uint8Array, xSign: string | null, token: string): Promise<boolean> {
  if (!xSign) return false;
  const cached = await getMonobankPublicKey(token, false);
  if (verifyMonobankSignature(rawBody, xSign, cached)) return true;
  const now = Date.now();
  if (now - keyState.lastForcedRefreshAt < PUBKEY_FORCE_REFRESH_COOLDOWN_MS) return false;
  keyState.lastForcedRefreshAt = now;
  const refreshed = await getMonobankPublicKey(token, true);
  return verifyMonobankSignature(rawBody, xSign, refreshed);
}

export function toKopecks(amount: number): number {
  return Math.round(amount * 100);
}

export function normalizeMonobankStatus(value: unknown): MonobankStatus | null {
  const allowed: MonobankStatus[] = ["created", "processing", "hold", "success", "failure", "reversed", "expired"];
  return typeof value === "string" && (allowed as string[]).includes(value) ? (value as MonobankStatus) : null;
}

export async function createMonobankInvoice(input: {
  token: string;
  amountKopecks: number;
  redirectUrl: string;
  webHookUrl: string;
  reference: string;
  destination: string;
}): Promise<MonobankInvoice> {
  const response = await fetch(`${MONOBANK_API}/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Token": input.token },
    body: JSON.stringify({
      amount: input.amountKopecks,
      ccy: UAH_CCY,
      redirectUrl: input.redirectUrl,
      webHookUrl: input.webHookUrl,
      paymentType: "debit",
      reference: input.reference,
      destination: input.destination.slice(0, 280),
      validity: 3600,
    }),
    cache: "no-store",
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Monobank invoice creation failed (${response.status}): ${text.slice(0, 300)}`);
  }
  const parsed = JSON.parse(text) as { invoiceId?: string; pageUrl?: string };
  if (!parsed.invoiceId || !parsed.pageUrl) {
    throw new Error("Monobank returned an invoice without id or payment page.");
  }
  return { invoiceId: parsed.invoiceId, pageUrl: parsed.pageUrl };
}

export async function getMonobankInvoiceStatus(token: string, invoiceId: string): Promise<MonobankInvoiceStatus> {
  const response = await fetch(`${MONOBANK_API}/status?invoiceId=${encodeURIComponent(invoiceId)}`, {
    headers: { "X-Token": token },
    cache: "no-store",
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Monobank status check failed (${response.status}): ${text.slice(0, 300)}`);
  }
  const parsed = JSON.parse(text) as Record<string, unknown>;
  const status = normalizeMonobankStatus(parsed.status);
  if (!status) {
    throw new Error("Monobank returned an unknown invoice status.");
  }
  return {
    // Missing fields stay empty/zero so the settlement check rejects them instead of assuming a match.
    invoiceId: typeof parsed.invoiceId === "string" ? parsed.invoiceId : "",
    status,
    amount: typeof parsed.amount === "number" ? parsed.amount : Number.NaN,
    ccy: typeof parsed.ccy === "number" ? parsed.ccy : 0,
    reference: typeof parsed.reference === "string" ? parsed.reference : null,
    failureReason: typeof parsed.failureReason === "string" ? parsed.failureReason : null,
  };
}

/**
 * Checks that a status read back from Monobank belongs to the invoice we created:
 * the amount in kopecks, UAH currency and our reference (the local invoice id) must match.
 * The caller additionally checks that status.invoiceId equals the stored Monobank invoice id.
 */
export function monobankStatusMatchesInvoice(
  invoice: { id: string; amount: number; currency: string },
  status: MonobankInvoiceStatus,
): boolean {
  return (
    Math.round(Number(invoice.amount) * 100) === status.amount &&
    status.ccy === UAH_CCY &&
    invoice.currency === "UAH" &&
    (!status.reference || status.reference === invoice.id)
  );
}

/** Maps a Monobank status to the invoice table's status check constraint. */
export function invoiceStatusFor(status: MonobankStatus): "processing" | "success" | "failure" | "reversed" | "expired" {
  if (status === "success") return "success";
  if (status === "failure") return "failure";
  if (status === "reversed") return "reversed";
  if (status === "expired") return "expired";
  return "processing";
}
