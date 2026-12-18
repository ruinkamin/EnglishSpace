"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  createTelegramLinkCodeAction,
  disconnectTelegramAction,
  setTelegramNotificationsAction,
} from "@/app/actions/classroom";

export default function TelegramPanel({
  configured, linked, enabled, pendingCode,
}: {
  configured: boolean;
  linked: boolean;
  enabled: boolean;
  pendingCode: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [code, setCode] = useState(pendingCode);

  async function run(kind: "code" | "toggle" | "disconnect") {
    setBusy(kind);
    setMessage("");
    let result;
    if (kind === "code") {
      result = await createTelegramLinkCodeAction();
      if (result.ok === true) setCode(result.message ?? "");
    } else if (kind === "toggle") {
      const form = new FormData();
      form.set("enabled", String(!enabled));
      result = await setTelegramNotificationsAction(form);
    } else {
      if (!window.confirm("Disconnect Telegram from this account?")) { setBusy(""); return; }
      result = await disconnectTelegramAction();
      if (result.ok === true) setCode("");
    }
    setBusy("");
    setMessage(result.ok === true ? (kind === "code" ? "" : result.message ?? "Saved.") : result.error);
    if (result.ok === true) router.refresh();
  }

  return (
    <section className="panel stack">
      <h2>Telegram bot</h2>
      <p className="muted">
        Get lesson requests, cancellations, payments, homework and messages in Telegram. Confirm or reject booking
        requests straight from the chat. The link is bound to this tutor account only.
      </p>
      {!configured ? (
        <p className="badge status-pending">Telegram bot is not connected on the server yet (TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET are required).</p>
      ) : null}
      {linked ? (
        <p><strong>Connected.</strong> Notifications: {enabled ? "on" : "muted"}.</p>
      ) : (
        <p className="muted">Not connected.</p>
      )}
      {code ? (
        <div className="telegram-code">
          <p>Send this one-time command to the bot within 15 minutes:</p>
          <code>/start {code}</code>
          <button type="button" className="whiteboard-tool" onClick={() => { void navigator.clipboard?.writeText(`/start ${code}`); }}>Copy</button>
        </div>
      ) : null}
      <div className="classroom-actions">
        <button type="button" className="primary-button compact-button" disabled={busy !== "" || !configured} onClick={() => void run("code")}>
          {busy === "code" ? "Creating code…" : linked ? "Re-link Telegram" : "Connect Telegram"}
        </button>
        {linked ? (
          <>
            <button type="button" className="whiteboard-tool" disabled={busy !== ""} onClick={() => void run("toggle")}>
              {enabled ? "Mute notifications" : "Enable notifications"}
            </button>
            <button type="button" className="whiteboard-tool" disabled={busy !== ""} onClick={() => void run("disconnect")}>Disconnect</button>
          </>
        ) : null}
      </div>
      {message ? <p className="muted">{message}</p> : null}
    </section>
  );
}
