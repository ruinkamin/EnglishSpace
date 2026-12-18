import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  ActionButton,
  AttendanceCalendar,
  DataForm,
  PaymentDetailsList,
  VocabularyModule,
  levelOptions,
  perWeekOptions,
  type Row,
} from "@/components/module-page";
import {
  assignLibraryItemAction,
  deletePaymentAction,
  setMainBookAction,
  unassignLibraryItemAction,
  importLessonReportAction,
  updateStudentAction,
} from "@/app/actions/data";
import { getWorkspaceContext } from "@/lib/workspace";
import LessonInsights, { type InsightRow } from "@/components/lesson-insights";
import MonthlyProgress, { type MonthlyRow } from "@/components/monthly-progress";
import { aiConfigured } from "@/lib/ai-insights";
import { parseInsightReport, parseMonthlyContent } from "@/lib/insight-schema";
import { normalizeCurrency } from "@/lib/currency";
import { cookies } from "next/headers";
import { isLocale, translate, type Locale } from "@/lib/i18n/messages";

const TABS = ["overview", "lessons", "attendance", "vocabulary", "homework", "books", "payments", "ai", "progress", "notes"] as const;
type Tab = (typeof TABS)[number];


function currentTimestamp(): number {
  return Date.now();
}

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

export default async function StudentProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const [{ id }, { tab: rawTab }] = await Promise.all([params, searchParams]);
  const tab: Tab = (TABS as readonly string[]).includes(rawTab ?? "") ? (rawTab as Tab) : "overview";
  const cookieLocale = (await cookies()).get("english-space-locale")?.value;
  const locale: Locale = isLocale(cookieLocale) ? cookieLocale : "en";
  const t = (key: string) => translate(locale, key);
  const current = await getWorkspaceContext();
  if (!current) {
    redirect("/login");
  }
  if (current.role !== "tutor") {
    redirect("/dashboard");
  }
  const { supabase, workspaceId } = current;

  const baseColumns = "id, auth_user_id, student_code, full_name, email, english_level, learning_goals, ai_enabled, status, created_at";
  const columnAttempts = [
    `${baseColumns}, lesson_price, lesson_minutes, needs_setup, lessons_per_week, main_book_id, meeting_url`,
    `${baseColumns}, lesson_price, lesson_minutes, needs_setup, lessons_per_week, main_book_id`,
    `${baseColumns}, lesson_price, lesson_minutes, needs_setup, lessons_per_week`,
    `${baseColumns}, lesson_price, lesson_minutes, needs_setup`,
    baseColumns,
  ];
  let student: Record<string, unknown> | null = null;
  for (const columns of columnAttempts) {
    const attempt = await supabase.from("students")
      .select(columns)
      .eq("workspace_id", workspaceId).eq("id", id).maybeSingle();
    if (!attempt.error) {
      student = attempt.data as Record<string, unknown> | null;
      break;
    }
    console.error("student profile load attempt failed", columns.slice(0, 40), attempt.error.message);
  }
  if (!student) {
    notFound();
  }
  const meetResult = await supabase.from("students").select("meeting_url").eq("workspace_id", workspaceId).eq("id", id).maybeSingle();
  const meetingUrl = !meetResult.error && meetResult.data?.meeting_url ? String(meetResult.data.meeting_url) : text(student.meeting_url);
  const reportsResult = await supabase.from("lesson_reports").select("id, summary, transcript, speaking_stats, created_at, lesson_id").eq("workspace_id", workspaceId).eq("student_id", id).order("created_at", { ascending: false }).limit(20);
  const reports = reportsResult.error ? [] : reportsResult.data ?? [];

  const workspaceResult = await supabase.from("workspaces").select("*").eq("id", workspaceId).maybeSingle();
  const workspace = (workspaceResult.data ?? {}) as Record<string, unknown>;
  const currency = normalizeCurrency(workspace.currency);
  const workspacePrice = Number(workspace.default_lesson_price ?? workspace.default_price ?? workspace.lesson_price ?? 0) || 0;
  const studentPriceRaw = student.lesson_price;
  const price = typeof studentPriceRaw === "number" && studentPriceRaw > 0 ? studentPriceRaw : workspacePrice;

  const needsNote = await supabase.from("student_private_notes").select("body").eq("workspace_id", workspaceId).eq("student_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const privateNote = !needsNote.error ? text(needsNote.data?.body) : "";

  const paymentsResult = await supabase.from("payments")
    .select("id, amount, currency, status, description, created_at")
    .eq("workspace_id", workspaceId).eq("student_id", id).order("created_at", { ascending: false }).limit(100);
  const payments = paymentsResult.error ? [] : paymentsResult.data ?? [];
  const paidTotal = payments.filter((p) => p.status === "confirmed").reduce((sum, p) => sum + Number(p.amount ?? 0), 0);
  const paidLessons = price > 0 ? Math.floor(paidTotal / price) : null;

  const lessonsResult = await supabase.from("lessons")
    .select("id, starts_at, ends_at, topic, status, meeting_url")
    .eq("workspace_id", workspaceId).eq("student_id", id).order("starts_at", { ascending: false }).limit(100);
  const lessons = lessonsResult.error ? [] : lessonsResult.data ?? [];

  const attendanceResult = await supabase.from("attendance")
    .select("id, status, marked_at, lessons(starts_at)")
    .eq("workspace_id", workspaceId).eq("student_id", id).order("marked_at", { ascending: false }).limit(365);
  const attendance = attendanceResult.error ? [] : attendanceResult.data ?? [];
  const attendedCount = attendance.filter((row) => row.status === "attended").length;
  const remaining = paidLessons === null ? null : paidLessons - attendedCount;

  const vocabularyResult = await supabase.from("vocabulary")
    .select("id, student_id, term, translation, example, category, learned, students(id, full_name)")
    .eq("workspace_id", workspaceId).eq("student_id", id).order("term", { ascending: true }).limit(500);
  const vocabulary = vocabularyResult.error ? [] : vocabularyResult.data ?? [];

  const assignmentsResult = await supabase.from("library_assignments")
    .select("library_item_id").eq("workspace_id", workspaceId).eq("student_id", id);
  const assignedIds = !assignmentsResult.error ? (assignmentsResult.data ?? []).map((row) => String(row.library_item_id)) : [];

  const libraryResult = await supabase.from("library_items")
    .select("id, parent_id, title, item_type, storage_path, mime_type, file_size, created_at")
    .eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(200);
  const library = !libraryResult.error ? (libraryResult.data ?? []) : [];
  const assignedBooks = library.filter((item) => assignedIds.includes(String(item.id)));
  const mainBookId = text(student.main_book_id);
  const mainBook = library.find((item) => String(item.id) === mainBookId);

  let paymentDetails: Row[] = [];
  const settingsResult = await supabase.from("workspace_settings").select("payment_details").eq("workspace_id", workspaceId).maybeSingle();
  if (!settingsResult.error && Array.isArray(settingsResult.data?.payment_details)) {
    paymentDetails = settingsResult.data.payment_details as Row[];
  }

  const homeworkResult = await supabase.from("homework")
    .select("id, title, instructions, due_at, status, page_ref")
    .eq("workspace_id", workspaceId).eq("student_id", id).order("created_at", { ascending: false }).limit(100);
  let homework = homeworkResult.error ? [] : homeworkResult.data ?? [];
  if (homeworkResult.error) {
    const baseHomework = await supabase.from("homework")
      .select("id, title, instructions, due_at, status")
      .eq("workspace_id", workspaceId).eq("student_id", id).order("created_at", { ascending: false }).limit(100);
    homework = (baseHomework.error ? [] : baseHomework.data ?? []) as typeof homework;
  }

  const lessonsPerWeek = typeof student.lessons_per_week === "number" ? student.lessons_per_week : null;
  const initials = text(student.full_name).split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  const studentOption = [{ id, full_name: text(student.full_name) }];
  const nowMs = currentTimestamp();
  const stamp = (value: unknown) => text(value).slice(0, 16).replace("T", " ");
  const upcoming = lessons
    .filter((lesson) => lesson.status === "confirmed" && new Date(text(lesson.starts_at)).getTime() > nowMs)
    .sort((a, b) => new Date(text(a.starts_at)).getTime() - new Date(text(b.starts_at)).getTime())[0];
  const lastLesson = lessons.find((lesson) => new Date(text(lesson.starts_at)).getTime() <= nowMs);
  const latestHomework = homework[0];
  const recentWords = vocabulary.slice(0, 6);

  let aiInsights: InsightRow[] = [];
  let monthReports: MonthlyRow[] = [];
  if (tab === "ai") {
    const [insightsResult, sharesResult] = await Promise.all([
      supabase.from("lesson_insights").select("id, lesson_id, source, transcript, report, created_at")
        .eq("workspace_id", workspaceId).eq("student_id", id).order("created_at", { ascending: false }).limit(30),
      supabase.from("lesson_insight_shares").select("insight_id").eq("workspace_id", workspaceId).eq("student_id", id),
    ]);
    if (insightsResult.error && !/does not exist|schema cache/i.test(insightsResult.error.message)) throw insightsResult.error;
    const sharedIds = new Set((sharesResult.error ? [] : sharesResult.data ?? []).map((row) => text(row.insight_id)));
    aiInsights = (insightsResult.error ? [] : insightsResult.data ?? []).map((row) => ({
      id: text(row.id), lesson_id: text(row.lesson_id), source: text(row.source), transcript: text(row.transcript),
      created_at: text(row.created_at), shared: sharedIds.has(text(row.id)), report: parseInsightReport(row.report),
    }));
  }
  if (tab === "progress") {
    const reportsResult = await supabase.from("monthly_reports").select("*")
      .eq("workspace_id", workspaceId).eq("student_id", id).order("report_month", { ascending: false }).limit(24);
    if (reportsResult.error && !/does not exist|schema cache/i.test(reportsResult.error.message)) throw reportsResult.error;
    monthReports = (reportsResult.error ? [] : reportsResult.data ?? []).map((row) => ({
      id: text(row.id), month: text(row.report_month).slice(0, 7), title: text(row.title), status: text(row.status),
      content: parseMonthlyContent(row.content ?? { summary: text(row.body) }),
      teacher_comment: text(row.teacher_comment), updated_at: text(row.updated_at ?? row.created_at),
    }));
  }

  const nav = (key: Tab, labelKey: string) => (
    <Link key={key} href={`/dashboard/students/${id}?tab=${key}`} className={tab === key ? "profile-tab is-active" : "profile-tab"}>{t(labelKey)}</Link>
  );

  return (
    <div className="student-profile-page">
      <div className="profile-header panel">
        <span className="avatar large">{initials}</span>
        <div className="record-main">
          <h1>{text(student.full_name)}</h1>
          <span>{text(student.email) || text(student.student_code) || "—"}</span>
          <div className="profile-chips">
            <span className={`badge level-badge`}>{text(student.english_level) || "—"}</span>
            <span className={`badge status-${text(student.status) || "active"}`}>{text(student.status) || "—"}</span>
            {student.needs_setup ? <span className="badge status-pending">{t("student.needsSetup")}</span> : null}
          </div>
        </div>
        <div className="profile-header-meta">
          <div><small>{t("student.price")}</small><strong>{price > 0 ? `${price} ${currency}` : "—"}</strong></div>
          <div><small>{t("student.duration")}</small><strong>{student.lesson_minutes ? `${text(student.lesson_minutes)} ${t("common.min")}` : "—"}</strong></div>
          <div><small>{t("student.lessonsPerWeek")}</small><strong>{lessonsPerWeek ? String(lessonsPerWeek) : "—"}</strong></div>
          <div><small>{t("payments.remainingLessons")}</small><strong>{remaining ?? "—"}</strong></div>
          {meetingUrl ? (
            <a className="primary-button compact-button" href={meetingUrl} target="_blank" rel="noreferrer">{t("dashboard.joinMeet")}</a>
          ) : null}
        </div>
      </div>
      <nav className="profile-tabs">
        {TABS.map((key) => nav(key, `student.tab${key[0].toUpperCase()}${key.slice(1)}`))}
      </nav>

      {tab === "overview" && (
        <section className="panel">
          <div className="overview-grid">
            <div className="overview-item">
              <small>{t("student.nextLesson")}</small>
              <strong>{upcoming ? stamp(upcoming.starts_at) : "—"}</strong>
              {upcoming ? <span>{text(upcoming.topic) || t("common.englishLesson")}</span> : null}
            </div>
            <div className="overview-item">
              <small>{t("student.lastLesson")}</small>
              <strong>{lastLesson ? stamp(lastLesson.starts_at) : "—"}</strong>
              {lastLesson ? <span>{text(lastLesson.topic) || t("common.englishLesson")}</span> : null}
            </div>
            <div className="overview-item">
              <small>{t("student.lastHomework")}</small>
              <strong>{latestHomework ? text(latestHomework.title) : "—"}</strong>
              {latestHomework ? <span>{text(latestHomework.status)}</span> : null}
            </div>
            <div className="overview-item">
              <small>{t("student.recentWords")}</small>
              <strong>{recentWords.length ? recentWords.map((word) => text(word.term)).join(", ") : "—"}</strong>
            </div>
          </div>
          <p><Link className="text-link" href={`/dashboard/students/${id}?tab=lessons`}>{t("student.openHistory")}</Link></p>
          <dl className="profile-facts">
            <div><dt>{t("student.level")}</dt><dd>{text(student.english_level)}</dd></div>
            <div><dt>{t("student.price")}</dt><dd>{price > 0 ? `${price} ${currency}` : "—"}</dd></div>
            <div><dt>{t("student.duration")}</dt><dd>{student.lesson_minutes ? `${text(student.lesson_minutes)} min` : "—"}</dd></div>
            <div><dt>{t("student.lessonsPerWeek")}</dt><dd>{lessonsPerWeek ? perWeekOptions.find((o) => o.value === String(lessonsPerWeek))?.label ?? String(lessonsPerWeek) : t("student.perWeekCustom")}</dd></div>
            <div><dt>{t("student.mainBook")}</dt><dd>{mainBook ? text(mainBook.title) : "—"}</dd></div>
            <div><dt>{t("payments.paidLessons")}</dt><dd>{paidLessons ?? "—"}</dd></div>
            <div><dt>{t("payments.usedLessons")}</dt><dd>{attendedCount}</dd></div>
            <div><dt>{t("payments.remainingLessons")}</dt><dd>{remaining ?? "—"}</dd></div>
          </dl>
          <h2>{t("student.editProfile")}</h2>
          <DataForm
            action={updateStudentAction}
            students={[]}
            hiddenFields={{ student_id: id }}
            buttonLabel="common.save"
            initialValues={{
              full_name: text(student.full_name),
              email: text(student.email),
              english_level: text(student.english_level) || "A1",
              learning_goals: text(student.learning_goals),
              private_notes: privateNote,
              lesson_price: typeof student.lesson_price === "number" ? String(student.lesson_price) : "",
              lesson_minutes: typeof student.lesson_minutes === "number" ? String(student.lesson_minutes) : "",
              lessons_per_week: lessonsPerWeek ? String(lessonsPerWeek) : "",
              meeting_url: meetingUrl,
            }}
            fields={[
              { name: "full_name", label: "field.fullName", required: true },
              { name: "email", label: "field.email", type: "email" },
              { name: "english_level", label: "field.level", type: "select", required: true, options: levelOptions },
              { name: "lesson_price", label: "field.lessonPrice", type: "number", min: 0, step: 0.01 },
              { name: "lesson_minutes", label: "field.lessonMinutes", type: "number", min: 15, max: 240 },
              { name: "lessons_per_week", label: "student.lessonsPerWeek", type: "select", options: perWeekOptions },
              { name: "meeting_url", label: "field.meetingUrl" },
              { name: "learning_goals", label: "field.goals", type: "textarea" },
              { name: "private_notes", label: "student.privateNotes", type: "textarea" },
            ]}
          />
        </section>
      )}

      {meetingUrl && (
        <section className="panel">
          <h2>{t("field.meetingUrl")}</h2>
          <p><a href={meetingUrl} target="_blank" rel="noreferrer">{meetingUrl}</a></p>
          <a className="primary-button compact-button" href={meetingUrl} target="_blank" rel="noreferrer">{t("dashboard.joinMeet")}</a>
        </section>
      )}

      {tab === "lessons" && (
        <section className="panel">
          <h2>{t("student.tabLessons")}</h2>
          <h3>{t("readai.title")}</h3>
          <p className="module-help">{t("readai.help")}</p>
          <DataForm
            action={importLessonReportAction}
            students={[]}
            hiddenFields={{ student_id: id }}
            buttonLabel="readai.title"
            fields={[
              { name: "lesson_id", label: "field.lesson", type: "select", options: lessons.map((l) => ({ value: String(l.id), label: `${text(l.starts_at)} ${text(l.topic)}` })) },
              { name: "summary", label: "readai.summary", type: "textarea" },
              { name: "transcript", label: "readai.transcript", type: "textarea", required: true },
            ]}
          />
          {reports.length > 0 && (
            <>
              <h3>{t("readai.savedReports")}</h3>
              <div className="record-list">
                {reports.map((report) => (
                  <article className="record-row" key={String(report.id)}>
                    <div className="record-main">
                      <strong>{text(report.summary) || text(report.created_at)}</strong>
                      <span>{text(report.transcript).slice(0, 300)}</span>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
          {lessons.length ? (
            <div className="record-list">
              {lessons.map((lesson) => (
                <article className="record-row" key={String(lesson.id)}>
                  <div className="record-main">
                    <strong>{text(lesson.topic) || "—"}</strong>
                    <span>{text(lesson.starts_at)} · {text(lesson.status)}</span>
                  </div>
                  <Link className="text-link" href={`/dashboard/lessons/${lesson.id}`}>{t("lesson.workspace")}</Link>
                </article>
              ))}
            </div>
          ) : <p className="module-help">{t("student.noLessons")}</p>}
        </section>
      )}

      {tab === "attendance" && (
        <section className="panel">
          <h2>{t("student.tabAttendance")}</h2>
          <AttendanceCalendar records={attendance as Row[]} lessonsPerWeek={lessonsPerWeek} />
        </section>
      )}

      {tab === "payments" && (
        <section className="panel">
          <h2>{t("student.tabPayments")}</h2>
          <dl className="profile-facts">
            <div><dt>{t("payments.pricePerLesson")}</dt><dd>{price > 0 ? `${price} ${currency}` : "—"}</dd></div>
            <div><dt>{t("payments.paidLessons")}</dt><dd>{paidLessons ?? "—"}</dd></div>
            <div><dt>{t("payments.usedLessons")}</dt><dd>{attendedCount}</dd></div>
            <div><dt>{t("payments.remainingLessons")}</dt><dd>{remaining ?? "—"}</dd></div>
          </dl>
          {payments.length ? (
            <div className="record-list">
              {payments.map((payment) => (
                <article className="record-row" key={String(payment.id)}>
                  <div className="record-main">
                    <strong>{Number(payment.amount)} {text(payment.currency) || currency}</strong>
                    <span>{text(payment.description)} · {text(payment.status)} · {text(payment.created_at)}</span>
                  </div>
                  <ActionButton label="common.delete" action={deletePaymentAction} data={{ id: String(payment.id) }} confirmMessage="common.deleteConfirm" secondary />
                </article>
              ))}
            </div>
          ) : <p className="module-help">{t("payments.noPayments")}</p>}
          <PaymentDetailsList details={paymentDetails} />
        </section>
      )}

      {tab === "vocabulary" && (
        <VocabularyModule role="tutor" records={vocabulary as Row[]} students={studentOption} />
      )}

      {tab === "books" && (
        <section className="panel">
          <h2>{t("student.tabBooks")}</h2>
          <DataForm
            action={assignLibraryItemAction}
            students={[]}
            hiddenFields={{ student_id: id }}
            buttonLabel="student.addBook"
            fields={[
              { name: "library_item_id", label: "field.book", type: "select", required: true, options: library.filter((item) => item.item_type !== "folder").map((item) => ({ value: String(item.id), label: text(item.title) })) },
            ]}
          />
          {assignedBooks.length ? (
            <div className="record-list">
              {assignedBooks.map((book) => (
                <article className="record-row" key={String(book.id)}>
                  <div className="record-main">
                    <strong>{text(book.title)}{String(book.id) === mainBookId ? " ★" : ""}</strong>
                    <span>{text(book.item_type)}</span>
                  </div>
                  {String(book.id) !== mainBookId && (
                    <ActionButton label="student.setMainBook" action={setMainBookAction} data={{ student_id: id, library_item_id: String(book.id) }} secondary />
                  )}
                  <ActionButton label="common.delete" action={unassignLibraryItemAction} data={{ student_id: id, library_item_id: String(book.id) }} confirmMessage="common.deleteConfirm" secondary />
                </article>
              ))}
            </div>
          ) : <p className="module-help">{t("student.noBooks")}</p>}
        </section>
      )}

      {tab === "homework" && (
        <section className="panel">
          <h2>{t("student.tabHomework")}</h2>
          {homework.length ? (
            <div className="record-list">
              {homework.map((item) => (
                <article className="record-row" key={String(item.id)}>
                  <div className="record-main">
                    <strong>{text(item.title)}</strong>
                    <span>{text(item.instructions)}{item.page_ref ? ` · ${text(item.page_ref)}` : ""} · {text(item.status)}{item.due_at ? ` · ${text(item.due_at)}` : ""}</span>
                  </div>
                </article>
              ))}
            </div>
          ) : <p className="module-help">{t("homework.empty")}</p>}
        </section>
      )}

      {tab === "notes" && (
        <section className="panel">
          <h2>{t("student.privateNotes")}</h2>
          <DataForm
            action={updateStudentAction}
            students={[]}
            hiddenFields={{ student_id: id }}
            buttonLabel="common.save"
            initialValues={{
              full_name: text(student.full_name),
              email: text(student.email),
              english_level: text(student.english_level) || "A1",
              learning_goals: text(student.learning_goals),
              private_notes: privateNote,
              lesson_price: typeof student.lesson_price === "number" ? String(student.lesson_price) : "",
              lesson_minutes: typeof student.lesson_minutes === "number" ? String(student.lesson_minutes) : "",
              lessons_per_week: lessonsPerWeek ? String(lessonsPerWeek) : "",
            }}
            fields={[
              { name: "private_notes", label: "student.privateNotes", type: "textarea", required: true },
              { name: "learning_goals", label: "field.goals", type: "textarea" },
            ]}
          />
        </section>
      )}

      {tab === "ai" && (
        <LessonInsights
          studentId={id}
          lessons={lessons.map((l) => ({ id: String(l.id), label: `${text(l.starts_at).slice(0, 16).replace("T", " ")} · ${text(l.topic) || t("common.englishLesson")}` }))}
          insights={aiInsights}
          aiReady={aiConfigured()}
        />
      )}

      {tab === "progress" && <MonthlyProgress studentId={id} reports={monthReports} />}
    </div>
  );
}