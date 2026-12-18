"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/actions/auth";
import { getWorkspaceContext, requireTutor } from "@/lib/workspace";
import { aiConfigured, createInsightReport, createMonthlyProgress, transcribeLessonAudio } from "@/lib/ai-insights";
import {
  buildStudentReport,
  emptyMonthlyContent,
  normalizeVocabKey,
  parseInsightReport,
  parseMonthlyContent,
  type InsightReport,
  type MonthlyContent,
} from "@/lib/insight-schema";
import { isLocale, type Locale } from "@/lib/i18n/messages";

const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

function fail(error: unknown): ActionResult {
  return { ok: false, error: error instanceof Error ? error.message : "The action could not be completed." };
}
function field(data: FormData, key: string, max = 500): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function localeFrom(value: string, fallback: Locale): Locale {
  return isLocale(value) ? value : fallback;
}
function plainText(content: MonthlyContent): string {
  return [
    content.summary,
    content.topics.length ? `Topics: ${content.topics.join("; ")}` : "",
    content.vocabulary.length ? `Vocabulary: ${content.vocabulary.join("; ")}` : "",
    content.strengths.length ? `Strengths: ${content.strengths.join("; ")}` : "",
    content.repeated_errors.length ? `Repeated errors: ${content.repeated_errors.join("; ")}` : "",
    content.review.length ? `To review: ${content.review.join("; ")}` : "",
    content.next_month.length ? `Next month: ${content.next_month.join("; ")}` : "",
    ...content.sections.map((s) => `${s.title}\n${s.body}`),
  ].filter(Boolean).join("\n\n");
}

export async function analyzeLessonInsightAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    if (!aiConfigured()) throw new Error("AI is not configured: add AI_API_KEY to the server environment.");
    const lessonId = field(data, "lesson_id", 80);
    const studentId = field(data, "student_id", 80);
    const source = field(data, "source", 20) || "transcript";
    if (!["transcript", "audio", "meet", "manual"].includes(source)) throw new Error("Unknown material source.");
    const { data: lesson } = await current.supabase.from("lessons")
      .select("id, topic, student_id, students(full_name)").eq("id", lessonId)
      .eq("workspace_id", current.workspaceId).eq("student_id", studentId).maybeSingle();
    if (!lesson) throw new Error("Lesson not found for this student.");

    let transcript = field(data, "transcript", 60000);
    let hasAudio = false;
    let effectiveSource = source === "meet" ? "meet" : source === "manual" ? "manual" : "transcript";
    const audio = data.get("audio");
    if (audio instanceof File && audio.size > 0) {
      if (audio.size > MAX_AUDIO_BYTES) throw new Error("Audio file is too large. The limit is 4 MB.");
      transcript = await transcribeLessonAudio(audio);
      hasAudio = true;
      effectiveSource = "audio";
    }
    if (!hasAudio && transcript.trim().length < 40) {
      throw new Error("Paste the lesson transcript (at least a few sentences) or upload a short audio file.");
    }
    const language = localeFrom(field(data, "locale", 5), current.preferredLanguage);
    const studentRow = lesson.students as unknown as { full_name?: string } | null;
    const report = await createInsightReport({
      transcript,
      studentName: studentRow?.full_name ?? "",
      lessonTopic: String(lesson.topic ?? ""),
      hasAudio,
      language,
    });
    const { error } = await current.supabase.from("lesson_insights").insert({
      workspace_id: current.workspaceId,
      student_id: studentId,
      lesson_id: lessonId,
      source: effectiveSource,
      transcript,
      report,
      created_by: current.user.id,
    });
    if (error) {
      if (/lesson_insights|does not exist|schema cache/i.test(error.message)) {
        throw new Error("The database update for AI insights has not been applied yet. Apply migration 202612150013 in Supabase.");
      }
      throw error;
    }
    revalidatePath(`/dashboard/students/${studentId}`);
    revalidatePath(`/dashboard/lessons/${lessonId}`);
    return { ok: true, message: "Lesson analysis is ready." };
  } catch (error) {
    return fail(error);
  }
}

