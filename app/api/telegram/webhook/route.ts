import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { telegramBotToken, telegramWebhookSecret } from "@/lib/telegram";
import { handleTelegramUpdate, type TelegramUpdate } from "@/lib/telegram-bot";

function secretMatches(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const expected = telegramWebhookSecret();
  if (!telegramBotToken() || !expected) {
    return NextResponse.json({ error: "Telegram is not configured." }, { status: 503 });
  }
  if (!secretMatches(request.headers.get("x-telegram-bot-api-secret-token"), expected)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 });
  }
  if (typeof update.update_id !== "number") {
    return NextResponse.json({ ok: true, ignored: true });
  }
  try {
    await handleTelegramUpdate(update);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Telegram webhook failed", error instanceof Error ? error.message : "unknown error");
    // Acknowledge so Telegram does not retry the same update endlessly; the handler reports its own errors.
    return NextResponse.json({ ok: true });
  }
}
