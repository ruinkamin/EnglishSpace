"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  disconnectGoogleCalendarAction,
  linkExistingGoogleEventsAction,
  selectGoogleCalendarAction,
  syncChangesFromGoogleAction,
  syncGoogleCalendarAction,
} from "@/app/actions/google-calendar";
import { useI18n } from "@/components/locale-provider";
import { translateActionText } from "@/lib/i18n/action-text";
import { formatDate } from "@/lib/i18n/format";
import type { GoogleCalendarConnection } from "@/lib/google-calendar";
import type { ActionResult } from "@/app/actions/auth";

const notices = new Set([
  "connected",
  "oauth_denied",
  "state_error",
  "setup_required",
  "oauth_error",
  "account_in_use",
  "disconnected",
  "calendar_selected",
  "sync_complete",
  "link_complete",
  "changes_complete",
]);

export function GoogleCalendarSettings({
  connection,
  initialNotice,
}: {
  connection: GoogleCalendarConnection | null;
  initialNotice?: string;
}) {
  const router = useRouter();
  const { locale, t } = useI18n();
  const [calendarId, setCalendarId] = useState(connection?.selected_calendar_id ?? "");
  const [notice, setNotice] = useState<ActionResult | null>(
    initialNotice && notices.has(initialNotice)
      ? { ok: true, data: { status: initialNotice } }
      : null,
  );
  const [pending, setPending] = useState(false);

  function noticeText() {
    if (!notice?.ok) {
      return "";
    }
    const status = notice.data?.status;
    if (status === "sync_complete") {
      return t("settings.google.notice.sync_complete", {
        count: Number(notice.data?.count ?? 0),
      });
    }
    if (status === "sync_conflicts") {
      return t("settings.google.notice.sync_conflicts", {
        conflicts: Number(notice.data?.conflicts ?? 0),
      });
    }
    if (status === "link_complete") {
      return t("settings.google.notice.link_complete", {
        count: Number(notice.data?.count ?? 0),
      });
    }
    if (status === "changes_complete") {
      return t("settings.google.notice.changes_complete", {
        count: Number(notice.data?.count ?? 0),
        cancelled: Number(notice.data?.cancelled ?? 0),
      });
    }
    return status ? t(`settings.google.notice.${status}`) : "";
  }

  async function runAction(action: () => Promise<ActionResult>) {
    setPending(true);
    setNotice(null);
    const result = await action();
    setNotice(result);
    setPending(false);
    if (result.ok) {
      router.refresh();
    }
  }

  async function saveCalendar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runAction(() => selectGoogleCalendarAction(calendarId));
  }

  return (
    <section className="panel google-calendar-settings">
      <div className="panel-heading">
        <div>
          <h2>{t("settings.google.title")}</h2>
          <p>{t("settings.google.description")}</p>
        </div>
        <span className={`connection-status ${connection ? connection.connection_status : "disconnected"}`}>
          {connection
            ? connection.connection_status === "connected"
              ? t("settings.google.connected")
              : t(`settings.google.status.${connection.connection_status}`)
            : t("settings.google.notConnected")}
        </span>
      </div>

      {notice?.ok && noticeText() && (
        <p className="form-feedback success" role="status">{noticeText()}</p>
      )}
      {notice && !notice.ok && (
        <p className="form-feedback error" role="alert">
          {translateActionText(locale, notice.error)}
        </p>
      )}

      {connection ? (
        <>
          <div className="google-account-details">
            <span className="google-account-label">{t("settings.google.account")}</span>
            <strong>{connection.account_email}</strong>
          </div>
          <p className="module-help google-auto-sync">{t("settings.google.autoSync")}</p>
          <form className="module-form google-calendar-form" onSubmit={saveCalendar}>
            <label className="module-field">
              {t("settings.google.calendar")}
              <select
                value={calendarId}
                onChange={(event) => setCalendarId(event.currentTarget.value)}
                aria-label={t("settings.google.calendar")}
              >
                {connection.calendars.map((calendar) => (
                  <option value={calendar.id} key={calendar.id}>
                    {calendar.summary}{calendar.primary ? ` · ${t("settings.google.primary")}` : ""}{calendar.canWrite ? "" : ` · ${t("settings.google.readOnlyTag")}`}
                  </option>
                ))}
              </select>
            </label>
            <div className="google-calendar-actions">
              <button className="primary-button compact-button" disabled={pending || !calendarId}>
                {t("settings.google.saveCalendar")}
              </button>
              <button
                type="button"
                className="secondary-button compact-button"
                disabled={pending}
                onClick={() => void runAction(syncGoogleCalendarAction)}
              >
                {pending ? t("settings.google.syncing") : t("settings.google.sync")}
              </button>
              <button
                type="button"
                className="secondary-button compact-button"
                disabled={pending}
                onClick={() => void runAction(linkExistingGoogleEventsAction)}
              >
                {t("settings.google.linkExisting")}
              </button>
              <button
                type="button"
                className="secondary-button compact-button"
                disabled={pending}
                onClick={() => void runAction(syncChangesFromGoogleAction)}
              >
                {t("settings.google.syncChanges")}
              </button>
            </div>
          </form>
          {!connection.selected_calendar_can_write && (
            <p className="module-help google-readonly-notice">{t("settings.google.readOnly")}</p>
          )}
          {connection.last_synced_at && (
            <p className="google-last-sync">
              {t("settings.google.lastSync", { date: formatDate(locale, connection.last_synced_at) })}
            </p>
          )}
          {connection.last_error && (
            <p className="form-feedback error" role="status">
              {translateActionText(locale, connection.last_error)}
            </p>
          )}
          <div className="google-account-actions">
            <a className="secondary-button compact-button" href="/api/integrations/google/connect">
              {t("settings.google.reconnect")}
            </a>
            <button
              type="button"
              className="text-button google-disconnect"
              disabled={pending}
              onClick={() => {
                if (window.confirm(t("settings.google.confirmDisconnect"))) {
                  void runAction(disconnectGoogleCalendarAction);
                }
              }}
            >
              {t("settings.google.disconnect")}
            </button>
          </div>
        </>
      ) : (
        <div className="google-connect-empty">
          <p>{t("settings.calendarNote")}</p>
          <a className="primary-button compact-button" href="/api/integrations/google/connect">
            {t("settings.google.connect")}
          </a>
        </div>
      )}
    </section>
  );
}
