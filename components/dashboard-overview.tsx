"use client";

import Link from "next/link";
import { useI18n } from "@/components/locale-provider";
import { formatCurrency, formatDate, formatNumber } from "@/lib/i18n/format";

type TutorLesson = {
  id: string;
  starts_at: string;
  topic: string | null;
  student_name: string;
};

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
}: {
  activeStudents: number;
  bookingRequests: number;
  homeworkToReview: number;
  income: number;
  currency: string;
  lessons: TutorLesson[];
}) {
  const { locale, t } = useI18n();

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
                  <small>{lesson.student_name}</small>
                </span>
                <span className="pill pill-confirmed">{t("dashboard.confirmed")}</span>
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
}: {
  name: string;
  englishLevel: string;
  learningGoals: string | null;
  upcomingCount: number;
  homeworkCount: number;
  wordCount: number;
  pendingPayments: number;
  lessons: StudentLesson[];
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
                <span className="pill pill-confirmed">{t("dashboard.confirmed")}</span>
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
