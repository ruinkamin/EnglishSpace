import { redirect } from "next/navigation";
import {
  StudentOverview,
  StudentProfileMissing,
  TutorOverview,
} from "@/components/dashboard-overview";
import { getWorkspaceContext } from "@/lib/workspace";
import { normalizeCurrency } from "@/lib/currency";

export default async function DashboardPage() {
  const context = await getWorkspaceContext();
  if (!context) {
    redirect("/login");
  }
  const { supabase, workspaceId, role } = context;
  const now = new Date().toISOString();

  if (role === "tutor") {
    const [students, lessons, bookings, homework, payments, settings] = await Promise.all([
      supabase.from("students").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "active"),
      supabase.from("lessons").select("id, starts_at, ends_at, topic, google_event_id, students(id, full_name)").eq("workspace_id", workspaceId).eq("status", "confirmed").gte("starts_at", now).order("starts_at").limit(5),
      supabase.from("bookings").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "pending"),
      supabase.from("homework_submissions").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "submitted"),
      supabase.from("payments").select("amount, currency").eq("workspace_id", workspaceId).eq("status", "confirmed"),
      supabase.from("workspace_settings").select("currency").eq("workspace_id", workspaceId).maybeSingle(),
    ]);
    const error = students.error ?? lessons.error ?? bookings.error ?? homework.error ?? payments.error ?? settings.error;
    if (error) {
      console.error("Tutor dashboard load error:", error);
    }

    const currency = normalizeCurrency(settings.data?.currency);
    const income = (payments.data ?? []).reduce(
      (sum, payment) => payment.currency === currency ? sum + Number(payment.amount) : sum,
      0,
    );
    const pastRes = await supabase.from("lessons").select("id, starts_at, ends_at, topic, status, students(id, full_name)")
      .eq("workspace_id", workspaceId).eq("status", "confirmed").lt("starts_at", now).order("starts_at", { ascending: false }).limit(10);
    const meetRes = await supabase.from("students").select("id, meeting_url").eq("workspace_id", workspaceId);
    const meetMap = new Map<string, string>();
    if (!meetRes.error) {
      for (const row of meetRes.data ?? []) {
        if (row.meeting_url) meetMap.set(String(row.id), String(row.meeting_url));
      }
    }
    const pastLessons = (pastRes.error ? [] : pastRes.data ?? []).map((lesson) => {
      const st = lesson.students as { id?: string; full_name?: string } | null;
      return {
        id: lesson.id, starts_at: lesson.starts_at, ends_at: lesson.ends_at,
        topic: lesson.topic, status: lesson.status,
        student_name: st?.full_name ?? "", student_id: st?.id ?? null,
      };
    });
    const upcomingLessons = [];
    for (const lesson of lessons.data ?? []) {
      const student = lesson.students as { id?: string; full_name?: string } | null;
      let previous = null;
      if (student?.id) {
        const prevRes = await supabase.from("lessons").select("id, starts_at, ends_at, topic, notes")
          .eq("workspace_id", workspaceId).eq("student_id", student.id).eq("status", "confirmed")
          .lt("starts_at", lesson.starts_at).order("starts_at", { ascending: false }).limit(1).maybeSingle();
        if (prevRes.data) {
          const prev = prevRes.data;
          const hwRes = await supabase.from("homework").select("id, title, status")
            .eq("student_id", student.id).lte("created_at", prev.starts_at)
            .order("created_at", { ascending: false }).limit(1).maybeSingle();
          let submission = null;
          if (hwRes.data) {
            const subRes = await supabase.from("homework_submissions").select("id, answer_text, status, teacher_comment")
              .eq("homework_id", hwRes.data.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
            submission = subRes.data;
          }
          const wordsRes = await supabase.from("vocabulary").select("term, translation")
            .eq("student_id", student.id).gte("created_at", prev.starts_at).order("created_at").limit(30);
          previous = {
            starts_at: prev.starts_at,
            topic: prev.topic,
            notes: prev.notes,
            homework: hwRes.data ? { title: hwRes.data.title, status: hwRes.data.status } : null,
            submission,
            words: (wordsRes.data ?? []).map((w: { term: string; translation: string }) => ({ term: w.term, translation: w.translation })),
          };
        }
      }
      upcomingLessons.push({
        id: lesson.id,
        starts_at: lesson.starts_at,
        ends_at: lesson.ends_at,
        topic: lesson.topic,
        student_name: student?.full_name ?? "",
        student_id: student?.id ?? null,
        google_event_id: lesson.google_event_id ?? null,
        meeting_url: student?.id ? (meetMap.get(student.id) ?? null) : null,
        previous,
      });
    }

    return (
      <TutorOverview
        activeStudents={students.count ?? 0}
        bookingRequests={bookings.count ?? 0}
        homeworkToReview={homework.count ?? 0}
        income={income}
        currency={currency}
        lessons={upcomingLessons}
        pastLessons={pastLessons}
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
