import { NextResponse } from "next/server";
import { monobankToken, verifyMonobankWebhookSignature } from "@/lib/monobank";
import { settleMonobankInvoice } from "@/lib/monobank-settlement";

export async function POST(request: Request) {
  const token = monobankToken();
  if (!token) {
    return NextResponse.json({ error: "Monobank is not configured." }, { status: 503 });
  }
  // The signature covers the raw body bytes and must be checked before any parsing.
  const rawBody = new Uint8Array(await request.arrayBuffer());
  let signatureValid = false;
  try {
    signatureValid = await verifyMonobankWebhookSignature(rawBody, request.headers.get("x-sign"), token);
  } catch (error) {
    console.error("Monobank public key unavailable", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Unable to verify signature." }, { status: 503 });
  }
  if (!signatureValid) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }
  let invoiceId = "";
  try {
    const body = JSON.parse(new TextDecoder().decode(rawBody)) as { invoiceId?: unknown };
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
