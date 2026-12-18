"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, useRef} from "react";
import type { ActionResult } from "@/app/actions/auth";
import { useI18n } from "@/components/locale-provider";
import { translateActionText } from "@/lib/i18n/action-text";
import { formatCurrency, formatDate as formatLocaleDate, formatNumber } from "@/lib/i18n/format";
import { SUPPORTED_CURRENCIES, normalizeCurrency } from "@/lib/currency";
import { translate } from "@/lib/i18n/messages";
import { translateStaticText, translateStatus } from "@/lib/i18n/static-text";
import { analyzeLessonTranscriptAction, checkHomeworkWithAIAction } from "@/app/actions/ai";
import { GoogleCalendarSettings } from "@/components/google-calendar-settings";
import PayNow from "@/components/pay-now";
import TelegramPanel from "@/components/telegram-panel";
import { LedgerPanel, RefundButton, type LedgerEntry } from "@/components/ledger-panel";
import type { GoogleCalendarConnection } from "@/lib/google-calendar";
import {
  addVocabularyAction,
  assignLibraryItemAction,
  createBlockedPeriodAction,
  createBookingAction,
  deleteStudentAction,
  createHomeworkAction,
  createLessonAction,
  createAnnouncementAction,
  deleteAnnouncementAction,
  createMonthlyReportAction,
  createPaymentAction,
  createPrivateNoteAction,
  createStudentAction,
  issueStudentInviteAction,
  markAttendanceAction,
  markNotificationReadAction,
  publishMonthlyReportAction,
  requestLessonCancellationAction,
  rescheduleLessonAction,
  reviewCancellationRequestAction,
  reviewBookingAction,
  reviewHomeworkSubmissionAction,
  reviewPaymentConfirmationAction,
  saveAvailabilityAction,
  saveWorkspaceSettingsAction,
  saveTeacherProfileAction,
  uploadTeacherPhotoAction,
  generateTeacherInviteCodeAction,
  connectIcalAction,
  disconnectIcalAction,
  refreshIcalAction,
  savePublicCalendarAction,
  disconnectPublicCalendarAction,
  setStudentAiEnabledAction,
  sendMessageAction,
  submitHomeworkAction,
  submitPaymentConfirmationAction,
  createLibraryFolderAction,
  deleteLibraryItemAction,
  deleteVocabularyAction,
  savePaymentReminderTemplateAction,
  sendPaymentReminderAction,
  toggleVocabularyAction,
  deletePaymentAction,
  deletePaymentDetailAction,
  savePaymentDetailsAction,
  returnHomeworkSubmissionAction,
  markConversationReadAction,
  connectPreplyAction,
  disconnectPreplyAction,
  addSuggestedVocabularyAction,
  updateStudentAction,
  updateVocabularyAction,
  updateStudentStatusAction,
  uploadLibraryFileAction,
} from "@/app/actions/data";
import type { WorkspaceRole } from "@/lib/workspace";

export type ModuleKey =
  | "students"
  | "calendar"
  | "lessons"
  | "bookings"
  | "homework"
  | "vocabulary"
  | "payments"
  | "library"
  | "reports"
  | "messages"
  | "notifications"
  | "announcements"
  | "settings"
  | "profile";

export type Row = Record<string, unknown>;
type StudentOption = { id: string; full_name: string; status?: string; lesson_price?: number | null };
type FieldOption = { value: string; label: string };
type Field = {
  name: string;
  label: string;
  type?: "text" | "email" | "number" | "datetime-local" | "month" | "select" | "textarea" | "file" | "checkbox";
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: FieldOption[];
  accept?: string;
  placeholder?: string;
  defaultValue?: string;
};
type FormAction = (data: FormData) => Promise<ActionResult>;

const headings: Record<string, { title: string; eyebrow: string; description: string }> = {
  students: { title: "module.students.title", eyebrow: "module.students.eyebrow", description: "module.students.description" },
  calendar: { title: "module.calendar.title", eyebrow: "module.calendar.eyebrow", description: "module.calendar.description" },
  lessons: { title: "module.lessons.title", eyebrow: "module.lessons.eyebrow", description: "module.lessons.description" },
  bookings: { title: "module.bookings.title", eyebrow: "module.bookings.eyebrow", description: "module.bookings.description" },
  homework: { title: "module.homework.title", eyebrow: "module.homework.eyebrow", description: "module.homework.description" },
  vocabulary: { title: "module.vocabulary.title", eyebrow: "module.vocabulary.eyebrow", description: "module.vocabulary.description" },
  payments: { title: "module.payments.title", eyebrow: "module.payments.eyebrow", description: "module.payments.description" },
  library: { title: "module.library.title", eyebrow: "module.library.eyebrow", description: "module.library.description" },
  reports: { title: "module.reports.title", eyebrow: "module.reports.eyebrow", description: "module.reports.description" },
  messages: { title: "module.messages.title", eyebrow: "module.messages.eyebrow", description: "module.messages.description" },
  notifications: { title: "module.notifications.title", eyebrow: "module.notifications.eyebrow", description: "module.notifications.description" },
  announcements: { title: "module.announcements.title", eyebrow: "module.announcements.eyebrow", description: "module.announcements.description" },
  settings: { title: "module.settings.title", eyebrow: "module.settings.eyebrow", description: "module.settings.description" },
  profile: { title: "module.profile.title", eyebrow: "module.profile.eyebrow", description: "module.profile.description" },
  finances: { title: "finances.title", eyebrow: "finances.eyebrow", description: "finances.description" },
};

export const levelOptions: FieldOption[] = [
  { value: "Pre-A1", label: "Pre-A1" },
  { value: "A1", label: "A1" },
  { value: "A2", label: "A2" },
  { value: "B1", label: "B1" },
  { value: "B2", label: "B2" },
  { value: "C1", label: "C1" },
  { value: "C2", label: "C2" },
];
export const perWeekOptions: FieldOption[] = [
  { value: "", label: "student.perWeekCustom" },
  { value: "1", label: "student.perWeek1" },
  { value: "2", label: "student.perWeek2" },
  { value: "3", label: "student.perWeek3" },
  { value: "4", label: "student.perWeek4" },
];

const weekdayOptions: FieldOption[] = [
  { value: "1", label: "weekday.monday" },
  { value: "2", label: "weekday.tuesday" },
  { value: "3", label: "weekday.wednesday" },
  { value: "4", label: "weekday.thursday" },
  { value: "5", label: "weekday.friday" },
  { value: "6", label: "weekday.saturday" },
  { value: "0", label: "weekday.sunday" },
];

const attendanceOptions: FieldOption[] = [
  { value: "attended", label: "status.attended" },
  { value: "missed", label: "status.missed" },
  { value: "absent", label: "status.absent" },
  { value: "cancelled_in_advance", label: "status.cancelled_in_advance" },
  { value: "rescheduled", label: "status.rescheduled" },
];

function value(row: Row, key: string): string {
  const found = row[key];
  if (typeof found === "string" || typeof found === "number") {
    return String(found);
  }
  if (typeof found === "boolean") {
    return found ? "Да" : "Нет";
  }
  return "";
}

function dateTimeInputValue(raw: string) {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function formatDateForLocale(raw: string, locale: ReturnType<typeof useI18n>["locale"], withTime = true) {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return raw || "—";
  }
  return formatLocaleDate(locale, date, withTime
    ? { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }
    : { day: "numeric", month: "long", year: "numeric" });
}

function useLocalizedText() {
  const { locale, t } = useI18n();
  return {
    locale,
    t,
    tx: (text: string) => translateStaticText(locale, text),
    date: (raw: string, withTime = true) => formatDateForLocale(raw, locale, withTime),
  };
}

function studentOptions(students: StudentOption[]): FieldOption[] {
  return students.filter((student) => student.status !== "archived")
    .map((student) => ({ value: student.id, label: student.full_name }));
}

function FormFields({
  fields,
  students,
}: {
  fields: Field[];
  students: StudentOption[];
}) {
  const { t, tx } = useLocalizedText();
  return (
    <>
      {fields.map((field) => {
        const options = field.name === "student_id" ? studentOptions(students) : field.options ?? [];
        return (
          <label className="module-field" key={field.name}>
            {t(field.label) === field.label ? tx(field.label) : t(field.label)}
            {field.type === "textarea" ? (
              <textarea name={field.name} required={field.required} maxLength={10000} placeholder={field.placeholder} />
            ) : field.type === "checkbox" ? (
              <input
                name={field.name}
                type="checkbox"
                value="true"
                defaultChecked={field.defaultValue === "true"}
              />
            ) : field.type === "select" || field.name === "student_id" ? (
              <select name={field.name} required={field.required} defaultValue={field.defaultValue}>
                <option value="">{t("form.selectPlaceholder")}</option>
                {options.map((option) => <option value={option.value} key={option.value}>{t(option.label) === option.label ? tx(option.label) : t(option.label)}</option>)}
              </select>
            ) : (
              <input
                name={field.name}
                type={field.type ?? "text"}
                required={field.required}
                min={field.min}
                max={field.max}
                step={field.step}
                accept={field.accept}
                placeholder={field.placeholder}
                defaultValue={field.defaultValue}
              />
            )}
          </label>
        );
      })}
    </>
  );
}

function Feedback({ result }: { result: ActionResult | null }) {
  const [copied, setCopied] = useState(false);
  const { locale, t, tx } = useLocalizedText();
  if (!result) {
    return null;
  }

  if (!result.ok) {
    return <p className="form-feedback error" role="status">{translateActionText(locale, result.error)}</p>;
  }

  const inviteUrl = result.data?.inviteUrl;
  return (
    <div className="form-feedback success" role="status">
      {result.message && translateActionText(locale, result.message)}
      {result.warning && (
        <p className="form-feedback warning" role="status">
          {t(result.warning) === result.warning
            ? translateActionText(locale, result.warning)
            : t(result.warning)}
        </p>
      )}
      {inviteUrl && (
        <div className="invite-link">
          <a href={inviteUrl} target="_blank" rel="noreferrer">{inviteUrl}</a>
          <button type="button" className="text-button" onClick={async () => {
            await navigator.clipboard.writeText(`${window.location.origin}${inviteUrl}`);
            setCopied(true);
          }}>{copied ? tx("Скопировано") : tx("Скопировать ссылку")}</button>
        </div>
      )}
      {result.data?.review && <pre className="ai-review-result">{result.data.review}</pre>}
    </div>
  );
}

export function DataForm({
  fields,
  students,
  action,
  buttonLabel,
  className = "",
  hiddenFields = {},
  initialValues = {},
  enterToSubmit = false,
}: {
  fields: Field[];
  students: StudentOption[];
  action: FormAction;
  buttonLabel: string;
  className?: string;
  hiddenFields?: Record<string, string>;
  initialValues?: Record<string, string>;
  enterToSubmit?: boolean;
}) {
  const router = useRouter();
  const { t, tx } = useLocalizedText();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setResult(null);
    const form = event.currentTarget;
    const data = new FormData(form);
    for (const key of ["starts_at", "ends_at", "due_at"]) {
      const current = data.get(key);
      if (typeof current === "string" && current) {
        const date = new Date(current);
        if (!Number.isNaN(date.getTime())) {
          data.set(key, date.toISOString());
        }
      }
    }
    const actionResult = await action(data);
    setResult(actionResult);
    setPending(false);
    if (actionResult.ok) {
      form.reset();
      router.refresh();
    }
  }

  return (
    <form className={`module-form ${className}`} onSubmit={submit} onKeyDown={enterToSubmit ? (event) => {
      const target = event.target as HTMLElement;
      if (target.tagName === "TEXTAREA" && event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        event.currentTarget.requestSubmit();
      }
    } : undefined}>
      {Object.entries(hiddenFields).map(([name, item]) => <input type="hidden" name={name} value={item} key={name} />)}
      <FormFields
        fields={fields.map((field) => ({ ...field, defaultValue: field.defaultValue ?? initialValues[field.name] }))}
        students={students}
      />
      <button className="primary-button compact-button" disabled={pending}>
        {pending ? t("form.saving") : t(buttonLabel) === buttonLabel ? tx(buttonLabel) : t(buttonLabel)}
      </button>
      <Feedback result={result} />
    </form>
  );
}