export async function updateLessonInsightAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const id = field(data, "id", 80);
    const studentId = field(data, "student_id", 80);
    let parsed: InsightReport;
    try {
      parsed = parseInsightReport(JSON.parse(field(data, "report", 200000) || "{}"));
    } catch {
      throw new Error("The report could not be read.");
    }
    const { error } = await current.supabase.from("lesson_insights")
      .update({ report: parsed, updated_at: new Date().toISOString() })
      .eq("id", id).eq("workspace_id", current.workspaceId);
    if (error) throw error;
    revalidatePath(`/dashboard/students/${studentId}`);
    return { ok: true, message: "Report saved." };
  } catch (error) {
    return fail(error);
  }
}

export async function shareLessonInsightAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const id = field(data, "id", 80);
    const { data: insight, error } = await current.supabase.from("lesson_insights")
      .select("id, lesson_id, student_id, report").eq("id", id).eq("workspace_id", current.workspaceId).maybeSingle();
    if (error) throw error;
    if (!insight) throw new Error("Report not found.");
    const studentReport = buildStudentReport(parseInsightReport(insight.report));
    const { error: shareError } = await current.supabase.from("lesson_insight_shares").upsert({
      workspace_id: current.workspaceId,
      student_id: insight.student_id,
      lesson_id: insight.lesson_id,
      insight_id: insight.id,
      report: studentReport,
      published_by: current.user.id,
      published_at: new Date().toISOString(),
    }, { onConflict: "insight_id" });
    if (shareError) throw shareError;
    revalidatePath(`/dashboard/students/${insight.student_id}`);
    return { ok: true, message: "Shared with the student. The private teacher note is not included." };
  } catch (error) {
    return fail(error);
  }
}

export async function unshareLessonInsightAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const id = field(data, "id", 80);
    const studentId = field(data, "student_id", 80);
    const { error } = await current.supabase.from("lesson_insight_shares").delete()
      .eq("insight_id", id).eq("workspace_id", current.workspaceId);
    if (error) throw error;
    revalidatePath(`/dashboard/students/${studentId}`);
    return { ok: true, message: "Student access removed." };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteLessonInsightAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const id = field(data, "id", 80);
    const studentId = field(data, "student_id", 80);
    const { error } = await current.supabase.from("lesson_insights").delete()
      .eq("id", id).eq("workspace_id", current.workspaceId);
    if (error) throw error;
    revalidatePath(`/dashboard/students/${studentId}`);
    return { ok: true, message: "Report and its transcript were deleted." };
  } catch (error) {
    return fail(error);
  }
}

export async function addInsightVocabularyAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const insightId = field(data, "insight_id", 80);
    let items: { term?: unknown; translation?: unknown; transcription?: unknown; example?: unknown; category?: unknown }[];
    try {
      const parsed = JSON.parse(field(data, "items", 200000));
      if (!Array.isArray(parsed)) throw new Error("bad");
      items = parsed as typeof items;
    } catch {
      throw new Error("Select the words you want to add.");
    }
    const { data: insight, error } = await current.supabase.from("lesson_insights")
      .select("student_id").eq("id", insightId).eq("workspace_id", current.workspaceId).maybeSingle();
    if (error) throw error;
    if (!insight) throw new Error("Report not found.");
    const { data: existing, error: existingError } = await current.supabase.from("vocabulary")
      .select("term").eq("workspace_id", current.workspaceId).eq("student_id", insight.student_id);
    if (existingError) throw existingError;
    const known = new Set((existing ?? []).map((row) => normalizeVocabKey(String(row.term ?? ""))));
    const rows = [];
    let skipped = 0;
    for (const item of items.slice(0, 60)) {
      const term = typeof item.term === "string" ? item.term.trim().slice(0, 120) : "";
      const key = normalizeVocabKey(term);
      if (!key) continue;
      if (known.has(key)) { skipped += 1; continue; }
      known.add(key);
      const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
      rows.push({
        workspace_id: current.workspaceId,
        student_id: insight.student_id,
        term,
        translation: text(item.translation, 500),
        transcription: text(item.transcription, 120),
        example: text(item.example, 1000),
        category: text(item.category, 80) || "Lesson vocabulary",
        approved_by: current.user.id,
      });
    }
    if (!rows.length) throw new Error("Nothing new to add: these words are already in the student's vocabulary.");
    const { error: insertError } = await current.supabase.from("vocabulary").insert(rows);
    if (insertError) throw insertError;
    revalidatePath(`/dashboard/students/${insight.student_id}`);
    revalidatePath("/dashboard/vocabulary");
    return { ok: true, message: `Added ${rows.length} word(s) to the student's vocabulary${skipped ? `, skipped ${skipped} already existing` : ""}.` };
  } catch (error) {
    return fail(error);
  }
}

