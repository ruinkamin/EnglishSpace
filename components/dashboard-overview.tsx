"use client";

import Link from "next/link";
import { useState } from "react";
import { useI18n } from "@/components/locale-provider";
import { formatCurrency, formatDate, formatNumber } from "@/lib/i18n/format";

type PreviousLesson = {
  starts_at: string;
  topic: string | null;
  notes: string | null;
  homework: { title: string | null; status: string | null } | null;
  submission: { answer_text: string | null; status: string | null; teacher_comment: string | null } | null;
  words: { term: string; translation: string }[];
} | null;

type TutorLesson = {
  id: string;
  starts_at: string;
  ends_at: string | null;
  topic: string | null;
  student_name: string;
  student_id: string | null;
  google_event_id: string | null;
  meeting_url?: string | null;
  previous: PreviousLesson;
};

type PastLesson = {
  id: string;
  starts_at: string;
  ends_at: string | null;
  topic: string | null;
  status: string | null;
  student_name: string;
  student_id: string | null;
};

function googleEventUrl(eventId: string) {
  try {
    const eid = btoa(unescape(encodeURIComponent(`${eventId} `))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    return `https://calendar.google.com/calendar/event?eid=${eid}`;
  } catch {
    return "https://calendar.google.com/calendar/u/0/r";
  }
}

function durationMinutes(lesson: TutorLesson) {
  if (!lesson.ends_at) return null;
  const minutes = Math.round((new Date(lesson.ends_at).getTime() - new Date(lesson.starts_at).getTime()) / 60000);
  return minutes > 0 ? minutes : null;
}

type StudentLesson = {
  id: string;
  starts_at: string;
  topic: string | null;
};

function MetricCard({
  label,
  value,
  detail,
  href,
}: {
  label: string;
  value: string;
  detail: string;
  href: string;
}) {
  return (
    <Link className="metric-card" href={href}>
      <span className="metric-label">{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </Link>
  );
}

export function TutorOverview({
  activeStudents,
  bookingRequests,
  homeworkToReview,
  income,
  currency,
  lessons,
  pastLessons = [],
}: {
  activeStudents: number;
  bookingRequests: number;
  homeworkToReview: number;
  income: number;
  currency: string;
  lessons: TutorLesson[];
  pastLessons?: PastLesson[];
}) {
  const { locale, t } = useI18n();
  const [previousFor, setPreviousFor] = useState<TutorLesson | null>(null);

  return (
    <>
      <header className="dashboard-heading">
        <div>
          <p className="eyebrow">{t("dashboard.tutorEyebrow")}</p>
          <h1>{t("dashboard.welcome")}</h1>
          <p className="description">{t("dashboard.tutorDescription")}</p>
        </div>
        <Link className="primary-button compact-button" href="/dashboard/students">
          {t("dashboard.addStudent")}
        </Link>
      </header>
      <section className="metric-grid" aria-label={t("dashboard.stats")}>
        <MetricCard label={t("dashboard.activeStudents")} value={formatNumber(locale, activeStudents)} detail={t("dashboard.inWorkspace")} href="/dashboard/students" />
        <MetricCard label={t("dashboard.bookingRequests")} value={formatNumber(locale, bookingRequests)} detail={t("dashboard.awaitingReply")} href="/dashboard/bookings" />
        <MetricCard label={t("dashboard.homeworkToReview")} value={formatNumber(locale, homeworkToReview)} detail={t("dashboard.needsReview")} href="/dashboard/homework" />
        <MetricCard label={t("dashboard.confirmedPayments")} value={formatCurrency(locale, income, currency)} detail={t("dashboard.workspaceCurrency")} href="/dashboard/payments" />
      </section>
      <section className="panel upcoming-panel">
        <div className="panel-heading">
          <div><h2>{t("dashboard.upcomingLessons")}</h2><p>{t("dashboard.confirmedLessonsDescription")}</p></div>
          <Link href="/dashboard/calendar">{t("dashboard.allCalendar")}</Link>
        </div>
        {lessons.length ? (
          <div className="lesson-list">
            {lessons.map((lesson) => (
              <article className="lesson-row" key={lesson.id}>
                <span className="lesson-date">{formatDate(locale, lesson.starts_at)}</span>
                <span className="lesson-indicator" />
                <span className="lesson-row-main">
                  <strong>{lesson.topic || t("common.englishLesson")}</strong>
                  <small>
                    {lesson.student_id ? (
                      <Link href={`/dashboard/students/${lesson.student_id}`}>{lesson.student_name}</Link>
                    ) : (
                      lesson.student_name
                    )}
                    {durationMinutes(lesson) ? ` · ${durationMinutes(lesson)} ${t("dashboard.minutes")}` : ""}
                  </small>
                </span>
                <span className="lesson-actions">
                  <button type="button" className="secondary-button compact-button" onClick={() => setPreviousFor(lesson)}>
                    {t("dashboard.previousLesson")}
                  </button>
                  {lesson.meeting_url && (
                    <a className="primary-button compact-button" href={lesson.meeting_url} target="_blank" rel="noreferrer">
                      {t("dashboard.joinMeet")}
                    </a>
                  )}
                  {lesson.google_event_id && (
                    <a className="secondary-button compact-button" href={googleEventUrl(lesson.google_event_id)} target="_blank" rel="noreferrer">
                      Google Calendar
                    </a>
                  )}
                  <span className="pill pill-confirmed">{t("dashboard.confirmed")}</span>
                </span>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <strong>{t("dashboard.noUpcoming")}</strong>
            <p>{t("dashboard.noUpcomingHint")}</p>
          </div>
        )}
      </section>
      <section className="panel upcoming-panel">
        <div className="panel-heading">
          <div><h2>{t("dashboard.pastLessons")}</h2></div>
        </div>
        {pastLessons.length ? (
          <div className="lesson-list">
            {pastLessons.map((lesson) => (
              <article className="lesson-row" key={lesson.id}>
                <span className="lesson-date">{formatDate(locale, lesson.starts_at)}</span>
                <span className="lesson-indicator" />
                <span className="lesson-row-main">
                  <strong>{lesson.topic || t("common.englishLesson")}</strong>
                  <small>
                    {lesson.student_id ? (
                      <Link href={`/dashboard/students/${lesson.student_id}`}>{lesson.student_name}</Link>
                    ) : (
                      lesson.student_name
                    )}
                    {lesson.status ? ` · ${lesson.status}` : ""}
                  </small>
                </span>
                <span className="lesson-actions">
                  <Link className="secondary-button compact-button" href="/dashboard/lessons">{t("dashboard.lessonDetails")}</Link>
                </span>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state"><strong>{t("dashboard.noPast")}</strong></div>
        )}
      </section>
      {previousFor && (
        <div className="previous-lesson-backdrop" role="dialog" aria-modal="true">
          <div className="previous-lesson-modal">
            <header>
              <strong>{t("dashboard.previousLesson")} — {previousFor.student_name}</strong>
              <button type="button" className="secondary-button compact-button" onClick={() => setPreviousFor(null)}>×</button>
            </header>
            {previousFor.previous ? (
              <>
                <p><strong>{formatDate(locale, previousFor.previous.starts_at)}</strong>{previousFor.previous.topic ? ` · ${previousFor.previous.topic}` : ""}</p>
                {previousFor.previous.notes && (
                  <section><h3>{t("dashboard.lessonNotes")}</h3><p>{previousFor.previous.notes}</p></section>
                )}
                {previousFor.previous.homework && (
                  <section>
                    <h3>{t("dashboard.lastHomework")}</h3>
                    <p>{previousFor.previous.homework.title}{previousFor.previous.homework.status ? ` · ${previousFor.previous.homework.status}` : ""}</p>
                    {previousFor.previous.submission?.answer_text && (
                      <p><strong>{t("dashboard.submittedAnswer")}:</strong> {previousFor.previous.submission.answer_text}</p>
                    )}
                    {previousFor.previous.submission?.teacher_comment && (
                      <p><strong>{t("dashboard.teacherComment")}:</strong> {previousFor.previous.submission.teacher_comment}</p>
                    )}
                  </section>
                )}
                {previousFor.previous.words.length > 0 && (
                  <section>
                    <h3>{t("dashboard.wordsAfterLesson")}</h3>
                    <ul>{previousFor.previous.words.map((w, idx) => (<li key={idx}>{w.term} — {w.translation}</li>))}</ul>
                  </section>
                )}
              </>
            ) : (
              <p>{t("dashboard.noPrevious")}</p>
            )}
            {previousFor.student_id && (
              <p><Link href={`/dashboard/students/${previousFor.student_id}`}>{t("dashboard.studentProfile")}</Link></p>
            )}
            {previousFor.google_event_id && (
              <p><a href={googleEventUrl(previousFor.google_event_id)} target="_blank" rel="noreferrer">{t("dashboard.openGoogleEvent")}</a></p>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function StudentOverview({
  name,
  englishLevel,
  learningGoals,
  upcomingCount,
  homeworkCount,
  wordCount,
  pendingPayments,
  lessons,
  announcements,
  meetingUrl,
}: {
  name: string;
  englishLevel: string;
  learningGoals: string | null;
  upcomingCount: number;
  homeworkCount: number;
  wordCount: number;
  pendingPayments: number;
  lessons: StudentLesson[];
  announcements?: { id: string; title: string; body: string; valid_from: string | null; valid_until: string | null }[];
  meetingUrl?: string | null;
}) {
  const { locale, t } = useI18n();

  return (
    <>
      <header className="dashboard-heading">
        <div>
          <p className="eyebrow">{t("dashboard.studentEyebrow")}</p>
          <h1>{t("dashboard.helloStudent", { name: name.split(/\s+/)[0] })}</h1>
          <p className="description">
            {englishLevel}{learningGoals ? ` · ${learningGoals}` : ` · ${t("dashboard.keepLearning")}`}
          </p>
        </div>
        <Link className="secondary-button" href="/dashboard/calendar">{t("dashboard.viewSchedule")}</Link>
      </header>
      {(announcements ?? []).length > 0 && (
        <section className="announcements-home" aria-label={t("announcements.important")}>
          {(announcements ?? []).map((item) => (
            <article key={item.id} className="announcement-card">
              <strong>{t("announcements.important")}: {item.title}</strong>
              <p>{item.body}</p>
              {(item.valid_from || item.valid_until) && (
                <small>{item.valid_from ? formatDate(locale, item.valid_from) : ""} — {item.valid_until ? formatDate(locale, item.valid_until) : ""}</small>
              )}
            </article>
          ))}
        </section>
      )}
      <section className="metric-grid student-metric-grid">
        <MetricCard label={t("dashboard.upcomingLessons")} value={formatNumber(locale, upcomingCount)} detail={t("dashboard.confirmed")} href="/dashboard/calendar" />
        <MetricCard label={t("dashboard.homeworkToReview")} value={formatNumber(locale, homeworkCount)} detail={t("dashboard.waiting")} href="/dashboard/homework" />
        <MetricCard label={t("dashboard.myWords")} value={formatNumber(locale, wordCount)} detail={t("dashboard.personalVocabulary")} href="/dashboard/vocabulary" />
        <MetricCard label={t("dashboard.pendingPayments")} value={formatNumber(locale, pendingPayments)} detail={t("dashboard.paymentHistory")} href="/dashboard/payments" />
      </section>
      <section className="panel">
        <div className="panel-heading">
          <div><h2>{t("dashboard.upcomingLessons")}</h2><p>{t("dashboard.studentUpcomingDescription")}</p></div>
        </div>
        {lessons.length ? (
          <div className="lesson-list">
            {lessons.map((lesson) => (
              <article className="lesson-row" key={lesson.id}>
                <span className="lesson-date">{formatDate(locale, lesson.starts_at)}</span>
                <span className="lesson-indicator" />
                <span className="lesson-row-main"><strong>{lesson.topic || t("common.englishLesson")}</strong></span>
                <span className="lesson-actions">
                  {meetingUrl && (
                    <a className="primary-button compact-button" href={meetingUrl} target="_blank" rel="noreferrer">
                      {t("dashboard.joinMeet")}
                    </a>
                  )}
                  <span className="pill pill-confirmed">{t("dashboard.confirmed")}</span>
                </span>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <strong>{t("dashboard.studentNoUpcoming")}</strong>
            <p>{t("dashboard.studentNoUpcomingHint")}</p>
          </div>
        )}
      </section>
    </>
  );
}

export function StudentProfileMissing() {
  const { t } = useI18n();
  return (
    <section className="panel">
      <h1>{t("dashboard.studentProfileMissing")}</h1>
      <p>{t("dashboard.askTutorToCheckInvite")}</p>
    </section>
  );
}