export function ActionButton({
  label,
  action,
  data,
  confirmMessage,
  secondary = false,
}: {
  label: string;
  action: FormAction;
  data: Record<string, string>;
  confirmMessage?: string;
  secondary?: boolean;
}) {
  const router = useRouter();
  const { t, tx } = useLocalizedText();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, setPending] = useState(false);

  async function run() {
    const localizedConfirm = confirmMessage
      ? t(confirmMessage) === confirmMessage ? tx(confirmMessage) : t(confirmMessage)
      : "";
    if (confirmMessage && !window.confirm(localizedConfirm)) {
      return;
    }
    setPending(true);
    const formData = new FormData();
    Object.entries(data).forEach(([key, item]) => formData.set(key, item));
    const actionResult = await action(formData);
    setResult(actionResult);
    setPending(false);
    if (actionResult.ok) {
      router.refresh();
    }
  }

  return (
    <div className="action-button-wrap">
      <button type="button" className={secondary ? "secondary-button compact-button" : "primary-button compact-button"} onClick={run} disabled={pending}>
        {pending ? t("common.loading") : t(label) === label ? tx(label) : t(label)}
      </button>
      <Feedback result={result} />
    </div>
  );
}

function InviteButton({ studentId }: { studentId: string }) {
  const { t, tx } = useLocalizedText();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, setPending] = useState(false);

  return (
    <div className="action-button-wrap">
      <button
        type="button"
        className="text-button"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          setResult(await issueStudentInviteAction(studentId));
          setPending(false);
        }}
      >
        {pending ? t("form.creatingInvite") : tx("Пригласить")}
      </button>
      <Feedback result={result} />
    </div>
  );
}

function StatusTag({ text }: { text: string }) {
  const { locale } = useI18n();
  const isPositive = ["active", "confirmed", "published", "reviewed", "attended"].includes(text);
  const isMuted = ["archived", "cancelled", "rejected"].includes(text);
  return <span className={`status-tag${isPositive ? " positive" : isMuted ? " muted" : ""}`}>{translateStatus(locale, text)}</span>;
}

function SectionHeader({ section }: { section: string }) {
  const { t } = useI18n();
  const heading = headings[section];
  return (
    <header className="dashboard-heading">
      <div>
        <p className="eyebrow">{t(heading.eyebrow)}</p>
        <h1>{t(heading.title)}</h1>
        <p className="description">{t(heading.description)}</p>
      </div>
    </header>
  );
}

export function ModulePage({
  section,
  role,
  records,
  students,
  settings,
  availability,
  blockedPeriods = [],
  calendarBookings = [],
  attendanceRecords = [],
  aiReports = [],
  googleConnection = null,
  googleStatus,
  paymentBalances = [],
  ledgerEntries = [],
  ledgerCurrency = "UAH",
  ledgerEnabled = false,
  paymentTemplate = "",
  teacherProfile = null,
  inviteCode = "",
  icalStatus = null,
  icalBusyPeriods = [],
  publicCalendarId = "",
  paymentDetails = [],
  books = [],
  conversationStudents = [],
  studentLessonsPerWeek = null,
  telegram = null,
  headingKey,
}: {
  section: ModuleKey;
  role: WorkspaceRole;
  records: Row[];
  students: StudentOption[];
  settings?: Row | null;
  availability?: Row[];
  blockedPeriods?: Row[];
  calendarBookings?: Row[];
  attendanceRecords?: Row[];
  aiReports?: Row[];
  googleConnection?: GoogleCalendarConnection | null;
  googleStatus?: string;
  paymentBalances?: PaymentBalance[];
  ledgerEntries?: LedgerEntry[];
  ledgerCurrency?: string;
  ledgerEnabled?: boolean;
  paymentTemplate?: string;
  teacherProfile?: Row | null;
  inviteCode?: string;
  icalStatus?: Row | null;
  icalBusyPeriods?: { start: string; end: string }[];
  publicCalendarId?: string;
  paymentDetails?: Row[];
  books?: Row[];
  conversationStudents?: Row[];
  studentLessonsPerWeek?: number | null;
  telegram?: { configured: boolean; linked: boolean; enabled: boolean; pendingCode: string } | null;
  headingKey?: string;
}) {
  return (
    <div className="module-page">
      <SectionHeader section={headingKey ?? section} />
      {section === "students" && role === "tutor" && <StudentsModule records={records} currency={normalizeCurrency(value(settings ?? {}, "currency"))} />}
      {section === "calendar" && <CalendarModule role={role} records={records} students={students} availability={availability ?? []} blockedPeriods={blockedPeriods} calendarBookings={calendarBookings} icalBusyPeriods={icalBusyPeriods} googleEmbedUrl={publicCalendarId ? `https://calendar.google.com/calendar/embed?src=${encodeURIComponent(publicCalendarId)}` : ""} />}
      {section === "lessons" && <LessonsModule role={role} records={records} attendanceRecords={attendanceRecords} aiReports={aiReports} studentLessonsPerWeek={studentLessonsPerWeek} />}
      {section === "bookings" && <BookingsModule role={role} records={records} />}
      {section === "homework" && <HomeworkModule role={role} records={records} students={students} books={books} />}
      {section === "vocabulary" && <VocabularyModule role={role} records={records} students={students} />}
      {section === "payments" && <PaymentsModule paymentDetails={paymentDetails} role={role} records={records} students={students} balances={paymentBalances} ledgerEntries={ledgerEntries} ledgerCurrency={ledgerCurrency} ledgerEnabled={ledgerEnabled} />}
      {section === "library" && <LibraryModule role={role} records={records} students={students} />}
      {section === "reports" && <ReportsModule role={role} records={records} students={students} />}
      {section === "messages" && <MessagesModule records={records} students={students} role={role} conversations={conversationStudents} />}
      {section === "notifications" && <NotificationsModule records={records} />}
      {section === "announcements" && role === "tutor" && <AnnouncementsModule records={records} students={students} />}
      {section === "settings" && role === "tutor" && (
        <SettingsModule
          telegram={telegram}
          paymentDetails={paymentDetails}
          settings={settings ?? null}
          availability={availability ?? []}
          googleConnection={googleConnection}
          googleStatus={googleStatus}
          paymentTemplate={paymentTemplate}
          icalStatus={icalStatus}
          publicCalendarId={publicCalendarId}
        />
      )}
      {section === "profile" && role === "tutor" && (
        <ProfileModule profile={teacherProfile} settings={settings ?? null} inviteCode={inviteCode} />
      )}
    </div>
  );
}

const currencyOptions: FieldOption[] = SUPPORTED_CURRENCIES.map((c) => ({ value: c.code, label: `${c.code} ${c.symbol}` }));

function StudentsModule({ records, currency }: { records: Row[]; currency: string }) {
  const { t, date, locale } = useLocalizedText();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "archived">("active");
  const needle = query.trim().toLowerCase();
  const filtered = records.filter((student) => {
    const status = value(student, "status");
    if (statusFilter !== "all" && status !== statusFilter) return false;
    if (!needle) return true;
    return [value(student, "full_name"), value(student, "email"), value(student, "student_code")]
      .some((field) => field.toLowerCase().includes(needle));
  });
  return (
    <div className="module-layout">
      <section className="panel module-main">
        <div className="panel-heading"><div><h2>{t("student.panelTitle")}</h2><p>{t("student.panelDescription")}</p></div></div>
        <div className="list-toolbar">
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("students.search")}
            aria-label={t("students.search")}
          />
          <div className="segmented-control" role="group" aria-label={t("students.filterAll")}>
            {(["active", "archived", "all"] as const).map((option) => (
              <button
                key={option}
                type="button"
                className={statusFilter === option ? "active" : ""}
                aria-pressed={statusFilter === option}
                onClick={() => setStatusFilter(option)}
              >
                {t(option === "active" ? "students.filterActive" : option === "archived" ? "students.filterArchived" : "students.filterAll")}
              </button>
            ))}
          </div>
        </div>
        {filtered.length ? (
          <div className="record-list">
            {filtered.map((student) => {
              const status = value(student, "status");
              return (
                <article className="record-card" key={value(student, "id")}>
                  <Link href={`/dashboard/students/${value(student, "id")}`} className="avatar">{value(student, "full_name").split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</Link>
                  <div className="record-main">
                    <Link href={`/dashboard/students/${value(student, "id")}`}><strong>{value(student, "full_name")}</strong></Link>{value(student, "needs_setup") === "Да" && <span className="badge">{t("student.newStudent")}</span>}
                    <small>{value(student, "email") || t("student.emailMissing")} · {value(student, "english_level")}{value(student, "lesson_price") ? ` · ${formatCurrency(locale, Number(value(student, "lesson_price")), currency)}` : ""}</small>
                    <small>{t("students.nextLesson")}: {value(student, "next_lesson_at") ? date(value(student, "next_lesson_at")) : "—"}</small>
                    <small>{t("student.code", { code: value(student, "student_code") })}</small>
                    <small>{value(student, "ai_enabled") === "Да" ? t("student.aiAllowed") : t("student.aiDisabled")}</small>
                  </div>
                  <StatusTag text={status} />
                  <div className="record-actions">
                    {!value(student, "auth_user_id") && status === "active" && <InviteButton studentId={value(student, "id")} />}
                    {status === "archived" ? (
                      <ActionButton label="student.restore" action={async (data) => updateStudentStatusAction(valueRecord(data, "student_id"), "active")} data={{ student_id: value(student, "id") }} secondary />
                    ) : (
                      <ActionButton label="student.archive" action={async (data) => updateStudentStatusAction(valueRecord(data, "student_id"), "archived")} data={{ student_id: value(student, "id") }} secondary />
                    )}
                    <ActionButton
                      label="student.delete"
                      action={async (data) => deleteStudentAction(valueRecord(data, "student_id"))}
                      data={{ student_id: value(student, "id") }}
                      confirmMessage="student.deleteConfirm"
                      secondary
                    />
                    <ActionButton
                      label={value(student, "ai_enabled") === "Да" ? "student.disableAI" : "student.enableAI"}
                      action={async (data) => setStudentAiEnabledAction(
                        valueRecord(data, "student_id"),
                        valueRecord(data, "ai_enabled") === "true",
                      )}
                      data={{
                        student_id: value(student, "id"),
                        ai_enabled: value(student, "ai_enabled") === "Да" ? "false" : "true",
                      }}
                      secondary
                    />
                  </div>
                  <details className="private-note-editor">
                    <summary>{t("student.privateNote")}</summary>
                    <div className="private-note-list">
                      {Array.isArray(student.private_notes) && student.private_notes.map((note) => {
                        const item = note as Row;
                        return <p key={value(item, "id")}>{value(item, "body")}<small>{date(value(item, "created_at"))}</small></p>;
                      })}
                    </div>
                    <DataForm
                      action={createPrivateNoteAction}
                      students={[]}
                      hiddenFields={{ student_id: value(student, "id") }}
                      buttonLabel="student.saveNote"
                      fields={[{ name: "body", label: "student.noteLabel", type: "textarea", required: true }]}
                    />
                  </details>
                  <details className="private-note-editor">
                    <summary>{t("student.edit")}</summary>
                    <DataForm
                      action={updateStudentAction}
                      students={[]}
                      hiddenFields={{ student_id: value(student, "id") }}
                      buttonLabel="common.save"
                      initialValues={{
                        full_name: value(student, "full_name"),
                        email: value(student, "email"),
                        english_level: value(student, "english_level") || "A1",
                        learning_goals: value(student, "learning_goals"),
                        lesson_price: value(student, "lesson_price"),
                        lesson_minutes: value(student, "lesson_minutes") || "60",
                        lessons_per_week: value(student, "lessons_per_week"),
                      }}
                      fields={[
                        { name: "full_name", label: "field.name", required: true },
                        { name: "email", label: "field.email", type: "email" },
                        { name: "english_level", label: "field.level", type: "select", required: true, options: levelOptions },
                        { name: "learning_goals", label: "field.learningGoals", type: "textarea" },
                        { name: "lesson_price", label: "field.lessonPrice", type: "number", min: 0, step: 0.01 },
                        { name: "lesson_minutes", label: "field.lessonMinutes", type: "number", min: 15, max: 240 },
                        { name: "lessons_per_week", label: "student.lessonsPerWeek", type: "select", options: perWeekOptions },
                      ]}
                    />
                  </details>
                </article>
              );
            })}
          </div>
        ) : <EmptyState title={needle ? "students.noMatch" : "student.empty"} description="student.emptyHint" />}
      </section>
      <section className="panel module-aside">
        <h2>{t("student.new")}</h2>
        <DataForm
          action={createStudentAction}
          students={[]}
          buttonLabel="student.add"
          fields={[
            { name: "full_name", label: "field.name", required: true },
            { name: "email", label: "field.email", type: "email" },
            { name: "english_level", label: "field.level", type: "select", required: true, options: levelOptions },
            { name: "lesson_price", label: "field.lessonPrice", type: "number", min: 0, step: 0.01 },
            { name: "lesson_minutes", label: "field.lessonMinutes", type: "number", min: 15, max: 240 },
            { name: "lessons_per_week", label: "student.lessonsPerWeek", type: "select", options: perWeekOptions },
            { name: "learning_goals", label: "field.learningGoals", type: "textarea" },
          ]}
        />
      </section>
    </div>
  );
}

