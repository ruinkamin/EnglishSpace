import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export type TelegramKeyboard = { text: string; url?: string; callback_data?: string }[][];

export function telegramBotToken(): string | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  return token ? token : null;
}

export function telegramWebhookSecret(): string | null {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  return secret ? secret : null;
}

export async function telegramApi<T = unknown>(
  method: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; result?: T; description?: string }> {
  const token = telegramBotToken();
  if (!token) return { ok: false, description: "Telegram bot is not configured." };
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
    });
    const parsed = (await response.json()) as { ok?: boolean; result?: T; description?: string };
    return { ok: parsed.ok === true, result: parsed.result, description: parsed.description };
  } catch (error) {
    return { ok: false, description: error instanceof Error ? error.message : "Telegram request failed." };
  }
}

export async function sendTelegramMessage(
  chatId: number | string,
  text: string,
  keyboard?: TelegramKeyboard,
): Promise<boolean> {
  const result = await telegramApi("sendMessage", {
    chat_id: chatId,
    text: text.slice(0, 4000),
    disable_web_page_preview: true,
    ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  });
  return result.ok;
}

/**
 * Sends a message to every Telegram-linked tutor of a workspace that has notifications enabled.
 * Best effort: never throws, so core actions keep working when Telegram is not configured.
 */
export async function notifyTutorTelegram(
  workspaceId: string,
  text: string,
  keyboard?: TelegramKeyboard,
): Promise<void> {
  if (!telegramBotToken()) return;
  try {
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.from("telegram_links")
      .select("telegram_chat_id").eq("workspace_id", workspaceId).eq("notifications_enabled", true);
    if (error || !data?.length) return;
    await Promise.all(data.map((row) => sendTelegramMessage(row.telegram_chat_id, text, keyboard)));
  } catch {
    // Telegram is an optional channel; ignore delivery errors.
  }
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/$/, "");
}
