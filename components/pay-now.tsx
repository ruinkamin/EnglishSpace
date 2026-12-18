"use client";

import { useState } from "react";
import { createMonobankInvoiceAction } from "@/app/actions/classroom";
import { formatCurrency } from "@/lib/i18n/format";
import { useI18n } from "@/components/locale-provider";

export default function PayNow({
  price, currency, remaining,
}: {
  price: number | null;
  currency: string;
  remaining: number | null;
}) {
  const { locale, t } = useI18n();
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function pay() {
    setBusy(true);
    setError("");
    const form = new FormData();
    form.set("lessons_count", String(count));
    const result = await createMonobankInvoiceAction(form);
    if (result.ok === true && result.message) {
      window.location.href = result.message;
      return;
    }
    setBusy(false);
    setError(result.ok === false ? result.error : "Payment could not be started.");
  }

  if (!price) return <p className="muted">{t("payments.noPrice")}</p>;
  const total = Math.round(price * count * 100) / 100;

  return (
    <div className="pay-now panel">
      <div>
        <strong>Pay online</strong>
        <p className="muted">
          Lesson price: {formatCurrency(locale, price, currency)} · Remaining lessons: {remaining ?? "—"}. Payment is
          confirmed by Monobank and added to your balance automatically.
        </p>
      </div>
      <div className="pay-now-controls">
        <label>
          <span>Lessons</span>
          <input type="number" min={1} max={50} value={count} onChange={(e) => setCount(Math.max(1, Math.min(50, Math.floor(Number(e.target.value) || 1))))} />
        </label>
        <strong>{formatCurrency(locale, total, currency)}</strong>
        <button type="button" className="primary-button compact-button" disabled={busy} onClick={pay}>
          {busy ? "Opening Monobank…" : "Pay now"}
        </button>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
    </div>
  );
}
