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
      supabase.from("lessons").select("id, starts_at, topic, students(full_name)").eq("workspace_id", workspaceId).eq("status", "confirmed").gte("starts_at", now).order("starts_at").limit(5),
      supabase.from("bookings").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "pending"),
      supabase.from("homework_submissions").select("id", { count: "exact", head: true }).eq("workspace_id", workspaceId).eq("status", "submitted"),
      supabase.from("payments").select("amount, currency").eq("workspace_id", workspaceId).eq("status", "confirmed"),
      supabase.from("workspace_settings").select("currency").eq("workspace_id", workspaceId).maybeSingle(),
    ]);
    const error = students.error ?? lessons.error ?? bookings.error ?? homework.error ?? payments.error ?? settings.error;
    if (error) {
      throw error;
    }

    const currency = normalizeCurrency(settings.data?.currency);
    const income = (payments.data ?? []).reduce(
      (sum, payment) => payment.currency === currency ? sum + Number(payment.amount) : sum,
      0,
    );
    const upcomingLessons = (lessons.data ?? []).map((lesson) => {
      const student = lesson.students as { full_name?: string } | null;
      return {
        id: lesson.id,
        starts_at: lesson.starts_at,
        topic: lesson.topic,
        student_name: student?.full_name ?? "",
      };
    });

    return (
      <TutorOverview
        activeStudents={students.count ?? 0}
        bookingRequests={bookings.count ?? 0}
        homeworkToReview={homework.count ?? 0}
        income={income}
        currency={currency}
        lessons={upcomingLessons}
      />
    );
  }

  const { data: student, error: studentError } = await supabase
    .from("students")
    .select("id, full_name, english_level, learning_goals")
    .eq("auth_user_id", context.user.id)
    .maybeSingle();
  if (studentError) {
    throw studentError;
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
    throw studentDataError;
  }

  return (
    <StudentOverview
      name={student.full_name}
      englishLevel={student.english_level}
      learningGoals={student.learning_goals}
      upcomingCount={lessons.data?.length ?? 0}
      homeworkCount={homework.count ?? 0}
      wordCount={words.count ?? 0}
      pendingPayments={payments.data?.length ?? 0}
      lessons={(lessons.data ?? []).map((lesson) => ({
        id: lesson.id,
        starts_at: lesson.starts_at,
        topic: lesson.topic,
      }))}
    />
  );
}