export async function createMonthlyProgressAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const studentId = field(data, "student_id", 80);
    const month = field(data, "month", 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Choose a month.");
    const start = new Date(`${month}-01T00:00:00.000Z`);
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const startIso = start.toISOString();
    const endIso = end.toISOString();
    const { data: student } = await current.supabase.from("students")
      .select("id, full_name").eq("id", studentId).eq("workspace_id", current.workspaceId).maybeSingle();
    if (!student) throw new Error("Student not found.");
    const existing = await current.supabase.from("monthly_reports")
      .select("id, status").eq("workspace_id", current.workspaceId).eq("student_id", studentId)
      .eq("report_month", `${month}-01`).maybeSingle();
    if (existing.data?.status === "published") {
      throw new Error("This month's report is already sent to the student. Edit it from the list instead.");
    }
    const [lessonsResult, attendanceResult, insightsResult, vocabResult, homeworkResult] = await Promise.all([
      current.supabase.from("lessons").select("starts_at, topic, status")
        .eq("workspace_id", current.workspaceId).eq("student_id", studentId)
        .gte("starts_at", startIso).lt("starts_at", endIso),
      current.supabase.from("attendance").select("status, marked_at")
        .eq("workspace_id", current.workspaceId).eq("student_id", studentId)
        .gte("marked_at", startIso).lt("marked_at", endIso),
      current.supabase.from("lesson_insights").select("report")
        .eq("workspace_id", current.workspaceId).eq("student_id", studentId)
        .gte("created_at", startIso).lt("created_at", endIso),
      current.supabase.from("vocabulary").select("term")
        .eq("workspace_id", current.workspaceId).eq("student_id", studentId)
        .gte("created_at", startIso).lt("created_at", endIso),
      current.supabase.from("homework").select("title, status")
        .eq("workspace_id", current.workspaceId).eq("student_id", studentId)
        .gte("created_at", startIso).lt("created_at", endIso),
    ]);
    const lessons = lessonsResult.data ?? [];
    const attendance = attendanceResult.data ?? [];
    const insights = insightsResult.data ?? [];
    const vocabulary = vocabResult.data ?? [];
    const homework = homeworkResult.data ?? [];
    const conducted = lessons.filter((l) => ["completed", "confirmed"].includes(String(l.status)));
    if (!conducted.length && !insights.length && !vocabulary.length && !homework.length) {
      throw new Error("There is not enough data for this month yet, so no report was created.");
    }
    const reports = insights.map((row) => parseInsightReport(row.report));
    const unique = (values: string[]) => Array.from(new Set(values.map((v) => v.trim()).filter(Boolean))).slice(0, 20);
    const facts = {
      lessons_total: lessons.length,
      lessons_conducted: conducted.length,
      topics: unique(conducted.map((l) => String(l.topic ?? ""))),
      attendance: {
        attended: attendance.filter((a) => a.status === "attended").length,
        missed: attendance.filter((a) => a.status === "missed").length,
        cancelled: attendance.filter((a) => a.status === "cancelled").length,
      },
      vocabulary_added: unique(vocabulary.map((v) => String(v.term ?? ""))).slice(0, 40),
      homework_total: homework.length,
      homework_reviewed: homework.filter((h) => ["reviewed"].includes(String(h.status))).length,
      ai_insights: reports.length,
      strengths: unique(reports.flatMap((r) => r.strengths)),
      repeated_errors: unique(reports.flatMap((r) => r.grammar.map((g) => `${g.original} -> ${g.correction}`))),
      areas_to_improve: unique(reports.flatMap((r) => r.improve)),
      next_lesson_recommendations: unique(reports.flatMap((r) => r.next_lesson.review)),
    };
    let content: MonthlyContent;
    const studentName = String(student.full_name ?? "");
    if (aiConfigured() && insights.length) {
      content = await createMonthlyProgress({
        studentName, month, facts, language: current.preferredLanguage,
      });
    } else {
      content = emptyMonthlyContent();
      content.topics = facts.topics;
      content.vocabulary = facts.vocabulary_added.slice(0, 20);
      content.strengths = facts.strengths;
      content.repeated_errors = facts.repeated_errors;
      content.review = facts.next_lesson_recommendations;
      content.summary = `Lessons: ${conducted.length}; attendance: ${facts.attendance.attended} attended, ${facts.attendance.missed} missed; homework: ${facts.homework_reviewed}/${facts.homework_total} reviewed; new words: ${vocabulary.length}; AI lesson insights: ${reports.length}.`;
      content.data_note = aiConfigured()
        ? "No AI lesson insights were available for this month, so this report uses factual totals only."
        : "AI is not configured, so this report uses factual totals only.";
    }
    const title = `Monthly progress — ${month}`;
    const { error: upsertError } = await current.supabase.from("monthly_reports").upsert({
      workspace_id: current.workspaceId,
      student_id: studentId,
      report_month: `${month}-01`,
      title,
      body: plainText(content),
      content,
      teacher_comment: "",
      status: "draft",
      created_by: current.user.id,
    }, { onConflict: "student_id,report_month" });
    if (upsertError) {
      if (/content|teacher_comment|updated_at|does not exist|schema cache/i.test(upsertError.message)) {
        throw new Error("The database update for monthly reports has not been applied yet. Apply migration 202612150013 in Supabase.");
      }
      throw upsertError;
    }
    revalidatePath(`/dashboard/students/${studentId}`);
    revalidatePath("/dashboard/reports");
    return { ok: true, message: "Draft monthly report created." };
  } catch (error) {
    return fail(error);
  }
}