function valueRecord(data: FormData, key: string) {
  const item = data.get(key);
  return typeof item === "string" ? item : "";
}


function kyivOffsetMs(instant: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Kyiv", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(instant);
  const m: Record<string, number> = {};
  for (const part of parts) { if (part.type !== "literal") m[part.type] = Number(part.value); }
  const wallAsUtc = Date.UTC(m.year, m.month - 1, m.day, m.hour % 24, m.minute, m.second);
  return wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}
function kyivSlotUtc(y: number, mo: number, d: number, h: number, mi: number): Date {
  const guess = new Date(Date.UTC(y, mo - 1, d, h, mi));
  return new Date(guess.getTime() - kyivOffsetMs(guess));
}
function kyivToday(): { y: number; mo: number; d: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const m: Record<string, number> = {};
  for (const part of parts) { if (part.type !== "literal") m[part.type] = Number(part.value); }
  return { y: m.year, mo: m.month, d: m.day };
}
function pad2(n: number): string { return String(n).padStart(2, "0"); }
function rowStudentName(row: Row): string {
  const st = row.students as { full_name?: string } | null | undefined;
  return st?.full_name ?? "";
}
function overlaps(a: Date, b: Date, rec: Row): boolean {
  const rs = new Date(String(rec.starts_at)).getTime();
  const re = rec.ends_at ? new Date(String(rec.ends_at)).getTime() : rs + 3_600_000;
  return a.getTime() < re && b.getTime() > rs;
}

function TimetableGrid({ role, records, bookings, availability, blockedPeriods, icalBusyPeriods, onTutorPick }: {
  role: WorkspaceRole;
  records: Row[];
  bookings: Row[];
  availability: Row[];
  blockedPeriods: Row[];
  icalBusyPeriods: { start: string; end: string }[];
  onTutorPick: (startLocal: string, endLocal: string) => void;
}) {
  const { t, date } = useLocalizedText();
  const [mode, setMode] = useState<"week" | "day">("week");
  const [weekOffset, setWeekOffset] = useState(0);
  const [dayOffset, setDayOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const todayK = kyivToday();
  const shift = mode === "week" ? weekOffset * 7 : dayOffset;
  const base = new Date(Date.UTC(todayK.y, todayK.mo - 1, todayK.d + shift));
  const monday = new Date(base.getTime() - ((base.getUTCDay() + 6) % 7) * 86_400_000);
  const firstDay = mode === "week" ? monday : base;
  const dayCount = mode === "week" ? 7 : 1;
  const days = Array.from({ length: dayCount }, (_, i) => {
    const d = new Date(firstDay.getTime() + i * 86_400_000);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), jsDay: d.getUTCDay(), utc: d.getTime() };
  });
  const slotStarts: number[] = [];
  for (let m = 7 * 60; m <= 20 * 60 + 30; m += 30) slotStarts.push(m);

  function slotInfo(day: (typeof days)[number], startMin: number): { cls: string; label: string; free: boolean; utc: Date } {
    const h = Math.floor(startMin / 60); const mi = startMin % 60;
    const utc = kyivSlotUtc(day.y, day.mo, day.d, h, mi);
    const endUtc = new Date(utc.getTime() + 30 * 60_000);
    const lesson = records.find((r) => overlaps(utc, endUtc, r));
    if (lesson) {
      const atStart = new Date(String(lesson.starts_at)).getTime() === utc.getTime();
      const conducted = String(lesson.status) === "completed" || Boolean(lesson.attendance);
      return { cls: conducted ? "tt-done" : "tt-lesson", label: atStart ? `✓ ${rowStudentName(lesson)}` : "", free: false, utc };
    }
    const booking = bookings.find((r) => overlaps(utc, endUtc, r));
    if (booking) {
      const atStart = new Date(String(booking.starts_at)).getTime() === utc.getTime();
      const pending = String(booking.status) === "pending";
      return { cls: pending ? "tt-pending" : "tt-booked", label: atStart ? `${pending ? "◷" : "✓"} ${rowStudentName(booking)}` : "", free: false, utc };
    }
    if (blockedPeriods.some((r) => overlaps(utc, endUtc, r))) return { cls: "tt-blocked", label: "", free: false, utc };
    if (icalBusyPeriods.some((p) => utc.getTime() < new Date(p.end).getTime() && endUtc.getTime() > new Date(p.start).getTime())) return { cls: "tt-external", label: "", free: false, utc };
    if (utc.getTime() < now) return { cls: "tt-past", label: "", free: false, utc };
    const dayRows = availability.filter((r) => String(r.weekday) === String(day.jsDay));
    if (availability.length > 0) {
      const toMin = (v: unknown) => { const [hh, mm] = String(v ?? "").split(":").map(Number); return (hh || 0) * 60 + (mm || 0); };
      const inWindow = dayRows.some((r) => {
        const from = toMin(r.starts_at); const to = toMin(r.ends_at);
        const lessonLen = Number(r.lesson_minutes ?? 60); const breakLen = Number(r.break_minutes ?? 0);
        return startMin >= from && startMin < to && !(startMin >= from + lessonLen && startMin < from + lessonLen + breakLen);
      });
      if (!inWindow) return { cls: "tt-unavail", label: "", free: false, utc };
    }
    return { cls: "tt-free", label: "", free: true, utc };
  }

  const move = (dir: number) => { if (mode === "week") setWeekOffset((v) => v + dir); else setDayOffset((v) => v + dir); };

  return (
    <section className="panel timetable-wrap">
      <div className="panel-heading">
        <div><h2>{t("calendar.timetable")}</h2><p>{t("calendar.pickSlot")}</p></div>
        <div className="lesson-actions">
          <button type="button" className={mode === "day" ? "primary-button compact-button" : "secondary-button compact-button"} onClick={() => setMode("day")}>{t("calendar.day")}</button>
          <button type="button" className={mode === "week" ? "primary-button compact-button" : "secondary-button compact-button"} onClick={() => setMode("week")}>{t("calendar.week")}</button>
          <button type="button" className="secondary-button compact-button" onClick={() => move(-1)}>‹</button>
          <button type="button" className="secondary-button compact-button" onClick={() => { setWeekOffset(0); setDayOffset(0); }}>{t("calendar.today")}</button>
          <button type="button" className="secondary-button compact-button" onClick={() => move(1)}>›</button>
        </div>
      </div>
      <div className="tt-legend">
        <span><span className="sw sw-free" />{t("calendar.free")}</span>
        <span><span className="sw sw-lesson" />✓ {t("calendar.confirmedLesson")}</span>
        <span><span className="sw sw-pending" />◷ {t("calendar.pendingReq")}</span>
        <span><span className="sw sw-done" />✓ {t("calendar.conductedLesson")}</span>
        <span><span className="sw sw-blocked" />{t("calendar.unavailableSlot")}</span>
      </div>
      <table className="timetable">
        <thead><tr><th></th>{days.map((day) => <th key={day.utc} className={day.utc === kyivSlotUtc(kyivToday().y, kyivToday().mo, kyivToday().d, 0, 0).getTime() ? "tt-today" : undefined}>{date(new Date(day.utc).toISOString())}</th>)}</tr></thead>
        <tbody>
          {slotStarts.map((startMin) => {
            const slotIsNow = days.some((day) => {
              const slotUtc = kyivSlotUtc(day.y, day.mo, day.d, Math.floor(startMin / 60), startMin % 60);
              return now >= slotUtc.getTime() && now < slotUtc.getTime() + 30 * 60_000;
            });
            return (
            <tr key={startMin} className={slotIsNow ? "tt-now-row" : undefined}>
              <td>{pad2(Math.floor(startMin / 60))}:{pad2(startMin % 60)}</td>
              {days.map((day) => {
                const info = slotInfo(day, startMin);
                const local = `${day.y}-${pad2(day.mo)}-${pad2(day.d)}T${pad2(Math.floor(startMin / 60))}:${pad2(startMin % 60)}`;
                const onClick = info.free
                  ? role === "tutor"
                    ? () => onTutorPick(local, "")
                    : () => setSelected(info.utc.toISOString())
                  : undefined;
                return (
                  <td key={day.utc} className={info.cls} onClick={onClick} style={info.free ? { cursor: "pointer" } : undefined}>
                    {info.label}
                  </td>
                );
              })}
            </tr>
            );
          })}
        </tbody>
      </table>
      {role === "student" && selected && (
        <DataForm
          action={createBookingAction}
          students={[]}
          hiddenFields={{ starts_at: selected }}
          fields={[
            { name: "duration_minutes", label: "calendar.duration", type: "select", required: true, options: [{ value: "30", label: "30" }, { value: "60", label: "60" }, { value: "90", label: "90" }, { value: "120", label: "120" }] },
            { name: "message", label: "calendar.bookingMessage", type: "textarea" },
          ]}
          buttonLabel="calendar.requestLesson"
        />
      )}
    </section>
  );
}

function CalendarModule({
  role,
  records,
  students,
  availability,
  blockedPeriods,
  calendarBookings = [],
  icalBusyPeriods = [],
  googleEmbedUrl = "",
}: {
  role: WorkspaceRole;
  records: Row[];
  students: StudentOption[];
  availability: Row[];
  blockedPeriods: Row[];
  calendarBookings?: Row[];
  icalBusyPeriods?: { start: string; end: string }[];
  googleEmbedUrl?: string;
}) {
  const { t, date } = useLocalizedText();
  const [tutorSlot, setTutorSlot] = useState<{ startLocal: string } | null>(null);
  return (
    <>
      <TimetableGrid role={role} records={records} bookings={calendarBookings} availability={availability} blockedPeriods={blockedPeriods} icalBusyPeriods={icalBusyPeriods} onTutorPick={(startLocal) => setTutorSlot({ startLocal })} />
      {role === "tutor" && (
        <section className="panel calendar-module-panel">
          <div className="panel-heading">
            <div>
              <h2>{t("calendar.googleTitle")}</h2>
              <p>{t("calendar.privacy")}</p>
            </div>
            <Link className="secondary-button compact-button" href="/dashboard/settings">
              {t("nav.settings")}
            </Link>
          </div>
        </section>
      )}
      {googleEmbedUrl && (
        <section className="panel">
          <h2>{t("gcal.embedTitle")}</h2>
          <p className="module-help">{t("gcal.embedHelp")}</p>
          <iframe
            className="google-calendar-frame"
            src={googleEmbedUrl}
            title={t("gcal.embedTitle")}
            loading="lazy"
          />
        </section>
      )}
      {role === "tutor" && icalBusyPeriods.length > 0 && (
        <section className="panel">
          <h2>{t("ical.busyTitle")}</h2>
          <p>{t("ical.readOnly")}</p>
          <div className="availability-list">
            {icalBusyPeriods.slice(0, 50).map((period, index) => (
              <span key={index}>{date(period.start)} – {date(period.end)}</span>
            ))}
          </div>
        </section>
      )}
      <div className="module-layout calendar-bottom-layout">
        <section className="panel module-main">
          <div className="panel-heading"><div><h2>{t(role === "tutor" ? "calendar.lessons" : "calendar.myLessons")}</h2><p>{t("calendar.recordsDescription")}</p></div></div>
          {records.length ? <LessonRecords records={records} showAttendance={role === "tutor"} /> : <EmptyState title="calendar.noLessons" description="calendar.noLessonsHint" />}
          {role === "student" && availability.length > 0 && (
            <div className="availability-list">
              <strong>{t("calendar.teacherAvailability")}</strong>
              {availability.map((item) => {
                const weekday = weekdayOptions.find((option) => option.value === value(item, "weekday"))?.label ?? value(item, "weekday");
                return <span key={value(item, "id")}>{t(weekday)}: {value(item, "starts_at").slice(0, 5)}–{value(item, "ends_at").slice(0, 5)} · {t("common.minutes", { count: value(item, "lesson_minutes") })}</span>;
              })}
            </div>
          )}
        </section>
        <section className="panel module-aside">
          <h2>{t(role === "tutor" ? "calendar.addLesson" : "calendar.requestLesson")}</h2>
          {role === "tutor" ? (
            <DataForm action={createLessonAction} key={tutorSlot?.startLocal ?? "none"} initialValues={tutorSlot ? { starts_at: tutorSlot.startLocal } : {}} students={students} buttonLabel="calendar.saveLesson" fields={[
              { name: "student_id", label: "field.student", required: true },
              { name: "starts_at", label: "field.start", type: "datetime-local", required: true },
              { name: "ends_at", label: "field.end", type: "datetime-local", required: true },
              { name: "topic", label: "field.topic" },
              { name: "meeting_url", label: "field.meetingUrl" },
            ]} />
          ) : (
            <>
              <p className="module-help">{t("calendar.studentHelp")}</p>
              <DataForm action={createBookingAction} students={[]} buttonLabel="calendar.request" fields={[
                { name: "starts_at", label: "field.dateTime", type: "datetime-local", required: true },
                { name: "message", label: "field.comment", type: "textarea" },
              ]} />
            </>
          )}
          {role === "tutor" && (
            <>
              <h3 className="subsection-title">{t("calendar.blockTime")}</h3>
              <p className="module-help">{t("calendar.blockHelp")}</p>
              <DataForm action={createBlockedPeriodAction} students={[]} buttonLabel="calendar.addBlock" fields={[
                { name: "starts_at", label: "field.start", type: "datetime-local", required: true },
                { name: "ends_at", label: "field.end", type: "datetime-local", required: true },
                { name: "reason", label: "field.reason" },
              ]} />
              {blockedPeriods.length > 0 && <div className="availability-list">{blockedPeriods.map((period) => <span key={value(period, "id")}>{date(value(period, "starts_at"))} – {date(value(period, "ends_at"))} · {value(period, "reason") || t("calendar.unavailable")}</span>)}</div>}
            </>
          )}
        </section>
      </div>
    </>
  );
}

