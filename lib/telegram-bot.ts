import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { telegramApi, sendTelegramMessage } from "@/lib/telegram";

type TelegramUser = { id: number; username?: string };
export type TelegramUpdate = {
  update_id?: number;
  message?: { chat?: { id?: number }; from?: TelegramUser; text?: string };
  callback_query?: { id: string; from?: TelegramUser; data?: string; message?: { chat?: { id?: number }; message_id?: number } };
};

type AdminClient = ReturnType<typeof createSupabaseAdminClient>;

async function findLinkByChat(admin: AdminClient, chatId: number) {
  const { data } = await admin.from("telegram_links")
    .select("id, workspace_id, user_id, notifications_enabled").eq("telegram_chat_id", chatId).maybeSingle();
  return data ?? null;
}

async function handleStart(admin: AdminClient, chatId: number, from: TelegramUser | undefined, text: string) {
  const code = text.replace(/^\/start(?:@\S+)?\s*/i, "").trim().toUpperCase();
  if (!code) {
    const link = await findLinkByChat(admin, chatId);
    await sendTelegramMessage(chatId, link
      ? "This chat is linked to English Space. Use /stop to mute notifications or /unlink to disconnect."
      : "Open English Space → Settings → Integrations → Telegram to get a one-time code, then send /start CODE here.");
    return;
  }
  const { data: linkCode } = await admin.from("telegram_link_codes")
    .select("id, workspace_id, user_id").eq("code", code).is("used_at", null)
    .gt("expires_at", new Date().toISOString()).maybeSingle();
  if (!linkCode) {
    await sendTelegramMessage(chatId, "This code is invalid or expired. Generate a new code in English Space settings.");
    return;
  }
  const { data: member } = await admin.from("workspace_members")
    .select("role").eq("workspace_id", linkCode.workspace_id).eq("user_id", linkCode.user_id).maybeSingle();
  if (!member || member.role !== "tutor") {
    await sendTelegramMessage(chatId, "Only tutor accounts can connect Telegram.");
    return;
  }
  await admin.from("telegram_link_codes").update({ used_at: new Date().toISOString() }).eq("id", linkCode.id);
  // Re-linking a chat always replaces the previous owner of that chat.
  await admin.from("telegram_links").delete().eq("telegram_chat_id", chatId);
  await admin.from("telegram_links").delete()
    .eq("workspace_id", linkCode.workspace_id).eq("user_id", linkCode.user_id);
  const { error } = await admin.from("telegram_links").insert({
    workspace_id: linkCode.workspace_id,
    user_id: linkCode.user_id,
    telegram_chat_id: chatId,
    telegram_username: from?.username ?? "",
  });
  if (error) {
    await sendTelegramMessage(chatId, "Could not link this chat. Please generate a new code and try again.");
    return;
  }
  await sendTelegramMessage(chatId,
    "Connected to English Space. You will receive notifications about new bookings, payments, homework and messages here.\n/stop — mute, /notify — unmute, /unlink — disconnect.");
}

