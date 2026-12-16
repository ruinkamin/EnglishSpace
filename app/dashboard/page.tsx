import { after } from "next/server";
import { redirect } from "next/navigation";
import {
  StudentOverview,
  StudentProfileMissing,
  TutorOverview,
} from "@/components/dashboard-overview";
import { getWorkspaceContext } from "@/lib/workspace";
import { normalizeCurrency } from "@/lib/currency";
import { syncGoogleQuietly } from "@/lib/google-sync";

export default async function DashboardPage() {
  const context = await getWorkspaceContext();
  if (!context) {
    redirect("/login");
  }
  const { supabase, workspaceId, role } = context;
  const now = new Date().toISOString();

  if (role === "tutor") {
    // Keeps Google in step after the page is sent; throttled to once per 10 minutes.
    after(() => syncGoogleQuietly(context));
    const nowDate = new Date();
    const dayStart = new Date(nowDate); dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1);
    const monthStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1).toISOString();

    const [students, todayLessons, bookings, homework, payments, settings, unread, notifications] = await Promise.all([
      supabase.from("students").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "active"),
      supabase.from("lessons").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "confirmed")
        .gte("starts_at", dayStart.toISOString()).lt("starts_at", dayEnd.toISOString()),
      supabase.from("bookings").select("id, starts_at, student_message, students(id, full_name)").eq("workspace_id", workspaceId).eq("status", "pending").order("starts_at").limit(10),
      supabase.from("homework_submissions").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "submitted"),
      supabase.from("payments").select("amount, currency, created_at").eq("workspace_id", workspaceId).eq("status", "confirmed").gte("created_at", monthStart),
      supabase.from("workspace_settings").select("currency, price_per_lesson").eq("workspace_id", workspaceId).maybeSingle(),
      supabase.from("messages").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("recipient_id", context.user.id).is("read_at", null),
      supabase.from("notifications").select("id, title, body, created_at").eq("recipient_id", context.user.id).is("read_at", null).order("created_at", { ascending: false }).limit(5),
    ]);

    const currency = normalizeCurrency(settings.data?.currency);
    const income = (payments.data ?? []).reduce(
      (sum, payment) => payment.currency === currency ? sum + Number(payment.amount) : sum,
      0,
    );

    const upcomingRes = await supabase.from("lessons")
      .select("id, starts_at, ends_at, topic, status, google_event_id, students(id, full_name, meeting_url)")
      .eq("workspace_id", workspaceId).eq("status", "confirmed")
      .gte("starts_at", nowDate.toISOString())
      .order("starts_at").limit(5);

    const upcomingLessons: {
      id: string; starts_at: string; ends_at: string | null; topic: string | null; status: string | null;
      student_name: string; student_id: string | null; meeting_url: string | null; google_event_id: string | null;
      previous: {
        starts_at: string;
        topic: string | null;
        notes: string | null;
        homework: { title: string | null; status: string | null } | null;
        submission: { answer_text: string | null; status: string | null; teacher_comment: string | null } | null;
        words: { term: string; translation: string }[];
      } | null;
    }[] = [];

    for (const lesson of upcomingRes.error ? [] : upcomingRes.data ?? []) {
      const student = lesson.students as { id?: string; full_name?: string; meeting_url?: string } | null;
      let previous = null;
      if (student?.id) {
        const prevRes = await supabase.from("lessons").select("id, starts_at, topic")
          .eq("workspace_id", workspaceId).eq("student_id", student.id).eq("status", "confirmed")
          .lt("starts_at", lesson.starts_at).order("starts_at", { ascending: false }).limit(1).maybeSingle();
        if (prevRes.data) {
          const prev = prevRes.data;
          const noteRes = await supabase.from("lesson_private_notes").select("body")
            .eq("workspace_id", workspaceId).eq("lesson_id", prev.id)
            .order("created_at", { ascending: false }).limit(1).maybeSingle();
          const lessonNote = noteRes.error ? null : noteRes.data?.body ?? null;
          const hwRes = await supabase.from("homework").select("id, title, status")
            .eq("student_id", student.id).lte("created_at", prev.starts_at)
            .order("created_at", { ascending: false }).limit(1).maybeSingle();
          let submission = null;
          if (hwRes.data) {
            const subRes = await supabase.from("homework_submissions").select("id, answer_text, status, feedback")
              .eq("homework_id", hwRes.data.id).order("submitted_at", { ascending: false }).limit(1).maybeSingle();
            submission = subRes.data
              ? { answer_text: subRes.data.answer_text, status: subRes.data.status, teacher_comment: subRes.data.feedback }
              : null;
          }
          const wordsRes = await supabase.from("vocabulary").select("term, translation")
            .eq("student_id", student.id).gte("created_at", prev.starts_at).order("created_at").limit(30);
          previous = {
            starts_at: prev.starts_at,
            topic: prev.topic,
            notes: lessonNote,
            homework: hwRes.data ? { title: hwRes.data.title, status: hwRes.data.status } : null,
            submission,
            words: (wordsRes.error ? [] : wordsRes.data ?? []).map((w: { term: string; translation: string }) => ({ term: w.term, translation: w.translation })),
          };
        }
      }
      upcomingLessons.push({
        id: lesson.id,
        starts_at: lesson.starts_at,
        ends_at: lesson.ends_at,
        topic: lesson.topic,
        status: lesson.status,
        student_name: student?.full_name ?? "",
        student_id: student?.id ?? null,
        meeting_url: student?.meeting_url ?? null,
        google_event_id: lesson.google_event_id ?? null,
        previous,
      });
    }

    return (
      <TutorOverview
        activeStudents={students.count ?? 0}
        todayLessons={todayLessons.count ?? 0}
        unreadMessages={unread.count ?? 0}
        homeworkToReview={homework.count ?? 0}
        income={income}
        currency={currency}
        lessons={upcomingLessons}
        requests={(bookings.error ? [] : bookings.data ?? []).map((booking) => {
          const student = booking.students as { id?: string; full_name?: string } | null;
          return {
            id: booking.id,
            starts_at: booking.starts_at,
            message: booking.student_message,
            student_name: student?.full_name ?? "",
            student_id: student?.id ?? null,
          };
        })}
        notifications={(notifications.error ? [] : notifications.data ?? []).map((item) => ({
          id: item.id, title: item.title, body: item.body, created_at: item.created_at,
        }))}
      />
    );
  }

  const { data: student, error: studentError } = await supabase
    .from("students")
    .select("id, workspace_id, full_name, english_level, learning_goals")
    .eq("auth_user_id", context.user.id)
    .maybeSingle();
  if (studentError) {
    console.error("Student dashboard load error:", studentError);
    return <StudentProfileMissing />;
  }
  if (!student) {
    return <StudentProfileMissing />;
  }

  const [lessons, homework, words, payments] = await Promise.all([
    supabase.from("lessons").select("id, starts_at, topic").eq("student_id", student.id).eq("status", "confirmed").gte("starts_at", now).order("starts_at").limit(4),
    supabase.from("homework").select("id", { count: "exact", head: true }).eq("student_id", student.id).in("status", ["assigned", "returned"]),
    supabase.from("vocabulary").select("id", { count: "exact", head: true }).eq("student_id", student.id),
    supabase.from("payments").select("amount").eq("student_id", student.id).eq("status", "pending"),
  ]);
  const studentDataError = lessons.error ?? homework.error ?? words.error ?? payments.error;
  if (studentDataError) {
    console.error("Student dashboard data error:", studentDataError);
  }

  const meetStudentRes = await supabase.from("students").select("meeting_url").eq("id", student.id).maybeSingle();
  const studentMeetingUrl = !meetStudentRes.error && meetStudentRes.data?.meeting_url ? String(meetStudentRes.data.meeting_url) : null;

  const annRes = await supabase.from("announcements")
    .select("id, title, body, valid_from, valid_until, created_at")
    .eq("workspace_id", student.workspace_id)
    .contains("audience_student_ids", [student.id])
    .or(`valid_from.is.null,valid_from.lte.${now}`)
    .or(`valid_until.is.null,valid_until.gte.${now}`)
    .order("created_at", { ascending: false }).limit(10);
  const announcements = annRes.error ? [] : annRes.data ?? [];

  return (
    <StudentOverview
      name={student.full_name}
      englishLevel={student.english_level}
      learningGoals={student.learning_goals}
      upcomingCount={lessons.data?.length ?? 0}
      homeworkCount={homework.count ?? 0}
      wordCount={words.count ?? 0}
      pendingPayments={payments.data?.length ?? 0}
      meetingUrl={studentMeetingUrl}
      announcements={announcements}
      lessons={(lessons.data ?? []).map((lesson) => ({
        id: lesson.id,
        starts_at: lesson.starts_at,
        topic: lesson.topic,
      }))}
    />
  );
}
