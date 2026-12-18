import { createHmac, timingSafeEqual } from "node:crypto";

const MONOBANK_API = "https://api.monobank.ua/api/merchant/invoice";
const UAH_CCY = 980;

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

/** X-Sign = base64(HMAC-SHA256(raw body, acquiring token)). */
export function monobankSignature(rawBody: string, token: string): string {
  return createHmac("sha256", token).update(rawBody, "utf8").digest("base64");
}

export function verifyMonobankSignature(rawBody: string, xSign: string | null, token: string): boolean {
  if (!xSign) return false;
  const expected = Buffer.from(monobankSignature(rawBody, token), "utf8");
  const given = Buffer.from(xSign.trim(), "utf8");
  if (expected.length !== given.length) return false;
  return timingSafeEqual(expected, given);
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
    invoiceId: String(parsed.invoiceId ?? invoiceId),
    status,
    amount: Number(parsed.amount ?? 0),
    ccy: Number(parsed.ccy ?? UAH_CCY),
    reference: typeof parsed.reference === "string" ? parsed.reference : null,
    failureReason: typeof parsed.failureReason === "string" ? parsed.failureReason : null,
  };
}

/** Maps a Monobank status to the invoice table's status check constraint. */
export function invoiceStatusFor(status: MonobankStatus): "processing" | "success" | "failure" | "reversed" | "expired" {
  if (status === "success") return "success";
  if (status === "failure" || status === "hold") return "failure";
  if (status === "reversed") return "reversed";
  if (status === "expired") return "expired";
  return "processing";
}