async function handleCallback(admin: AdminClient, update: TelegramUpdate) {
  const query = update.callback_query!;
  const chatId = query.message?.chat?.id;
  const messageId = query.message?.message_id;
  const answer = (text: string) => telegramApi("answerCallbackQuery", { callback_query_id: query.id, text });
  if (!chatId || !query.from || !query.data) {
    await answer("Unsupported request.");
    return;
  }
  if (query.data.startsWith("pay:")) {
    const parts = query.data.split(":");
    const decision = parts[1] === "confirm" ? "confirmed" : parts[1] === "reject" ? "rejected" : "";
    const confirmationId = parts[2] ?? "";
    if (!decision || !confirmationId) {
      await answer("Unsupported action.");
      return;
    }
    const payLink = await findLinkByChat(admin, chatId);
    if (!payLink) {
      await answer("This chat is not linked to an English Space account.");
      return;
    }
    const { data: confirmation } = await admin.from("payment_confirmations")
      .select("id, workspace_id, status, amount, details, students(full_name)")
      .eq("id", confirmationId).eq("workspace_id", payLink.workspace_id).maybeSingle();
    if (!confirmation) {
      await answer("Payment confirmation not found.");
      return;
    }
    if (confirmation.status !== "pending") {
      await answer("This payment has already been processed.");
      if (messageId) await telegramApi("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
      return;
    }
    const { error: payError } = await admin.rpc("server_review_payment_confirmation", {
      target_confirmation: confirmationId,
      decision,
      actor: payLink.user_id,
    });
    if (payError) {
      await answer(`Could not process: ${payError.message.slice(0, 120)}`);
      return;
    }
    const payStudent = confirmation.students as unknown as { full_name?: string } | null;
    await answer(decision === "confirmed" ? "Confirmed" : "Rejected");
    await sendTelegramMessage(
      chatId,
      decision === "confirmed"
        ? `Payment confirmed: ${payStudent?.full_name ?? "student"}, ${Number(confirmation.amount).toFixed(2)}. The student's balance has been updated.`
        : `Payment rejected: ${payStudent?.full_name ?? "student"}, ${Number(confirmation.amount).toFixed(2)}.`,
    );
    if (messageId) await telegramApi("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
    return;
  }
  if (!query.data.startsWith("bk:")) {
    await answer("Unsupported action.");
    return;
  }
  const [, decision, bookingId] = query.data.split(":");
  if ((decision !== "approve" && decision !== "reject") || !bookingId) {
    await answer("Unsupported action.");
    return;
  }
  const link = await findLinkByChat(admin, chatId);
  if (!link) {
    await answer("This chat is not linked to an English Space account.");
    return;
  }
  const { data: booking } = await admin.from("bookings")
    .select("id, workspace_id, status, starts_at, student_id, students(full_name)")
    .eq("id", bookingId).eq("workspace_id", link.workspace_id).maybeSingle();
  if (!booking) {
    await answer("Booking not found.");
    return;
  }
  if (booking.status !== "pending") {
    await answer("This request has already been processed.");
    if (messageId) await telegramApi("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
    return;
  }
  const { data: connection } = await admin.from("google_calendar_connections")
    .select("tutor_user_id, updated_at, connection_status").eq("workspace_id", link.workspace_id).maybeSingle();
  if (connection && connection.connection_status !== "connected") {
    await answer("Google Calendar is unavailable. Open English Space to reconnect.");
    return;
  }
  const { error } = await admin.rpc("server_review_booking", {
    target_workspace: link.workspace_id,
    actor: link.user_id,
    target_booking: bookingId,
    decision,
    target_message: "",
    expected_tutor: connection ? connection.tutor_user_id : null,
    expected_updated_at: connection ? connection.updated_at : null,
  });
  if (error) {
    await answer(`Could not process: ${error.message.slice(0, 120)}`);
    return;
  }
  const student = booking.students as unknown as { full_name?: string } | null;
  const label = decision === "approve" ? "Approved" : "Rejected";
  await answer(label);
  const when = new Date(booking.starts_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  await sendTelegramMessage(chatId, `${label}: lesson request — ${student?.full_name ?? "student"}, ${when} UTC. The student has been notified.`);
  if (messageId) {
    await telegramApi("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
  }
}

export async function handleTelegramUpdate(update: TelegramUpdate): Promise<void> {
  const admin = createSupabaseAdminClient();
  if (update.callback_query) {
    await handleCallback(admin, update);
    return;
  }
  const message = update.message;
  const chatId = message?.chat?.id;
  const text = (message?.text ?? "").trim();
  if (!chatId || !text.startsWith("/")) return;
  const command = text.split(/\s+/)[0].toLowerCase().replace(/@.*$/, "");
  if (command === "/start") {
    await handleStart(admin, chatId, message?.from, text);
    return;
  }
  const link = await findLinkByChat(admin, chatId);
  if (!link) {
    await sendTelegramMessage(chatId, "This chat is not linked. Send /start CODE with a code from English Space settings.");
    return;
  }
  if (command === "/stop") {
    await admin.from("telegram_links").update({ notifications_enabled: false, updated_at: new Date().toISOString() }).eq("id", link.id);
    await sendTelegramMessage(chatId, "Notifications muted. Send /notify to turn them on again.");
  } else if (command === "/notify") {
    await admin.from("telegram_links").update({ notifications_enabled: true, updated_at: new Date().toISOString() }).eq("id", link.id);
    await sendTelegramMessage(chatId, "Notifications enabled.");
  } else if (command === "/unlink") {
    await admin.from("telegram_links").delete().eq("id", link.id);
    await sendTelegramMessage(chatId, "Disconnected from English Space.");
  } else if (command === "/status") {
    await sendTelegramMessage(chatId, `Linked to English Space. Notifications are ${link.notifications_enabled ? "on" : "off"}.`);
  }
}
