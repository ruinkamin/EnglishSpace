import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getMonobankInvoiceStatus, invoiceStatusFor, monobankStatusMatchesInvoice, monobankToken } from "@/lib/monobank";
import { notifyTutorTelegram, siteUrl } from "@/lib/telegram";

export type SettlementResult = "paid" | "already_paid" | "updated" | "ignored" | "mismatch";

/**
 * Confirms an invoice with Monobank (the source of truth) and settles it idempotently.
 * Safe to call from the webhook and from the return page: a success is credited exactly once.
 */
export async function settleMonobankInvoice(monoInvoiceId: string): Promise<SettlementResult> {
  const token = monobankToken();
  if (!token) throw new Error("Monobank is not configured.");
  const admin = createSupabaseAdminClient();
  const { data: invoice, error } = await admin.from("payment_invoices")
    .select("id, workspace_id, student_id, lessons_count, amount, currency, status, students(full_name)")
    .eq("mono_invoice_id", monoInvoiceId).maybeSingle();
  if (error) throw error;
  if (!invoice) return "ignored";
  if (invoice.status === "success") return "already_paid";

  const status = await getMonobankInvoiceStatus(token, monoInvoiceId);
  // Everything we credit must match the invoice we created: same Monobank invoice, same amount
  // in kopecks, UAH only, and our own reference (the local invoice id) when Monobank echoes it.
  const matchesInvoice =
    status.invoiceId === monoInvoiceId &&
    monobankStatusMatchesInvoice({ id: invoice.id, amount: Number(invoice.amount), currency: invoice.currency }, status);
  if (!matchesInvoice) {
    await admin.from("payment_invoices")
      .update({ failure_reason: "Invoice details mismatch on confirmation", updated_at: new Date().toISOString() })
      .eq("id", invoice.id);
    return "mismatch";
  }
  const { data: outcome, error: rpcError } = await admin.rpc("server_complete_monobank_invoice", {
    target_invoice: invoice.id,
    target_status: invoiceStatusFor(status.status),
    target_reason: status.failureReason ?? "",
  });
  if (rpcError) throw rpcError;
  const result = String(outcome ?? "ignored") as SettlementResult;
  if (result === "paid") {
    const student = invoice.students as unknown as { full_name?: string } | null;
    await notifyTutorTelegram(
      invoice.workspace_id,
      `Payment received: ${invoice.amount} ${invoice.currency} — ${student?.full_name ?? "student"}, ${invoice.lessons_count} lesson(s).`,
      [[{ text: "Open in English Space", url: `${siteUrl()}/dashboard/finances` }]],
    );
  }
  return result;
}