function LessonsModule({
  role,
  records,
  attendanceRecords,
  aiReports,
  studentLessonsPerWeek = null,
}: {
  role: WorkspaceRole;
  records: Row[];
  attendanceRecords: Row[];
  aiReports: Row[];
  studentLessonsPerWeek?: number | null;
}) {
  const { t, date } = useLocalizedText();
  return (
    <>
      {role === "student" && <AttendanceCalendar records={attendanceRecords} lessonsPerWeek={studentLessonsPerWeek} />}
      <section className="panel">
        <div className="panel-heading"><div><h2>{t(role === "tutor" ? "lesson.history" : "lesson.myLessons")}</h2><p>{t("lesson.attendanceHelp")}</p></div></div>
        {records.length ? <LessonRecords records={records} showAttendance={role === "tutor"} /> : <EmptyState title="lesson.empty" description="lesson.emptyHint" />}
        {role === "tutor" && records.length > 0 && (
          <>
          <section className="ai-tool">
            <h3>{t("lesson.transcriptAssistant")}</h3>
            <p>{t("lesson.transcriptHelp")}</p>
            <DataForm
              action={analyzeLessonTranscriptAction}
              students={[]}
              buttonLabel="lesson.prepareAnalysis"
              fields={[
                {
                  name: "lesson_id",
                  label: "field.lesson",
                  type: "select",
                  required: true,
                  options: records.map((lesson) => ({
                    value: value(lesson, "id"),
                    label: `${date(value(lesson, "starts_at"))} · ${value(lesson, "topic") || t("common.englishLesson")}`,
                  })),
                },
                { name: "transcript", label: "field.transcript", type: "textarea", required: true },
              ]}
            />
          </section>
          <AiWordsTool records={records} />
          </>
        )}
      </section>
      {role === "tutor" && aiReports.length > 0 && (
        <section className="panel">
          <div className="panel-heading"><div><h2>{t("lesson.privateAIDrafts")}</h2><p>{t("lesson.privateDraftsHelp")}</p></div></div>
          <div className="record-list">
            {aiReports.map((report) => {
              const content = report.content as Record<string, unknown> | null;
              return (
                <article className="ai-report-card" key={value(report, "id")}>
                  <strong>{t(value(report, "report_type") === "homework_check" ? "lesson.aiHomeworkCheck" : "lesson.aiAnalysis")} · {date(value(report, "created_at"))}</strong>
                  <pre>{typeof content?.review === "string" ? content.review : t("lesson.noDraftText")}</pre>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}

function AiWordsTool({ records }: { records: Row[] }) {
  const { t } = useLocalizedText();
  const [analysisId, setAnalysisId] = useState("");
  const [words, setWords] = useState<{ term: string; translation: string; example: string; selected: boolean }[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const router = useRouter();

  async function analyze() {
    setBusy(true);
    setError("");
    setDone("");
    try {
      const data = new FormData();
      data.set("lesson_id", analysisId);
      data.set("transcript", text);
      const result = await analyzeLessonTranscriptAction(data);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const review = (result as unknown as { data?: { review?: string } }).data?.review ?? "";
      const jsonMatch = review.match(/```json\s*([\s\S]*?)```/) ?? review.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        setError(t("aiwords.noWordsInReport"));
        router.refresh();
        return;
      }
      const parsed = JSON.parse(jsonMatch[1] ?? jsonMatch[0]) as { vocabulary?: unknown };
      const list = Array.isArray(parsed.vocabulary) ? parsed.vocabulary : [];
      setWords(list.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const candidate = item as Record<string, unknown>;
        const term = typeof candidate.term === "string" ? candidate.term.trim() : "";
        return term ? [{
          term,
          translation: typeof candidate.translation === "string" ? candidate.translation : "",
          example: typeof candidate.example === "string" ? candidate.example : "",
          selected: true,
        }] : [];
      }));
      if (list.length === 0) {
        setError(t("aiwords.noWordsInReport"));
      }
      router.refresh();
    } catch {
      setError(t("aiwords.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function addSelected() {
    const lesson = records.find((item) => value(item, "id") === analysisId);
    const student = lesson?.students as { id?: string } | null | undefined;
    if (!student?.id) {
      setError(t("aiwords.noStudent"));
      return;
    }
    setBusy(true);
    const data = new FormData();
    data.set("student_id", student.id);
    data.set("words_json", JSON.stringify(words.filter((word) => word.selected)));
    const added = await addSuggestedVocabularyAction(data);
    setBusy(false);
    setDone(added.ok ? (added.message ?? "") : "");
    setError(added.ok ? "" : added.error);
    if (added.ok) {
      setWords([]);
      router.refresh();
    }
  }

  const selectedCount = words.filter((word) => word.selected).length;
  return (
    <section className="ai-tool">
      <h3>{t("aiwords.title")}</h3>
      <p>{t("aiwords.help")}</p>
      <label className="field-label">{t("aiwords.lesson")}<select value={analysisId} onChange={(event) => setAnalysisId(event.target.value)}><option value="">{t("aiwords.choose")}</option>{records.map((lesson) => <option key={value(lesson, "id")} value={value(lesson, "id")}>{value(lesson, "topic") || t("common.englishLesson")}</option>)}</select></label>
      <label className="field-label">{t("aiwords.transcript")}<textarea value={text} onChange={(event) => setText(event.target.value)} rows={4} /></label>
      <button type="button" className="primary-button compact-button" disabled={busy || !analysisId || !text.trim()} onClick={analyze}>{busy ? t("form.saving") : t("aiwords.analyze")}</button>
      {words.length > 0 && (
        <div className="aiwords-list">
          <p><strong>{t("aiwords.selected", { count: selectedCount })}</strong></p>
          {words.map((word, index) => (
            <div className="aiword-row" key={`${word.term}-${index}`}>
              <input type="checkbox" checked={word.selected} onChange={(event) => setWords(words.map((item, itemIndex) => itemIndex === index ? { ...item, selected: event.target.checked } : item))} />
              <input value={word.term} onChange={(event) => setWords(words.map((item, itemIndex) => itemIndex === index ? { ...item, term: event.target.value } : item))} aria-label={t("field.term")} />
              <input value={word.translation} onChange={(event) => setWords(words.map((item, itemIndex) => itemIndex === index ? { ...item, translation: event.target.value } : item))} aria-label={t("field.translation")} />
              <input value={word.example} onChange={(event) => setWords(words.map((item, itemIndex) => itemIndex === index ? { ...item, example: event.target.value } : item))} aria-label={t("field.example")} />
            </div>
          ))}
          <button type="button" className="primary-button compact-button" disabled={busy || selectedCount === 0} onClick={addSelected}>{t("aiwords.addToVocabulary")}</button>
        </div>
      )}
      {done && <p className="form-success">{done}</p>}
      {error && <p className="form-error">{error}</p>}
    </section>
  );
}

function LessonRecords({ records, showAttendance }: { records: Row[]; showAttendance: boolean }) {
  const { t, date } = useLocalizedText();
  return (
    <div className="record-list">
      {records.map((lesson) => {
        const student = lesson.students as { id?: string; full_name?: string } | null;
        const attendanceItems = Array.isArray(lesson.attendance)
          ? lesson.attendance as { status?: string }[]
          : [];
        const attendance = attendanceItems[0] ?? lesson.attendance as { status?: string } | null;
        return (
          <article className="record-card lesson-record" key={value(lesson, "id")}>
            <span className="lesson-indicator" />
            <div className="record-main">
              <strong>{value(lesson, "topic") || t("common.englishLesson")}</strong>
              <small>{date(value(lesson, "starts_at"))} · {showAttendance && student?.id ? <Link href={`/dashboard/students/${student.id}`}>{student.full_name}</Link> : (student?.full_name ?? t("lesson.myLesson"))}</small>
              {value(lesson, "meeting_url") && <a className="text-link" href={value(lesson, "meeting_url")} target="_blank" rel="noreferrer">{t("calendar.connect")}</a>}
              {value(lesson, "status") === "confirmed" && <Link className="text-link" href={`/dashboard/lessons/${value(lesson, "id")}`}>{t("lesson.workspace")}</Link>}
            </div>
            <StatusTag text={attendance?.status ?? value(lesson, "status")} />
            {showAttendance && value(lesson, "status") === "confirmed" && (
              <DataForm
                action={markAttendanceAction}
                students={[]}
                hiddenFields={{ lesson_id: value(lesson, "id") }}
                buttonLabel="common.save"
                className="inline-form"
                fields={[
                  { name: "status", label: "field.attendance", type: "select", required: true, options: attendanceOptions },
                  { name: "note", label: "field.note" },
                ]}
              />
            )}
            {value(lesson, "status") === "confirmed" && (
              <>
                <ActionButton
                  label={showAttendance ? "lesson.cancel" : "lesson.requestCancel"}
                  action={requestLessonCancellationAction}
                  data={{ lesson_id: value(lesson, "id") }}
                  confirmMessage={showAttendance ? "lesson.confirmCancel" : "lesson.confirmRequestCancel"}
                  secondary
                />
                {showAttendance && (
                  <details className="reschedule-editor">
                    <summary>{t("lesson.reschedule")}</summary>
                    <DataForm
                      action={rescheduleLessonAction}
                      students={[]}
                      hiddenFields={{ lesson_id: value(lesson, "id") }}
                      buttonLabel="lesson.saveTime"
                      fields={[
                        { name: "starts_at", label: "field.newStart", type: "datetime-local", required: true, defaultValue: dateTimeInputValue(value(lesson, "starts_at")) },
                        { name: "ends_at", label: "field.newEnd", type: "datetime-local", required: true, defaultValue: dateTimeInputValue(value(lesson, "ends_at")) },
                      ]}
                    />
                  </details>
                )}
              </>
            )}
          </article>
        );
      })}
    </div>
  );
}

function BookingsModule({ role, records }: { role: WorkspaceRole; records: Row[] }) {
  const { t, date } = useLocalizedText();
  return (
    <section className="panel">
      <div className="panel-heading"><div><h2>{t(role === "tutor" ? "booking.incoming" : "booking.myRequests")}</h2><p>{t("booking.listHelp")}</p></div></div>
      {records.length ? (
        <div className="record-list">
          {records.map((booking) => {
            const student = booking.students as { id?: string; full_name?: string } | null;
            const isCancellation = value(booking, "record_type") === "cancellation";
            return (
              <article className="record-card" key={value(booking, "id")}>
                <div className="record-main">
                  <strong>{isCancellation ? t("booking.cancellationRequest") : date(value(booking, "starts_at"))}</strong>
                  <small>{role === "tutor" ? (student?.id ? <Link href={`/dashboard/students/${student.id}`}>{student.full_name}</Link> : (student?.full_name ?? t("common.student"))) : t("booking.lessonRequest")}</small>
                  {value(booking, "student_message") && <small>{value(booking, "student_message")}</small>}
                  {value(booking, "reason") && <small>{t("booking.reason", { reason: value(booking, "reason") })}</small>}
                </div>
                <StatusTag text={value(booking, "status")} />
                {role === "tutor" && value(booking, "status") === "pending" && (isCancellation ? (
                  <div className="button-row">
                    <ActionButton label="booking.approveCancellation" action={reviewCancellationRequestAction} data={{ request_id: value(booking, "id"), decision: "approved" }} />
                    <ActionButton label="common.reject" action={reviewCancellationRequestAction} data={{ request_id: value(booking, "id"), decision: "rejected" }} secondary />
                  </div>
                ) : (
                  <div className="button-row">
                    <ActionButton label="common.confirm" action={reviewBookingAction} data={{ id: value(booking, "id"), decision: "approve" }} />
                    <ActionButton label="common.reject" action={reviewBookingAction} data={{ id: value(booking, "id"), decision: "reject" }} secondary />
                  </div>
                ))}
              </article>
            );
          })}
        </div>
      ) : <EmptyState title="booking.noRequests" description="booking.emptyHint" />}
    </section>
  );
}

function HomeworkModule({
  role,
  records,
  students,
  books = [],
}: {
  role: WorkspaceRole;
  records: Row[];
  students: StudentOption[];
  books?: Row[];
}) {
  const { t, date } = useLocalizedText();
  return (
    <div className="module-layout">
      <section className="panel module-main">
        <div className="panel-heading"><div><h2>{t(role === "tutor" ? "homework.assignmentsAndAnswers" : "homework.myAssignments")}</h2><p>{t("homework.statusHelp")}</p></div></div>
        {records.length ? <div className="record-list">
          {records.map((item) => {
            const student = item.students as { full_name?: string } | null;
            const nestedHomework = item.homework as { title?: string } | null;
            const title = value(item, "title") || nestedHomework?.title || t("homework.titleFallback");
            return (
              <article className="record-card record-card-stacked" key={value(item, "id")}>
                <div className="record-main">
                  <strong>{title}</strong>
                  <small>{role === "tutor" ? student?.full_name ?? t("common.student") : t("homework.due", { date: date(value(item, "due_at"), false) })}</small>
                  <p>{value(item, "instructions") || value(item, "answer_text")}</p>
                  {(value(item, "book_title") || value(item, "page_ref")) && <small>{[value(item, "book_title"), value(item, "page_ref")].filter(Boolean).join(" · ")}</small>}
                  {value(item, "feedback") && <p className="feedback-note">{t("homework.tutorComment", { feedback: value(item, "feedback") })}</p>}
                </div>
                <StatusTag text={value(item, "status")} />
                {role === "student" && ["assigned", "returned"].includes(value(item, "status")) && (
                  <DataForm
                    action={submitHomeworkAction}
                    students={[]}
                    hiddenFields={{ homework_id: value(item, "homework_id") || value(item, "id") }}
                    buttonLabel="homework.submit"
                    fields={[
                      { name: "answer_text", label: "field.answer", type: "textarea" },
                      { name: "homework_file", label: "field.file", type: "file", accept: "image/*,.pdf" },
                    ]}
                  />
                )}
                {role === "tutor" && value(item, "record_type") === "submission" && value(item, "status") === "submitted" && (
                  <ActionButton label="homework.returnForRevision" action={returnHomeworkSubmissionAction} data={{ submission_id: value(item, "submission_id") || value(item, "id") }} secondary />
                )}
                {role === "tutor" && value(item, "record_type") === "submission" && value(item, "answer_text") && value(item, "status") === "submitted" && (
                  <DataForm
                    action={reviewHomeworkSubmissionAction}
                    students={[]}
                    hiddenFields={{ submission_id: value(item, "submission_id") || value(item, "id") }}
                    buttonLabel="homework.saveReview"
                    fields={[
                      { name: "feedback", label: "field.teacherFeedback", type: "textarea", required: true },
                    ]}
                  />
                )}
                {role === "tutor" && value(item, "record_type") === "submission" && (
                  <section className="ai-tool homework-ai-tool">
                    <h3>{t("homework.checkWithAI")}</h3>
                    <p>{t("homework.aiHelp")}</p>
                    <DataForm
                      action={checkHomeworkWithAIAction}
                      students={[]}
                      hiddenFields={{ homework_id: value(item, "homework_id") }}
                      initialValues={{ answer_text: value(item, "answer_text") }}
                      buttonLabel="homework.prepareDraft"
                      fields={[
                        { name: "answer_text", label: "field.answer", type: "textarea" },
                        { name: "answer_key", label: "field.answerKey", type: "textarea" },
                        { name: "image", label: "field.answerImage", type: "file", accept: "image/*" },
                      ]}
                    />
                  </section>
                )}
              </article>
            );
          })}
        </div> : <EmptyState title="homework.noAssignments" description={role === "tutor" ? "homework.createHint" : "homework.newHint"} />}
        {role === "tutor" && <section className="configuration-note">
          <strong>{t("homework.aiSetupTitle")}</strong>
          <p>{t("homework.aiSetupHelp")}</p>
        </section>}
      </section>
      {role === "tutor" && (
        <section className="panel module-aside">
          <h2>{t("homework.new")}</h2>
          <DataForm action={createHomeworkAction} students={students} buttonLabel="homework.assign" fields={[
            { name: "student_id", label: "field.student", required: true },
            { name: "title", label: "field.assignmentTitle", required: true },
            { name: "library_item_id", label: "field.book", type: "select", options: [{ value: "", label: "homework.noBook" }, ...books.map((book) => ({ value: value(book, "id"), label: value(book, "title") }))]},
            { name: "page_ref", label: "field.pageRef" },
            { name: "instructions", label: "field.instructions", type: "textarea" },
            { name: "due_at", label: "field.dueDate", type: "datetime-local" },
          ]} />
        </section>
      )}
    </div>
  );
}

export function VocabularyModule({
  role,
  records,
  students,
}: {
  role: WorkspaceRole;
  records: Row[];
  students: StudentOption[];
}) {
  const { t } = useLocalizedText();
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const filtered = records.filter((word) => !query || value(word, "term").toLowerCase().includes(query) || value(word, "translation").toLowerCase().includes(query));
  const ownStudentId = role === "student" && records.length ? value(records[0], "student_id") : "";

  function speak(term: string) {
    try {
      const utterance = new SpeechSynthesisUtterance(term);
      utterance.lang = "en-US";
      const voice = window.speechSynthesis.getVoices().find((item) => item.lang.toLowerCase().startsWith("en"));
      if (voice) {
        utterance.voice = voice;
      }
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    } catch {
      // Speech synthesis is unavailable in this browser.
    }
  }

  return (
    <section className="panel">
      <div className="panel-heading"><div><h2>{t(role === "tutor" ? "vocabulary.studentDictionaries" : "vocabulary.myWords")}</h2><p>{t("vocabulary.help")}</p></div></div>
      <label className="field-label">{t("vocabulary.search")}<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("vocabulary.searchPlaceholder")} /></label>
      {role === "tutor" && (
        <div className="vocab-student-list">
          {students.map((student) => (
            <Link key={student.id} className="vocab-student-link" href={`/dashboard/students/${student.id}?tab=vocabulary`}>
              <span className="avatar small" aria-hidden="true">{student.full_name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
              <strong>{student.full_name}</strong>
            </Link>
          ))}
        </div>
      )}
      {role === "student" && ownStudentId && (
        <DataForm action={addVocabularyAction} students={[]} hiddenFields={{ student_id: ownStudentId }} buttonLabel="vocabulary.add" className="vocab-quick-add" fields={[
          { name: "term", label: "field.term", required: true },
          { name: "translation", label: "field.translation" },
          { name: "example", label: "field.example", type: "textarea" },
        ]} />
      )}
      {filtered.length ? <div className="vocab-list">
        {filtered.map((word) => {
          const student = word.students as { id?: string; full_name?: string } | null;
          const learned = value(word, "learned") === "Да";
          return (
            <article className="vocab-row" key={value(word, "id")}>
              <button type="button" className="speak-button" onClick={() => speak(value(word, "term"))} aria-label={t("vocabulary.listen")}>▶</button>
              <div className="record-main">
                <strong>{value(word, "term")}</strong>
                <span>{value(word, "translation")}</span>
                {value(word, "example") && (
                  <details className="vocab-examples">
                    <summary>{t("vocabulary.examples")}</summary>
                    <blockquote>{value(word, "example")}</blockquote>
                  </details>
                )}
                <small>{role === "tutor" && student?.id ? <Link href={`/dashboard/students/${student.id}`}>{student.full_name}</Link> : role === "tutor" ? (student?.full_name ?? t("common.student")) : (value(word, "category") || t("vocabulary.personal"))}</small>
              </div>
              <StatusTag text={learned ? "learned" : "review"} />
              <ActionButton label={learned ? "vocabulary.review" : "vocabulary.know"} action={toggleVocabularyAction} data={{ id: value(word, "id"), learned: learned ? "false" : "true" }} secondary />
              <ActionButton label="common.delete" action={deleteVocabularyAction} data={{ id: value(word, "id") }} confirmMessage="common.deleteConfirm" secondary />
              {role === "tutor" && (
                <details className="private-note-editor">
                  <summary>{t("vocabulary.edit")}</summary>
                  <DataForm action={updateVocabularyAction} students={[]} hiddenFields={{ id: value(word, "id") }} buttonLabel="common.save" initialValues={{ term: value(word, "term"), translation: value(word, "translation"), example: value(word, "example"), category: value(word, "category") }} fields={[
                    { name: "term", label: "field.term", required: true },
                    { name: "translation", label: "field.translation" },
                    { name: "example", label: "field.example", type: "textarea" },
                    { name: "category", label: "field.category" },
                  ]} />
                </details>
              )}
            </article>
          );
        })}
      </div> : <EmptyState title="vocabulary.empty" description="vocabulary.emptyHint" />}
      <p className="module-help">{t("vocabulary.aiNote")}</p>
    </section>
  );
}

type PaymentBalance = { student_id: string; full_name: string; paid_lessons: number | null; used_lessons: number; remaining: number | null; currency: string; lesson_price?: number | null; paid_total?: number; money_remainder?: number };


function AnnouncementsModule({ records, students }: { records: Row[]; students: StudentOption[] }) {
  const { t } = useI18n();
  const router = useRouter();
  const [audience, setAudience] = useState("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const nameById = new Map(students.map((student) => [student.id, student.full_name]));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fd = new FormData(form);
    fd.set("student_ids", selected.join(","));
    const res = await createAnnouncementAction(fd);
    if (res.ok) {
      setMessage(res.message ?? "");
      setError("");
      form.reset();
      setSelected([]);
      setAudience("all");
      router.refresh();
    } else {
      setError(res.error);
    }
  }

  function toggle(id: string) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]));
  }

  return (
    <div className="module-stack">
      <form className="module-form" onSubmit={submit}>
        <label>
          <span>{t("field.title")}</span>
          <input name="title" required maxLength={200} />
        </label>
        <label>
          <span>{t("announcements.body")}</span>
          <textarea name="body" required maxLength={5000} rows={4} />
        </label>
        <label>
          <span>{t("announcements.audience")}</span>
          <select name="audience_type" value={audience} onChange={(event) => setAudience(event.target.value)}>
            <option value="all">{t("announcements.allStudents")}</option>
            <option value="specific">{t("announcements.selectedStudents")}</option>
          </select>
        </label>
        {audience === "specific" && (
          <fieldset className="announcement-recipients">
            {students.map((student) => (
              <label key={student.id} className="checkbox-row">
                <input type="checkbox" checked={selected.includes(student.id)} onChange={() => toggle(student.id)} />
                <span>{student.full_name}</span>
              </label>
            ))}
          </fieldset>
        )}
        <div className="form-grid">
          <label>
            <span>{t("announcements.validFrom")}</span>
            <input type="datetime-local" name="valid_from" />
          </label>
          <label>
            <span>{t("announcements.validUntil")}</span>
            <input type="datetime-local" name="valid_until" />
          </label>
        </div>
        <button type="submit" className="primary-button">{t("announcements.send")}</button>
        {message && <p className="form-success" role="status">{message}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </form>

      <div className="record-list">
        {records.length === 0 && <p className="empty-note">{t("announcements.empty")}</p>}
        {records.map((item) => {
          const ids = Array.isArray(item.audience_student_ids) ? (item.audience_student_ids as unknown[]).map(String) : [];
          return (
            <article key={String(item.id)} className="record-card announcement-sent">
              <header>
                <strong>{value(item, "title")}</strong>
                <small>{String(value(item, "created_at")).slice(0, 10)}</small>
              </header>
              <p>{value(item, "body")}</p>
              <p className="muted">
                {t("announcements.sentTo")}: {ids.length ? ids.map((sid) => nameById.get(sid) ?? sid).join(", ") : "—"}
              </p>
              {(value(item, "valid_from") || value(item, "valid_until")) && (
                <p className="muted">
                  {value(item, "valid_from") ? String(value(item, "valid_from")).slice(0, 10) : ""} — {value(item, "valid_until") ? String(value(item, "valid_until")).slice(0, 10) : ""}
                </p>
              )}
              <ActionButton label="announcements.delete" action={deleteAnnouncementAction} data={{ id: String(item.id) }} secondary />
            </article>
          );
        })}
      </div>
    </div>
  );
}

export function PaymentDetailsList({ details }: { details: Row[] }) {
  const { t } = useLocalizedText();
  if (!details.length) {
    return null;
  }
  const text = (item: Record<string, unknown>, key: string) =>
    typeof item[key] === "string" ? String(item[key]).trim() : "";
  return (
    <div className="payment-details-list">
      <strong>{t("paymentDetails.title")}</strong>
      {details.map((detail, index) => {
        const item = detail as Record<string, unknown>;
        const link = text(item, "banka_link");
        const purpose = text(item, "purpose") || text(item, "instructions");
        return (
          <div className="payment-detail" key={index}>
            {text(item, "label") && <strong>{text(item, "label")}</strong>}
            {text(item, "recipient") && <span>{t("paymentDetails.recipient")}: {text(item, "recipient")}</span>}
            {text(item, "bank") && <span>{t("paymentDetails.bank")}: {text(item, "bank")}</span>}
            {text(item, "card_number") && <span>{t("paymentDetails.cardNumber")}: {text(item, "card_number")}</span>}
            {text(item, "iban") && <span>{t("paymentDetails.iban")}: {text(item, "iban")}</span>}
            {/^https?:\/\//i.test(link) && (
              <a className="text-link" href={link} target="_blank" rel="noreferrer">{t("paymentDetails.openLink")}</a>
            )}
            {purpose && <span>{t("paymentDetails.purpose")}: {purpose}</span>}
          </div>
        );
      })}
    </div>
  );
}

function PaymentsModule({
  role,
  records,
  students,
  balances = [],
  paymentDetails = [],
  ledgerEntries = [],
  ledgerCurrency = "UAH",
  ledgerEnabled = false,
}: {
  role: WorkspaceRole;
  records: Row[];
  students: StudentOption[];
  balances?: PaymentBalance[];
  paymentDetails?: Row[];
  ledgerEntries?: LedgerEntry[];
  ledgerCurrency?: string;
  ledgerEnabled?: boolean;
}) {
  const { locale, t, date } = useLocalizedText();
  const ledgerStudents = role === "tutor"
    ? students
    : students.filter((student) => student.id === balances[0]?.student_id);
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const monthlyMap = new Map<string, { id: string; name: string; currency: string; total: number }>();
  for (const record of records) {
    if (String(record.status ?? "") !== "confirmed" || record.record_type !== "payment") continue;
    const created = String(record.created_at ?? "");
    if (!created.startsWith(month)) continue;
    const st = record.students as { id?: string; full_name?: string } | null | undefined;
    const sid = st?.id ?? String(record.student_id ?? "");
    const cur = String(record.currency ?? "");
    const key = `${sid}|${cur}`;
    const prev = monthlyMap.get(key) ?? { id: sid, name: st?.full_name ?? "", currency: cur, total: 0 };
    prev.total += Number(record.amount ?? 0);
    monthlyMap.set(key, prev);
  }
  const monthlyGroups = [...monthlyMap.values()].sort((a, b) => b.total - a.total);
  const monthlyTotals = [...new Set(monthlyGroups.map((g) => g.currency))].map((cur) => formatCurrency(locale, monthlyGroups.filter((g) => g.currency === cur).reduce((sum, g) => sum + g.total, 0), cur)).join(" · ");
  return (
    <div className="module-layout finance-layout">
      <div className="module-main finance-main">
        <section className="panel">
          <div className="panel-heading"><div><h2>{t("payments.history")}</h2><p>{t("payments.help")}</p></div></div>
          {balances.length > 0 ? (
            <div className="finance-balances">
              <h3 className="subsection-title">{t("payments.balanceTitle")}</h3>
              <div className="finance-balance-grid">
                {balances.map((balance) => (
                  <article className="finance-balance-card" key={balance.student_id}>
                    <div className="finance-balance-head">
                      <strong>{role === "tutor" ? <Link href={`/dashboard/students/${balance.student_id}`}>{balance.full_name || t("common.student")}</Link> : (balance.full_name || t("common.student"))}</strong>
                      <span className="pill">{t("payments.remainingLessons")}: {balance.remaining ?? "—"}</span>
                    </div>
                    <dl className="finance-balance-stats">
                      <div><dt>{t("finance.balance")}</dt><dd>{formatCurrency(locale, Number(balance.paid_total ?? 0), balance.currency)}</dd></div>
                      <div><dt>{t("payments.pricePerLesson")}</dt><dd>{balance.lesson_price != null ? formatCurrency(locale, balance.lesson_price, balance.currency) : "—"}</dd></div>
                      <div><dt>{t("payments.paidLessons")}</dt><dd>{balance.paid_lessons ?? "—"}</dd></div>
                      <div><dt>{t("payments.usedLessons")}</dt><dd>{balance.used_lessons}</dd></div>
                    </dl>
                    {role === "tutor" && (
                      <div className="finance-balance-actions">
                        <ActionButton label="payments.remind" action={sendPaymentReminderAction} data={{ student_id: balance.student_id }} secondary />
                      </div>
                    )}
                  </article>
                ))}
              </div>
              {balances.some((balance) => balance.paid_lessons === null) && <small className="module-help">{t("payments.noPrice")}</small>}
            </div>
          ) : role === "tutor" ? (
            <p className="module-help">{t("finance.noBalances")}</p>
          ) : null}
          {role !== "tutor" && balances[0] && (
            <PayNow price={balances[0].lesson_price ?? null} currency={balances[0].currency} remaining={balances[0].remaining} />
          )}
          <div className="finance-history">
            {records.length ? <div className="record-list">
              {records.map((payment) => {
                const student = payment.students as { full_name?: string } | null;
                const receiptUrl = typeof payment.receipt_url === "string" ? payment.receipt_url : "";
                return (
                  <article className="record-card" key={`${String(payment.record_type)}:${value(payment, "id")}`}>
                    <PaymentIcon />
                    <div className="record-main">
                      <strong>{formatCurrency(locale, Number(value(payment, "amount")), value(payment, "currency") || "UAH")}</strong>
                      <small>
                        {role === "tutor" ? student?.full_name ?? t("common.student") : date(value(payment, "created_at"), false)}
                        {value(payment, "description") ? ` · ${value(payment, "description")}` : ""}
                        {payment.record_type === "confirmation" ? ` · ${t("payments.reportPayment")}` : ""}
                      </small>
                    </div>
                    <StatusTag text={value(payment, "status")} />
                    {receiptUrl && (
                      <a className="secondary-button compact-button" href={receiptUrl} target="_blank" rel="noreferrer">{t("ledger.receipt")}</a>
                    )}
                    {role === "tutor" && payment.record_type === "payment" && value(payment, "status") === "confirmed" && (
                      <RefundButton paymentId={value(payment, "id")} />
                    )}
                    {role === "tutor" && payment.record_type === "payment" && (
                      <ActionButton label="common.delete" action={deletePaymentAction} data={{ id: value(payment, "id") }} confirmMessage="common.deleteConfirm" secondary />
                    )}
                    {role === "tutor" && payment.record_type === "confirmation" && value(payment, "status") === "pending" && (
                      <div className="button-row">
                        <ActionButton label="common.confirm" action={reviewPaymentConfirmationAction} data={{ id: value(payment, "id"), decision: "confirmed" }} />
                        <ActionButton label="common.reject" action={reviewPaymentConfirmationAction} data={{ id: value(payment, "id"), decision: "rejected" }} secondary />
                      </div>
                    )}
                  </article>
                );
              })}
            </div> : <EmptyState title="payments.empty" description="payments.emptyHint" />}
          </div>
        </section>
        {role === "tutor" && (
          <section className="panel finance-income">
            <div className="panel-heading">
              <div><h2>{t("payments.monthlyIncome")}</h2></div>
              <input type="month" aria-label={t("payments.monthlyIncome")} value={month} onChange={(event) => setMonth(event.target.value)} />
            </div>
            {monthlyGroups.length ? (
              <>
                <div className="record-list">
                  {monthlyGroups.map((group) => (
                    <article className="rich-card" key={`${group.id}|${group.currency}`}>
                      <div className="rich-card-main">
                        <strong>{group.id ? <Link href={`/dashboard/students/${group.id}`}>{group.name}</Link> : group.name}</strong>
                      </div>
                      <span className="pill">{formatCurrency(locale, group.total, group.currency)}</span>
                    </article>
                  ))}
                </div>
                <p><strong>{t("payments.monthlyTotal")}:</strong> {monthlyTotals}</p>
              </>
            ) : (
              <div className="empty-state"><strong>{t("payments.noRecords")}</strong></div>
            )}
          </section>
        )}
        {ledgerEnabled && (
          <section className="panel finance-ledger">
            <LedgerPanel role={role} entries={ledgerEntries} students={ledgerStudents} balances={balances} currency={ledgerCurrency} />
          </section>
        )}
      </div>
      <section className="panel module-aside finance-aside">
        <h2>{t(role === "tutor" ? "payments.addPayment" : "payments.reportPayment")}</h2>
        {role === "tutor" ? (
          <DataForm action={createPaymentAction} students={students} buttonLabel="payments.savePayment" fields={[
            { name: "student_id", label: "field.student", required: true },
            { name: "amount", label: "field.amount", type: "number", min: 0.01, step: 0.01, required: true },
            { name: "currency", label: "field.currency", type: "select", options: currencyOptions },
            { name: "description", label: "field.comment" },
          ]} />
        ) : (
          <DataForm action={submitPaymentConfirmationAction} students={[]} buttonLabel="payments.submitConfirmation" fields={[
            { name: "amount", label: "field.amount", type: "number", min: 0.01, step: 0.01, required: true },
            { name: "details", label: "field.details", type: "textarea" },
            { name: "receipt", label: "field.receipt", type: "file", accept: "image/jpeg,image/png,image/webp,application/pdf" },
          ]} />
        )}
        <PaymentDetailsList details={paymentDetails} />
      </section>
    </div>
  );
}

function PaymentIcon() {
  return (
    <span className="record-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M5 4.5h14v15l-2.3-1.6-2.35 1.6L12 17.9l-2.35 1.6-2.3-1.6L5 19.5v-15Z" />
        <path d="M8.5 9h7M8.5 12.5h7" />
      </svg>
    </span>
  );
}

function LibraryItemIcon({ folder }: { folder: boolean }) {
  return (
    <span className="record-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        {folder ? (
          <path d="M3.75 7.5h6l1.8 2h8.7v8.25a1.5 1.5 0 0 1-1.5 1.5h-13.5a1.5 1.5 0 0 1-1.5-1.5V7.5Z" />
        ) : (
          <>
            <path d="M7.5 3.75h6l4.75 4.75v11.75H7.5a1.5 1.5 0 0 1-1.5-1.5V5.25a1.5 1.5 0 0 1 1.5-1.5Z" />
            <path d="M13.5 3.75V9h4.75M9 13h6M9 16.5h6" />
          </>
        )}
      </svg>
    </span>
  );
}

function LibraryModule({
  role,
  records,
  students,
}: {
  role: WorkspaceRole;
  records: Row[];
  students: StudentOption[];
}) {
  const { t } = useLocalizedText();
  const folderOptions = records.filter((item) => value(item, "item_type") === "folder")
    .map((folder) => ({ value: value(folder, "id"), label: value(folder, "title") }));
  return (
    <div className="module-layout">
      <section className="panel module-main">
        <div className="panel-heading"><div><h2>{t(role === "tutor" ? "library.workspace" : "library.forMe")}</h2><p>{t("library.storageHelp")}</p></div></div>
        {records.length ? <div className="record-list">
          {records.map((item) => {
            const student = item.students as { full_name?: string } | null;
            return (
              <article className="record-card library-card" key={value(item, "id")}>
                <LibraryItemIcon folder={value(item, "item_type") === "folder"} />
                <div className="record-main">
                  <strong>{value(item, "title")}</strong>
                  <small>{value(item, "mime_type") || t("library.folder")} {student ? `· ${student.full_name}` : ""}</small>
                </div>
                {value(item, "signed_url") && <a className="text-link" href={value(item, "signed_url")} target="_blank" rel="noreferrer">{t("library.openFile")}</a>}
                {role === "tutor" && (
                  <ActionButton label="common.delete" action={deleteLibraryItemAction} data={{ id: value(item, "id") }} confirmMessage="common.deleteConfirm" secondary />
                )}
                {role === "tutor" && value(item, "item_type") === "file" && (
                  <DataForm action={assignLibraryItemAction} students={students} buttonLabel="library.assign" className="inline-form" fields={[
                    { name: "student_id", label: "field.student", required: true },
                  ]} hiddenFields={{ item_id: value(item, "id") }} />
                )}
              </article>
            );
          })}
        </div> : <EmptyState title="library.empty" description="library.emptyHint" />}
      </section>
      {role === "tutor" && (
        <section className="panel module-aside">
          <h2>{t("library.upload")}</h2>
          <DataForm action={uploadLibraryFileAction} students={[]} buttonLabel="library.uploadButton" fields={[
            { name: "title", label: "field.material" },
            ...(folderOptions.length ? [{ name: "parent_id", label: "field.parentFolder", type: "select" as const, options: folderOptions }] : []),
            { name: "file", label: "field.file", type: "file", required: true, accept: ".pdf,.docx,.jpg,.jpeg,.png,.webp,.mp3,.m4a,.wav" },
          ]} />
          <p className="module-help">{t("library.fileHelp")}</p>
          <h3 className="subsection-title">{t("library.newFolder")}</h3>
          <DataForm action={createLibraryFolderAction} students={[]} buttonLabel="library.createFolder" fields={[
            { name: "title", label: "field.folderName", required: true },
            ...(folderOptions.length ? [{ name: "parent_id", label: "field.parentFolder", type: "select" as const, options: folderOptions }] : []),
          ]} />
        </section>
      )}
    </div>
  );
}

function ReportsModule({
  role,
  records,
  students,
}: {
  role: WorkspaceRole;
  records: Row[];
  students: StudentOption[];
}) {
  const { t, date } = useLocalizedText();
  return (
    <div className="module-layout">
      <section className="panel module-main">
        <div className="panel-heading"><div><h2>{t(role === "tutor" ? "reports.progress" : "reports.myReports")}</h2><p>{t("reports.help")}</p></div></div>
        {records.length ? <div className="record-list">
          {records.map((report) => {
            const student = report.students as { full_name?: string } | null;
            return (
              <article className="record-card record-card-stacked" key={value(report, "id")}>
                <div className="record-main"><strong>{value(report, "title")}</strong><small>{student?.full_name ?? date(value(report, "report_month"), false)}</small><p>{value(report, "body")}</p></div>
                <StatusTag text={value(report, "status")} />
                {role === "tutor" && value(report, "status") === "draft" && <ActionButton label="reports.publish" action={async (data) => publishMonthlyReportAction(valueRecord(data, "report_id"))} data={{ report_id: value(report, "id") }} />}
              </article>
            );
          })}
        </div> : <EmptyState title="reports.empty" description={role === "tutor" ? "reports.tutorEmptyHint" : "reports.studentEmptyHint"} />}
      </section>
      {role === "tutor" && (
        <section className="panel module-aside">
          <h2>{t("reports.newDraft")}</h2>
          <DataForm action={createMonthlyReportAction} students={students} buttonLabel="reports.saveDraft" fields={[
            { name: "student_id", label: "field.student", required: true },
            { name: "report_month", label: "field.reportMonth", type: "month", required: true },
            { name: "title", label: "field.reportTitle", required: true },
            { name: "body", label: "field.reportBody", type: "textarea", required: true },
          ]} />
        </section>
      )}
    </div>
  );
}

function MessagesModule({
  records,
  students,
  role,
  conversations = [],
}: {
  records: Row[];
  students: StudentOption[];
  role: WorkspaceRole;
  conversations?: Row[];
}) {
  const { t, date, locale } = useLocalizedText();
  const router = useRouter();
  const [selected, setSelected] = useState("");
  const [chatOpen, setChatOpen] = useState(false);
  const threadRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 25000);
    return () => clearInterval(timer);
  }, [router]);

  const markedRef = useRef("");
  useEffect(() => {
    if (!selected) return;
    const unread = records.some((m) => value(m, "sender_id") === selected && value(m, "recipient_id") === value(records[0] ?? {}, "current_user_id") && !value(m, "read_at"));
    const key = `${selected}:${unread}`;
    if (!unread || markedRef.current === key) return;
    markedRef.current = key;
    const fd = new FormData();
    fd.set("other_id", selected);
    void markConversationReadAction(fd).then((res) => { if (res.ok) router.refresh(); });
  }, [selected, records, router]);

  const currentUserId = records.length ? value(records[0], "current_user_id") : "";
  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [selected, records.length]);
  type Party = { authId: string; studentId: string; name: string };
  const parties: Party[] = [];
  if (role === "tutor") {
    for (const student of conversations) {
      const authId = value(student, "auth_user_id");
      if (authId) {
        parties.push({ authId, studentId: value(student, "id"), name: value(student, "full_name") || t("common.student") });
      }
    }
    for (const message of records) {
      const other = value(message, "sender_id") === currentUserId ? value(message, "recipient_id") : value(message, "sender_id");
      if (other && !parties.some((party) => party.authId === other)) {
        parties.push({ authId: other, studentId: "", name: t("messages.participant") });
      }
    }
  } else {
    const other = records.map((message) => value(message, "sender_id") === currentUserId ? value(message, "recipient_id") : value(message, "sender_id")).find(Boolean);
    if (other) {
      parties.push({ authId: other, studentId: "", name: t("messages.tutor") });
    }
  }

  const active = parties.find((party) => party.authId === selected) ?? parties[0];
  const thread = active
    ? records.filter((message) => (value(message, "sender_id") === active.authId && value(message, "recipient_id") === currentUserId) || (value(message, "sender_id") === currentUserId && value(message, "recipient_id") === active.authId))
    : [];
  const unreadFor = (party: Party) => records.filter((message) => value(message, "sender_id") === party.authId && value(message, "recipient_id") === currentUserId && !value(message, "read_at")).length;

  if (!parties.length) {
    return <EmptyState title="messages.empty" description="messages.emptyHint" />;
  }

  let lastDay = "";
  return (
    <div className={`module-layout chat-layout${chatOpen ? " chat-open" : ""}`}>
      <section className="panel chat-dialogs-panel">
        <div className="panel-heading"><div><h2>{t("module.messages.title")}</h2><p>{t("messages.private")}</p></div></div>
        <div className="chat-dialog-list">
          {parties.map((party) => {
            const partyThread = records.filter((message) => (value(message, "sender_id") === party.authId && value(message, "recipient_id") === currentUserId) || (value(message, "sender_id") === currentUserId && value(message, "recipient_id") === party.authId));
            const last = partyThread[partyThread.length - 1];
            const unread = unreadFor(party);
            return (
              <button type="button" key={party.authId} className={`chat-dialog-item${active?.authId === party.authId ? " is-active" : ""}`} onClick={() => { setSelected(party.authId); setChatOpen(true); }}>
                <span className="avatar small">{party.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
                <span className="chat-dialog-main">
                  <strong>{party.name}{role === "tutor" && party.studentId ? <> · <Link href={`/dashboard/students/${party.studentId}`} onClick={(event) => event.stopPropagation()}>{t("student.openProfile")}</Link></> : null}</strong>
                  <small>{last ? value(last, "body").slice(0, 80) : t("messages.noMessagesYet")}</small>
                </span>
                <span className="chat-dialog-meta">
                  {last && <small>{date(value(last, "created_at"))}</small>}
                  {unread > 0 && <span className="unread-badge">{unread}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </section>
      <section className="panel chat-panel module-main">
        <div className="panel-heading chat-heading">
          <button type="button" className="ghost-button chat-back" onClick={() => setChatOpen(false)}>← {t("messages.back")}</button>
          <div><h2>{active?.name}</h2><p>{t("messages.private")}</p></div>
        </div>
        <div className="chat-thread" ref={threadRef}>
          {thread.length ? thread.map((message) => {
            const day = value(message, "created_at").slice(0, 10);
            const showDay = day !== lastDay;
            lastDay = day;
            const own = value(message, "sender_id") === currentUserId;
            return (
              <div key={value(message, "id")}>
                {showDay && <div className="chat-date-separator">{formatLocaleDate(locale, new Date(`${day}T12:00:00`), { dateStyle: "medium" })}</div>}
                <article className={`chat-bubble${own ? " own" : " other"}`}>
                  <small className="chat-author">{own ? t("messages.you") : active?.name} · {date(value(message, "created_at"))}{value(message, "read_at") && own ? ` · ${t("messages.read")}` : ""}</small>
                  {value(message, "subject") && <strong>{value(message, "subject")}</strong>}
                  <p>{value(message, "body")}</p>
                </article>
              </div>
            );
          }) : <p className="module-help">{t("messages.noMessagesYet")}</p>}
        </div>
        {role === "tutor" && active && !active.studentId ? (
          <p className="module-help">{t("messages.internalOnly")}</p>
        ) : (
          <DataForm
            key={active?.authId ?? "none"}
            action={sendMessageAction}
            students={students}
            hiddenFields={role === "tutor" ? { student_id: active?.studentId ?? "" } : { other_id: active?.authId ?? "" }}
            buttonLabel="common.send"
            className="chat-send-form"
            enterToSubmit
            fields={[
              { name: "body", label: "field.message", type: "textarea", required: true },
            ]}
          />
        )}
      </section>
    </div>
  );
}

function notificationHref(row: Row): string {
  const signal = `${value(row, "kind")} ${value(row, "translation_key")}`.toLowerCase();
  if (signal.includes("booking") || signal.includes("lesson.request") || signal.includes("cancellation")) return "/dashboard/bookings";
  if (signal.includes("homework")) return "/dashboard/homework";
  if (signal.includes("payment")) return "/dashboard/payments";
  if (signal.includes("message")) return "/dashboard/messages";
  if (signal.includes("announce")) return "/dashboard";
  return "/dashboard/notifications";
}

function NotificationsModule({ records }: { records: Row[] }) {
  const { t, locale, date } = useLocalizedText();
  const router = useRouter();
  return (
    <section className="panel">
      <div className="panel-heading"><div><h2>{t("notifications.latest")}</h2><p>{t("notifications.help")}</p></div></div>
      {records.length ? <div className="record-list">
        {records.map((notification) => (
          <article className={`notification-card${value(notification, "read_at") ? " is-read" : ""}`} key={value(notification, "id")}>
            <span className="notification-dot" />
            <div className="record-main">
              <a
                href={notificationHref(notification)}
                className="notification-link"
                onClick={() => {
                  if (!value(notification, "read_at")) {
                    void markNotificationReadAction(value(notification, "id")).then((res) => { if (res.ok) router.refresh(); });
                  }
                }}
              >
                <strong>{notificationText(locale, notification, "title")}</strong>
                <p>{notificationText(locale, notification, "body")}</p>
                <small>{date(value(notification, "created_at"))}</small>
              </a>
            </div>
            {!value(notification, "read_at") && (
              <ActionButton
                label="notifications.markRead"
                action={async () => markNotificationReadAction(value(notification, "id"))}
                data={{}}
                secondary
              />
            )}
          </article>
        ))}
      </div> : <EmptyState title="notifications.empty" description="notifications.emptyHint" />}
    </section>
  );
}

function notificationText(locale: ReturnType<typeof useI18n>["locale"], row: Row, part: "title" | "body") {
  const rawKey = value(row, "translation_key");
  const key = rawKey && rawKey !== "notification.general"
    ? `${rawKey}.${part}`
    : part === "title" ? "notification.general" : "notification.general.body";
  const rawParams = row.translation_params;
  const params: Record<string, string | number> = {};
  if (rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)) {
    for (const [name, param] of Object.entries(rawParams)) {
      if (typeof param === "string" || typeof param === "number") {
        params[name] = param;
      }
    }
  }
  if (typeof params.status === "string") {
    params.status = translateStatus(locale, params.status);
  }
  const translated = translate(locale, key, params);
  return translated === key ? translate(locale, "notification.general.body") : translated;
}

function SettingsModule({
  telegram = null,
  paymentDetails = [],
  settings,
  availability,
  googleConnection,
  googleStatus,
  paymentTemplate = "",
  icalStatus = null,
  publicCalendarId = "",
}: {
  telegram?: { configured: boolean; linked: boolean; enabled: boolean; pendingCode: string } | null;
  paymentDetails?: Row[];
  settings: Row | null;
  availability: Row[];
  googleConnection: GoogleCalendarConnection | null;
  googleStatus?: string;
  paymentTemplate?: string;
  icalStatus?: Row | null;
  publicCalendarId?: string;
}) {
  const { locale, t, date } = useLocalizedText();
  return (
    <div className="settings-grid">
      <section className="panel">
        <h2>{t("settings.lessonTerms")}</h2>
        <DataForm
          action={saveWorkspaceSettingsAction}
          students={[]}
          buttonLabel="common.save"
          initialValues={{
            lesson_minutes: value(settings ?? {}, "lesson_minutes") || "60",
            price_per_lesson: value(settings ?? {}, "price_per_lesson") || "0",
            currency: normalizeCurrency(value(settings ?? {}, "currency")),
            ai_enabled: value(settings ?? {}, "ai_enabled") === "Да" ? "true" : "false",
          }}
          fields={[
            { name: "lesson_minutes", label: "field.duration", type: "number", min: 15, max: 240, required: true },
            { name: "price_per_lesson", label: "field.price", type: "number", min: 0, step: 0.01, required: true },
            { name: "currency", label: "field.currency", type: "select", required: true, options: currencyOptions },
            { name: "ai_enabled", label: "field.allowAI", type: "checkbox" },
          ]}
        />
        <div className="settings-current">{t("settings.current", {
          minutes: formatNumber(locale, Number(value(settings ?? {}, "lesson_minutes") || "60")),
          price: formatCurrency(
            locale,
            Number(value(settings ?? {}, "price_per_lesson") || "0"),
            normalizeCurrency(value(settings ?? {}, "currency")),
          ),
        })}</div>
      </section>
      <section className="panel">
        <h2>{t("settings.workingHours")}</h2>
        <DataForm action={saveAvailabilityAction} students={[]} buttonLabel="settings.addAvailability" fields={[
          { name: "weekday", label: "field.weekday", type: "select", required: true, options: weekdayOptions },
          { name: "starts_at", label: "field.startTime", type: "text", required: true, placeholder: "09:00" },
          { name: "ends_at", label: "field.endTime", type: "text", required: true, placeholder: "17:00" },
          { name: "lesson_minutes", label: "field.duration", type: "number", min: 15, max: 240, required: true },
        ]} />
        {availability.length > 0 && <div className="availability-list">{availability.map((item) => {
          const weekday = weekdayOptions.find((option) => option.value === value(item, "weekday"))?.label ?? value(item, "weekday");
          return <span key={value(item, "id")}>{t(weekday)}: {value(item, "starts_at").slice(0, 5)}–{value(item, "ends_at").slice(0, 5)} · {t("common.minutes", { count: value(item, "lesson_minutes") })}</span>;
        })}</div>}
      </section>
      <section className="panel">
        <h2>{t("settings.paymentReminder")}</h2>
        <p className="module-help">{t("settings.paymentReminderHelp")}</p>
        <DataForm action={savePaymentReminderTemplateAction} students={[]} buttonLabel="common.save" initialValues={{ body: paymentTemplate }} fields={[
          { name: "body", label: "settings.paymentReminder", type: "textarea", required: true },
        ]} />
      </section>
      <section className="panel">
        <h2>{t("gcal.publicTitle")}</h2>
        <p>{t("gcal.publicHelp")}</p>
        <p><strong>{publicCalendarId ? t("gcal.connected") : t("gcal.notConnected")}</strong></p>
        <DataForm action={savePublicCalendarAction} students={[]} buttonLabel="common.save" initialValues={{ public_calendar_url: publicCalendarId }} fields={[
          { name: "public_calendar_url", label: "gcal.publicUrl", required: true, placeholder: "https://calendar.google.com/calendar/u/0?cid=..." },
        ]} />
        {publicCalendarId && <DataForm action={disconnectPublicCalendarAction} students={[]} buttonLabel="gcal.disconnect" fields={[]} />}
      </section>
      <section className="panel">
        <h2>{t("ical.title")}</h2>
        <p>{t("ical.help")}</p>
        <p>{t("ical.readOnly")}</p>
        <p><strong>{icalStatus && value(icalStatus, "status") === "connected" ? t("ical.statusConnected") : icalStatus ? t("ical.statusError") : t("ical.statusNone")}</strong>
        {icalStatus && value(icalStatus, "last_synced_at") ? ` · ${t("ical.lastSynced")}: ${date(value(icalStatus, "last_synced_at"))}` : ""}</p>
        <DataForm action={connectIcalAction} students={[]} buttonLabel="ical.connect" fields={[
          { name: "ical_url", label: "ical.url", required: true, placeholder: "https://calendar.google.com/calendar/ical/……/basic.ics" },
        ]} />
        <div className="inline-actions">
          <DataForm action={refreshIcalAction} students={[]} buttonLabel="ical.refresh" fields={[]} />
          <DataForm action={disconnectIcalAction} students={[]} buttonLabel="ical.disconnect" fields={[]} />
        </div>
      </section>
      <section className="panel">
        <h2>{t("paymentDetails.title")}</h2>
        <p className="module-help">{t("paymentDetails.help")}</p>
        <PaymentDetailsList details={paymentDetails} />
        {paymentDetails.map((detail, index) => (
          <ActionButton key={index} label="common.delete" action={deletePaymentDetailAction} data={{ detail_id: String(index) }} confirmMessage="common.deleteConfirm" secondary />
        ))}
        <DataForm action={savePaymentDetailsAction} students={[]} buttonLabel="paymentDetails.add" fields={[
          { name: "label", label: "paymentDetails.label", required: true },
          { name: "recipient", label: "paymentDetails.recipient" },
          { name: "bank", label: "paymentDetails.bank" },
          { name: "card_number", label: "paymentDetails.cardNumber" },
          { name: "iban", label: "paymentDetails.iban" },
          { name: "banka_link", label: "paymentDetails.bankaLink", placeholder: "https://send.monobank.ua/..." },
          { name: "purpose", label: "paymentDetails.purpose", type: "textarea" },
        ]} />
      </section>
      <section className="panel">
        <h2>{t("preply.title")}</h2>
        <p>{t("preply.help")}</p>
        <p><strong>{value(settings ?? {}, "preply_status") === "connected" ? t("preply.statusConnected") : value(settings ?? {}, "preply_status") ? t("preply.statusError") : t("preply.statusNone")}</strong>{value(settings ?? {}, "preply_last_synced_at") ? ` · ${t("ical.lastSynced")}: ${date(value(settings ?? {}, "preply_last_synced_at"))}` : ""}</p>
        <DataForm action={connectPreplyAction} students={[]} buttonLabel="preply.connect" fields={[
          { name: "preply_url", label: "preply.url", required: true, placeholder: "https://...ics" },
        ]} />
        <DataForm action={disconnectPreplyAction} students={[]} buttonLabel="preply.disconnect" fields={[]} />
      </section>
      <GoogleCalendarSettings connection={googleConnection} initialNotice={googleStatus} />
      {telegram ? <TelegramPanel configured={telegram.configured} linked={telegram.linked} enabled={telegram.enabled} pendingCode={telegram.pendingCode} /> : null}
      <section className="panel settings-integration">
        <h2>{t("settings.integrations")}</h2>
        <p>{t("settings.aiNote")}</p>
        <p>{t("settings.secretNote")}</p>
      </section>
    </div>
  );
}

function EmptyState({ title, description }: { title: string; description: string }) {
  const { t, tx } = useLocalizedText();
  const localizedTitle = t(title) === title ? tx(title) : t(title);
  const localizedDescription = t(description) === description ? tx(description) : t(description);
  return <div className="empty-state"><strong>{localizedTitle}</strong><p>{localizedDescription}</p></div>;
}

export function AttendanceCalendar({ records, lessonsPerWeek = null }: { records: Row[]; lessonsPerWeek?: number | null }) {
  const { locale, t } = useLocalizedText();
  const statuses = new Map<string, string>();
  for (const record of records) {
    const lesson = record.lessons as { starts_at?: string } | null;
    const rawDate = lesson?.starts_at ?? value(record, "marked_at");
    const timestamp = new Date(rawDate);
    if (!Number.isNaN(timestamp.getTime())) {
      statuses.set(timestamp.toISOString().slice(0, 10), value(record, "status"));
    }
  }

  const today = new Date();
  const dates = Array.from({ length: 35 }, (_, index) => {
    const date = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() - 34 + index));
    const key = date.toISOString().slice(0, 10);
    return { key, date, status: statuses.get(key) };
  });
  const weekStart = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  const attendedThisWeek = records.filter((record) => {
    if (value(record, "status") !== "attended") return false;
    const lesson = record.lessons as { starts_at?: string } | null;
    const stamp = new Date(lesson?.starts_at ?? value(record, "marked_at"));
    return stamp >= weekStart && stamp < weekEnd;
  }).length;
  const attendedCount = records.filter((record) => value(record, "status") === "attended").length;
  const missedCount = records.filter((record) => ["missed", "absent"].includes(value(record, "status"))).length;

  return (
    <section className="panel attendance-panel">
      <div className="panel-heading">
        <div><h2>{t("field.attendance")}</h2><p>{t("lesson.attendanceCalendar")}</p></div>
        <div className="attendance-totals"><span>{formatNumber(locale, attendedCount)} {t("lesson.attendedCount")}</span><span>{formatNumber(locale, missedCount)} {t("lesson.missedCount")}</span>{lessonsPerWeek ? <span>{t("attendance.weekProgress", { done: attendedThisWeek, total: lessonsPerWeek })}</span> : null}</div>
      </div>
      <div className="attendance-grid" role="img" aria-label={t("lesson.attendanceCalendar")}>
        {dates.map(({ key, date, status }) => (
          <span
            className={`attendance-square${status ? ` ${status}` : ""}${!status && date > today ? " future" : ""}`}
            title={`${formatLocaleDate(locale, date, { dateStyle: "medium" })}: ${translateStatus(locale, status ?? "")}`}
            key={key}
          />
        ))}
      </div>
      <div className="attendance-legend">
        <span><i className="attended" />{t("status.attended")}</span>
        <span><i className="missed" />{t("status.missed")}</span>
        <span><i className="cancelled_in_advance" />{t("status.cancelled_in_advance")}</span>
        <span><i className="rescheduled" />{t("status.rescheduled")}</span>
      </div>
    </section>
  );
}

function CopyCodeButton({ code }: { code: string }) {
  const { t } = useLocalizedText();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="secondary-button compact-button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(code);
          setCopied(true);
        } catch {
          setCopied(false);
        }
      }}
    >
      {copied ? t("profile.copied") : t("profile.copy")}
    </button>
  );
}