export async function saveMonthlyReportAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const id = field(data, "id", 80);
    const studentId = field(data, "student_id", 80);
    let content;
    try {
      content = parseMonthlyContent(JSON.parse(field(data, "content", 200000) || "{}"));
    } catch {
      throw new Error("The report could not be read.");
    }
    const teacherComment = field(data, "teacher_comment", 2000);
    const title = field(data, "title", 180) || "Monthly progress";
    const { error } = await current.supabase.from("monthly_reports")
      .update({ title, content, teacher_comment: teacherComment, body: plainText(content), updated_at: new Date().toISOString() })
      .eq("id", id).eq("workspace_id", current.workspaceId);
    if (error) throw error;
    revalidatePath(`/dashboard/students/${studentId}`);
    revalidatePath("/dashboard/reports");
    return { ok: true, message: "Draft saved." };
  } catch (error) {
    return fail(error);
  }
}

export async function setMonthlyReportStatusAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const id = field(data, "id", 80);
    const studentId = field(data, "student_id", 80);
    const publish = field(data, "status", 20) === "published";
    const { error } = await current.supabase.from("monthly_reports")
      .update({
        status: publish ? "published" : "draft",
        published_at: publish ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id).eq("workspace_id", current.workspaceId);
    if (error) throw error;
    revalidatePath(`/dashboard/students/${studentId}`);
    revalidatePath("/dashboard/reports");
    return { ok: true, message: publish ? "Report sent to the student." : "Report moved back to draft." };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteMonthlyReportAction(data: FormData): Promise<ActionResult> {
  try {
    const current = await getWorkspaceContext();
    if (!current) throw new Error("Your session has expired. Please sign in again.");
    requireTutor(current.role);
    const id = field(data, "id", 80);
    const studentId = field(data, "student_id", 80);
    const { error } = await current.supabase.from("monthly_reports").delete()
      .eq("id", id).eq("workspace_id", current.workspaceId);
    if (error) throw error;
    revalidatePath(`/dashboard/students/${studentId}`);
    revalidatePath("/dashboard/reports");
    return { ok: true, message: "Report deleted." };
  } catch (error) {
    return fail(error);
  }
}
