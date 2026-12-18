import { NextResponse } from "next/server";
import { monobankToken } from "@/lib/monobank";
import { settleMonobankInvoice } from "@/lib/monobank-settlement";

/**
 * Browser return page from Monobank. It only triggers a verified status check:
 * the balance is never updated from the redirect parameters themselves.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const invoiceId = url.searchParams.get("invoiceId") ?? "";
  let outcome = "pending";
  if (invoiceId && monobankToken()) {
    try {
      const result = await settleMonobankInvoice(invoiceId);
      outcome = result === "paid" || result === "already_paid" ? "success" : result === "mismatch" ? "error" : "pending";
    } catch {
      outcome = "pending";
    }
  }
  const target = new URL("/dashboard/finances", url.origin);
  target.searchParams.set("payment", outcome);
  return NextResponse.redirect(target, 303);
}
