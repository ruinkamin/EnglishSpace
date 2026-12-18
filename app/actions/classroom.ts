"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/actions/auth";
import { getWorkspaceContext, requireTutor } from "@/lib/workspace";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { normalizeCurrency } from "@/lib/currency";
import { createMonobankInvoice, monobankToken, toKopecks } from "@/lib/monobank";
import { siteUrl } from "@/lib/telegram";

function fail(error: unknown): ActionResult {
  return { ok: false, error: error instanceof Error ? error.message : "The action could not be completed." };
}

/** Saves the lesson whiteboard. Only the lesson's tutor or its own student may write. */
export async function saveWhiteboardAction(lessonId: string, state: unknown): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    if (typeof lessonId !== "string" || !lessonId) throw new Error("Lesson is missing.");
    const serialized = JSON.stringify(state);
    if (!serialized || serialized.length > 600_000) throw new Error("The whiteboard is too large to save.");
    const { data: lesson, error: lessonError } = await current.supabase.from("lessons")
      .select("id, student_id").eq("id", lessonId).eq("workspace_id", current.workspaceId).maybeSingle();
    if (lessonError) throw lessonError;
    if (!lesson) throw new Error("Lesson not found.");
    if (current.role !== "tutor") {
      const { data: student } = await current.supabase.from("students")
        .select("id").eq("workspace_id", current.workspaceId).eq("auth_user_id", current.user.id)
        .eq("id", lesson.student_id).maybeSingle();
      if (!student) throw new Error("You cannot edit this lesson.");
    }
    const { error } = await current.supabase.from("lesson_whiteboards").upsert({
      workspace_id: current.workspaceId,
      student_id: lesson.student_id,
      lesson_id: lesson.id,
      state: JSON.parse(serialized) as unknown,
      updated_by: current.user.id,
      updated_at: new Date().toISOString(),
    }, { onConflict: "lesson_id" });
    if (error) throw error;
    return { ok: true, message: "Whiteboard saved." };
  } catch (error) {
    return fail(error);
  }
}

/** Creates a one-time Telegram link code for the signed-in tutor (valid for 15 minutes). */
export async function createTelegramLinkCodeAction(): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = randomBytes(8);
    let code = "";
    for (const byte of bytes) code += alphabet[byte % alphabet.length];
    const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
    const { error } = await current.supabase.from("telegram_link_codes").insert({
      workspace_id: current.workspaceId,
      user_id: current.user.id,
      code,
      expires_at: expiresAt,
    });
    if (error) throw error;
    revalidatePath("/dashboard/settings");
    return { ok: true, message: code };
  } catch (error) {
    return fail(error);
  }
}

export async function setTelegramNotificationsAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const enabled = data.get("enabled") === "true";
    const { error } = await current.supabase.from("telegram_links")
      .update({ notifications_enabled: enabled, updated_at: new Date().toISOString() })
      .eq("workspace_id", current.workspaceId).eq("user_id", current.user.id);
    if (error) throw error;
    revalidatePath("/dashboard/settings");
    return { ok: true, message: enabled ? "Telegram notifications enabled." : "Telegram notifications muted." };
  } catch (error) {
    return fail(error);
  }
}

export async function disconnectTelegramAction(): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const { error } = await current.supabase.from("telegram_links").delete()
      .eq("workspace_id", current.workspaceId).eq("user_id", current.user.id);
    if (error) throw error;
    revalidatePath("/dashboard/settings");
    return { ok: true, message: "Telegram disconnected." };
  } catch (error) {
    return fail(error);
  }
}

/**
 * Creates a Monobank invoice for the signed-in student. The price comes only from the
 * tutor's settings, never from the browser; the invoice is stored server-side and
 * settled later only after a verified Monobank status check.
 */
export async function createMonobankInvoiceAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    if (current.role !== "student") throw new Error("Only the student can pay for their lessons.");
    const token = monobankToken();
    if (!token) throw new Error("Online payment is not connected yet. Please contact your tutor.");
    const count = Number(data.get("lessons_count"));
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error("Choose between 1 and 50 lessons.");
    const { data: student, error: studentError } = await current.supabase.from("students")
      .select("id, full_name, lesson_price").eq("workspace_id", current.workspaceId)
      .eq("auth_user_id", current.user.id).maybeSingle();
    if (studentError) throw studentError;
    if (!student) throw new Error("Student profile not found.");
    const { data: workspace } = await current.supabase.from("workspaces")
      .select("currency, default_lesson_price, default_price, lesson_price").eq("id", current.workspaceId).maybeSingle();
    const currency = normalizeCurrency(workspace?.currency);
    if (currency !== "UAH") throw new Error("Monobank online payment is available for UAH lesson prices only.");
    const workspacePrice = Number(workspace?.default_lesson_price ?? workspace?.default_price ?? workspace?.lesson_price ?? 0) || 0;
    const unitPrice = typeof student.lesson_price === "number" && student.lesson_price > 0 ? student.lesson_price : workspacePrice;
    if (!(unitPrice > 0)) throw new Error("Your tutor has not set a lesson price yet.");
    const amount = Math.round(unitPrice * count * 100) / 100;
    const admin = createSupabaseAdminClient();
    const { data: invoice, error: insertError } = await admin.from("payment_invoices").insert({
      workspace_id: current.workspaceId,
      student_id: student.id,
      created_by: current.user.id,
      lessons_count: count,
      unit_price: unitPrice,
      amount,
      currency,
    }).select("id").single();
    if (insertError) throw insertError;
    try {
      const created = await createMonobankInvoice({
        token,
        amountKopecks: toKopecks(amount),
        redirectUrl: `${siteUrl()}/api/monobank/return`,
        webHookUrl: `${siteUrl()}/api/monobank/webhook`,
        reference: invoice.id,
        destination: `${student.full_name}: ${count} x English lesson`,
      });
      const { error: updateError } = await admin.from("payment_invoices")
        .update({ mono_invoice_id: created.invoiceId, page_url: created.pageUrl, updated_at: new Date().toISOString() })
        .eq("id", invoice.id);
      if (updateError) throw updateError;
      return { ok: true, message: created.pageUrl };
    } catch (error) {
      await admin.from("payment_invoices").delete().eq("id", invoice.id);
      throw error;
    }
  } catch (error) {
    return fail(error);
  }
}