function ProfileModule({
  profile,
  settings,
  inviteCode,
}: {
  profile: Row | null;
  settings: Row | null;
  inviteCode: string;
}) {
  const { t } = useLocalizedText();
  const parts = value(profile ?? {}, "full_name").split(/\s+/).filter(Boolean);
  const firstName = parts[0] ?? "";
  const lastName = parts.slice(1).join(" ");
  const photoUrl = value(profile ?? {}, "photo_url");
  return (
    <div className="settings-grid">
      <section className="panel">
        <h2>{t("profile.photo")}</h2>
        {photoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="teacher-photo" src={photoUrl} alt={value(profile ?? {}, "full_name")} />
        ) : null}
        <DataForm action={uploadTeacherPhotoAction} students={[]} buttonLabel="common.save" fields={[
          { name: "photo", label: "profile.photo", type: "file", required: true, accept: "image/jpeg,image/png,image/webp" },
        ]} />
      </section>
      <section className="panel">
        <h2>{t("module.profile.title")}</h2>
        <DataForm
          action={saveTeacherProfileAction}
          students={[]}
          buttonLabel="common.save"
          initialValues={{
            first_name: firstName,
            last_name: lastName,
            email: value(profile ?? {}, "email"),
            bio: value(profile ?? {}, "bio"),
            teaching_languages: value(profile ?? {}, "teaching_languages"),
            specialization: value(profile ?? {}, "specialization"),
            student_levels: value(profile ?? {}, "student_levels"),
            default_price: value(settings ?? {}, "price_per_lesson") || "0",
            currency: normalizeCurrency(value(settings ?? {}, "currency")),
            lesson_minutes: value(settings ?? {}, "lesson_minutes"),
          }}
          fields={[
            { name: "first_name", label: "profile.firstName", required: true },
            { name: "last_name", label: "profile.lastName", required: true },
            { name: "email", label: "profile.email", type: "email" },
            { name: "bio", label: "profile.bio", type: "textarea" },
            { name: "teaching_languages", label: "profile.teachingLanguages" },
            { name: "specialization", label: "profile.specialization" },
            { name: "student_levels", label: "profile.studentLevels" },
            { name: "default_price", label: "profile.defaultPrice", type: "number", min: 0, step: 0.01, required: true },
            { name: "currency", label: "profile.currency", type: "select", required: true, options: currencyOptions },
            { name: "lesson_minutes", label: "field.lessonMinutes", type: "number", min: 15, max: 240, step: 5 },
          ]}
        />
        <p className="field-hint">{t("profile.emailHint")}</p>
      </section>
      <section className="panel invite-panel">
        <h2>{t("profile.inviteTitle")}</h2>
        <p>{t("profile.inviteTitleHint")}</p>
        <p className="eyebrow">{t("profile.inviteCode")}</p>
        <div className="invite-code-row">
          <code>{inviteCode || "—"}</code>
          {inviteCode ? <CopyCodeButton code={inviteCode} /> : null}
        </div>
        {inviteCode ? (
          <ActionButton
            label="profile.regenerate"
            action={generateTeacherInviteCodeAction}
            data={{}}
            confirmMessage="profile.regenerateConfirm"
            secondary
          />
        ) : (
          <ActionButton label="profile.generateCode" action={generateTeacherInviteCodeAction} data={{}} />
        )}
      </section>
    </div>
  );
}
