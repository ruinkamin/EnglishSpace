"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { ActionResult } from "@/app/actions/auth";
import { addLedgerAdjustmentAction, refundPaymentAction } from "@/app/actions/data";
import { useI18n } from "@/components/locale-provider";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";
import { formatCurrency, formatDate } from "@/lib/i18n/format";
import { translateStaticText } from "@/lib/i18n/static-text";

export type LedgerEntry = {
  id: string;
  student_id: string;
  student_name?: string;
  kind: string;
  amount: number;
  currency: string;
  description?: string;
  created_at: string;
};

type LedgerStudent = { id: string; full_name: string; status?: string; lesson_price?: number | null };
type PaymentBalance = { student_id: string; full_name: string; lesson_price?: number | null; currency?: string };

function kindLabel(kind: string, t: (key: string) => string) {
  return t(`ledger.kind.${kind}`);
}

export function LedgerPanel({
  role,
  entries,
  students,
  balances = [],
  currency,
}: {
  role: string;
  entries: LedgerEntry[];
  students: LedgerStudent[];
  balances?: PaymentBalance[];
  currency: string;
}) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<ActionResult | null>(null);

  const totals = new Map<string, { received: number; charged: number; refunds: number; adjustments: number; net: number }>();
  const balanceByStudent = new Map<string, Map<string, number>>();
  for (const entry of entries) {
    const amount = Number(entry.amount ?? 0);
    const cur = String(entry.currency || currency);
    const row = totals.get(cur) ?? { received: 0, charged: 0, refunds: 0, adjustments: 0, net: 0 };
    row.net += amount;
    if (entry.kind === "topup") row.received += amount;
    else if (entry.kind === "lesson_charge" || entry.kind === "lesson_reversal") row.charged -= amount;
    else if (entry.kind === "refund") row.refunds -= amount;
    else row.adjustments += amount;
    totals.set(cur, row);

    const studentMap = balanceByStudent.get(entry.student_id) ?? new Map<string, number>();
    studentMap.set(cur, (studentMap.get(cur) ?? 0) + amount);
    balanceByStudent.set(entry.student_id, studentMap);
  }

  const studentRows = (role === "tutor" ? students : students.slice(0, 1)).map((student) => {
    const perCurrency = balanceByStudent.get(student.id) ?? new Map<string, number>();
    const primary = perCurrency.get(currency) ?? 0;
    const price = Number(student.lesson_price ?? balances.find((b) => b.student_id === student.id)?.lesson_price ?? 0);
    const remaining = price > 0 ? Math.floor(primary / price) : null;
    return { student, perCurrency, primary, price, remaining };
  });

  async function submitAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setPending(true);
    setFeedback(null);
    const result = await addLedgerAdjustmentAction(new FormData(form));
    setFeedback(result);
    setPending(false);
    if (result.ok) {
      form.reset();
      router.refresh();
    }
  }

  return (
    <div className="ledger-stack">
      {role === "tutor" && totals.size > 0 && (
        <div className="ledger-stats">
          {[...totals.entries()].map(([cur, row]) => (
            <div className="ledger-stat-card" key={cur}>
              <small>{t("ledger.totalReceived")}</small>
              <strong>{formatCurrency(locale, row.received, cur)}</strong>
              <span>{t("ledger.lessonCharges")}: {formatCurrency(locale, row.charged, cur)}</span>
              <span>{t("ledger.refunds")}: {formatCurrency(locale, row.refunds, cur)}</span>
              <span>{t("ledger.adjustments")}: {formatCurrency(locale, row.adjustments, cur)}</span>
            </div>
          ))}
        </div>
      )}

      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>{t("ledger.outstanding")}</h2>
            <p>{t("payments.balanceTitle")}</p>
          </div>
        </div>
        {studentRows.length > 0 ? (
          <div className="record-list">
            {studentRows.map(({ student, perCurrency, price, remaining }) => (
              <article className="rich-card ledger-row" key={student.id}>
                <div className="rich-card-main">
                  <strong>
                    {role === "tutor" && student.id
                      ? <Link href={`/dashboard/students/${student.id}`}>{student.full_name}</Link>
                      : student.full_name}
                  </strong>
                  <small>
                    {price > 0 && <>{t("payments.pricePerLesson")}: {formatCurrency(locale, price, currency)} · </>}
                    {remaining !== null && <>{t("ledger.remaining")}: <b>{remaining}</b></>}
                  </small>
                </div>
                <div className="ledger-balance-pills">
                  {[...perCurrency.entries()].map(([cur, amount]) => (
                    <span className={`pill ${amount < 0 ? "pill-warning" : ""}`} key={cur}>
                      {formatCurrency(locale, amount, cur)}
                      {amount < 0 ? ` · ${t("ledger.owed")}` : ""}
                    </span>
                  ))}
                  {perCurrency.size === 0 && <span className="pill">{formatCurrency(locale, 0, currency)}</span>}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state"><strong>{t("ledger.empty")}</strong></div>
        )}
      </section>

      {role === "tutor" && (
        <section className="panel">
          <div className="panel-heading"><div><h2>{t("ledger.addAdjustment")}</h2></div></div>
          <form className="module-form ledger-form" onSubmit={submitAdjustment}>
            <label>
              <span>{t("field.student")}</span>
              <select name="student_id" required defaultValue="">
                <option value="" disabled>—</option>
                {students.filter((s) => s.status !== "archived").map((s) => (
                  <option key={s.id} value={s.id}>{s.full_name}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{t("ledger.amountSigned")}</span>
              <input name="amount" type="number" step="0.01" min={-1000000} max={1000000} required />
            </label>
            <label>
              <span>{t("field.currency")}</span>
              <select name="currency" defaultValue={currency}>
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>{c.code} {c.symbol}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{t("ledger.note")}</span>
              <input name="reason" maxLength={500} required />
            </label>
            <button className="primary-button" type="submit" disabled={pending}>
              {t("ledger.save")}
            </button>
            {feedback && (
              <p className={feedback.ok ? "form-success" : "form-error"}>
                {translateStaticText(locale, feedback.ok ? feedback.message ?? "" : feedback.error)}
              </p>
            )}
          </form>
        </section>
      )}

      <section className="panel">
        <div className="panel-heading"><div><h2>{t("ledger.history")}</h2></div></div>
        {entries.length > 0 ? (
          <div className="record-list">
            {entries.slice(0, 100).map((entry) => (
              <article className="rich-card ledger-row" key={entry.id}>
                <div className="rich-card-main">
                  <strong>{kindLabel(entry.kind, t)} · {role === "tutor" ? entry.student_name : ""}</strong>
                  <small>
                    {formatDate(locale, entry.created_at, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                    {entry.description ? ` · ${entry.description}` : ""}
                  </small>
                </div>
                <span className={`pill ${Number(entry.amount) < 0 ? "pill-warning" : "positive"}`}>
                  {Number(entry.amount) > 0 ? "+" : ""}{formatCurrency(locale, Number(entry.amount), entry.currency)}
                </span>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state"><strong>{t("ledger.empty")}</strong></div>
        )}
      </section>
    </div>
  );
}

export function RefundButton({ paymentId }: { paymentId: string }) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<ActionResult | null>(null);

  async function submit() {
    setPending(true);
    setFeedback(null);
    const data = new FormData();
    data.set("payment_id", paymentId);
    data.set("reason", reason);
    const result = await refundPaymentAction(data);
    setFeedback(result);
    setPending(false);
    if (result.ok) {
      setOpen(false);
      setReason("");
      router.refresh();
    }
  }

  if (!open) {
    return (
      <button className="secondary-button compact-button" type="button" onClick={() => setOpen(true)}>
        {t("ledger.refund")}
      </button>
    );
  }
  return (
    <div className="refund-inline">
      <input
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder={t("ledger.refundReason")}
        maxLength={500}
        aria-label={t("ledger.refundReason")}
      />
      <button className="primary-button compact-button" type="button" disabled={pending || !reason.trim()} onClick={submit}>
        {pending ? "…" : t("ledger.confirmRefund")}
      </button>
      <button className="secondary-button compact-button" type="button" onClick={() => setOpen(false)}>
        {t("ledger.cancel")}
      </button>
      {feedback && (
        <small className={feedback.ok ? "form-success" : "form-error"}>
          {translateStaticText(locale, feedback.ok ? feedback.message ?? "" : feedback.error)}
        </small>
      )}
    </div>
  );
}
