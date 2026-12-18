import { NextResponse } from "next/server";
import { monobankToken, verifyMonobankSignature } from "@/lib/monobank";
import { settleMonobankInvoice } from "@/lib/monobank-settlement";

export async function POST(request: Request) {
  const token = monobankToken();
  if (!token) {
    return NextResponse.json({ error: "Monobank is not configured." }, { status: 503 });
  }
  const rawBody = await request.text();
  if (!verifyMonobankSignature(rawBody, request.headers.get("x-sign"), token)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }
  let invoiceId = "";
  try {
    const body = JSON.parse(rawBody) as { invoiceId?: unknown };
    invoiceId = typeof body.invoiceId === "string" ? body.invoiceId : "";
  } catch {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }
  if (!invoiceId) {
    return NextResponse.json({ ok: true, ignored: true });
  }
  try {
    // The body status is never trusted on its own: settleMonobankInvoice re-checks it via the API.
    const result = await settleMonobankInvoice(invoiceId);
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    console.error("Monobank webhook settlement failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Settlement failed." }, { status: 500 });
  }
}
