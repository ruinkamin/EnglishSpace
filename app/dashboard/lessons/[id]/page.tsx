import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { DataForm } from "@/components/module-page";
import Whiteboard, { type BoardElement } from "@/components/whiteboard";
import LessonTimer from "@/components/lesson-timer";
import {
  addVocabularyAction,
  createHomeworkAction,
  markAttendanceAction,
  saveLessonNoteAction,
} from "@/app/actions/data";
import { getWorkspaceContext } from "@/lib/workspace";
import { aiConfigured } from "@/lib/ai-insights";
import { isLocale, translate, type Locale } from "@/lib/i18n/messages";

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

const attendanceOptions = [
  { value: "attended", label: "lesson.attended" },
  { value: "absent", label: "lesson.missed" },
  { value: "cancelled_in_advance", label: "lesson.cancelledEarly" },
  { value: "rescheduled", label: "lesson.rescheduledShort" },
];

export default async function LessonWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const cookieLocale = (await cookies()).get("english-space-locale")?.value;
  const locale: Locale = isLocale(cookieLocale) ? cookieLocale : "en";
  const t = (key: string) => translate(locale, key);
  const current = await getWorkspaceContext();
  if (!current) redirect("/login");
  const { supabase, workspaceId, role } = current;
  const isTutor = role === "tutor";

  const lessonResult = await supabase.from("lessons")
    .select("id, student_id, starts_at, ends_at, topic, status, meeting_url, students(id, full_name, student_code, meeting_url, auth_user_id)")
    .eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
  if (lessonResult.error) throw lessonResult.error;
  if (!lessonResult.data) notFound();
  const lesson = lessonResult.data;
  const student = (Array.isArray(lesson.students) ? lesson.students[0] : lesson.students) as
    | { id: string; full_name: string; student_code: string | null; meeting_url: string | null; auth_user_id: string | null }
    | undefined;
  if (!isTutor && student?.auth_user_id !== current.user.id) notFound();

  const studentId = text(lesson.student_id);
  const meetUrl = text(lesson.meeting_url) || text(student?.meeting_url);
  const durationMinutes = Math.max(1, Math.min(180, Math.round(
    (new Date(text(lesson.ends_at)).getTime() - new Date(text(lesson.starts_at)).getTime()) / 60000) || 60));

  const [notesResult, homeworkResult, vocabularyResult, attendanceResult, boardResult, libraryResult, assignedResult] = await Promise.all([
    supabase.from("lesson_private_notes").select("id, body, created_at")
      .eq("workspace_id", workspaceId).eq("lesson_id", id).order("created_at", { ascending: false }).limit(50),
    supabase.from("homework").select("id, title, instructions, due_at, status")
      .eq("workspace_id", workspaceId).eq("student_id", studentId).order("created_at", { ascending: false }).limit(10),
    supabase.from("vocabulary").select("id, term, translation")
      .eq("workspace_id", workspaceId).eq("student_id", studentId).order("created_at", { ascending: false }).limit(30),
    supabase.from("attendance").select("id, status, marked_at")
      .eq("workspace_id", workspaceId).eq("lesson_id", id).maybeSingle(),
    supabase.from("lesson_whiteboards").select("state").eq("lesson_id", id).eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("library_items").select("id, title, item_type, storage_path")
      .eq("workspace_id", workspaceId).eq("item_type", "file").order("title").limit(40),
    supabase.from("library_assignments").select("library_item_id")
      .eq("workspace_id", workspaceId).eq("student_id", studentId),
  ]);
  const notes = isTutor && !notesResult.error ? notesResult.data ?? [] : [];
  const homework = homeworkResult.error ? [] : homeworkResult.data ?? [];
  const vocabulary = vocabularyResult.error ? [] : vocabularyResult.data ?? [];
  const attendance = attendanceResult.error ? null : attendanceResult.data;
  const boardState = !boardResult.error && boardResult.data?.state && typeof boardResult.data.state === "object"
    ? (boardResult.data.state as { elements?: BoardElement[] }).elements ?? []
    : [];
  const assignedIds = new Set((assignedResult.error ? [] : assignedResult.data ?? []).map((row) => text(row.library_item_id)));
  const allItems = libraryResult.error ? [] : libraryResult.data ?? [];
  const visibleItems = (isTutor ? allItems : allItems.filter((item) => assignedIds.has(text(item.id)))).slice(0, 8);
  const signed = await Promise.all(visibleItems.map(async (item) => {
    let url: string | undefined;
    if (item.storage_path) {
      const result = await supabase.storage.from("workspace-files").createSignedUrl(text(item.storage_path), 3600);
      if (!result.error) url = result.data?.signedUrl;
    }
    return { id: text(item.id), title: text(item.title), url };
  }));
  const studentOption = [{ id: studentId, full_name: text(student?.full_name) }];
  // Server component: the render time is the clock for the "lesson started" hint.
  // eslint-disable-next-line react-hooks/purity
  const started = new Date(text(lesson.starts_at)).getTime() <= Date.now();

  return (
    <div className="classroom">
      <div className="classroom-head panel">
        <div>
          {isTutor ? (
            <Link className="text-link" href={`/dashboard/students/${studentId}`}>← {text(student?.full_name)}</Link>
          ) : (
            <Link className="text-link" href="/dashboard">← {t("nav.overview")}</Link>
          )}
          <h1>{text(lesson.topic) || t("common.englishLesson")}</h1>
          <p className="muted">
            {text(lesson.starts_at).slice(0, 16).replace("T", " ")} · {text(lesson.status)}
            {isTutor ? ` · ${text(student?.full_name)}` : ""}
          </p>
        </div>
        <div className="classroom-actions">
          <LessonTimer minutes={durationMinutes} />
          {meetUrl ? (
            <a className="primary-button compact-button" href={meetUrl} target="_blank" rel="noreferrer">
              {t("dashboard.joinMeet")}
            </a>
          ) : (
            <span className="muted">Add a Google Meet link to this lesson or the student profile to start video.</span>
          )}
        </div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2>Interactive whiteboard</h2>
          <span className="muted">Lesson workspace · saved for this lesson</span>
        </div>
        <Whiteboard lessonId={id} initialElements={Array.isArray(boardState) ? boardState : []} materials={signed.map((m) => ({ id: m.id, title: m.title, url: m.url }))} isTutor={isTutor} />
      </section>

      <div className="classroom-grid">
        <section className="panel">
          <h2>Lesson materials</h2>
          {signed.length ? (
            <ul className="record-list">
              {signed.map((item) => (
                <li key={item.id}>
                  {item.url ? <a className="text-link" href={item.url} target="_blank" rel="noreferrer">{item.title}</a> : <span>{item.title}</span>}
                </li>
              ))}
            </ul>
          ) : <p className="muted">{t("common.none")}</p>}
          {isTutor ? <p><Link className="text-link" href="/dashboard/library">Open library to upload or assign materials →</Link></p> : null}
        </section>

        <section className="panel">
          <h2>{t("vocabulary.personal")}</h2>
          {vocabulary.length ? (
            <ul className="record-list">
              {vocabulary.map((word) => (
                <li key={String(word.id)}>
                  <span>{text(word.term)}</span>
                  <small className="muted">{text(word.translation)}</small>
                </li>
              ))}
            </ul>
          ) : <p className="muted">{t("vocabulary.empty")}</p>}
          {isTutor ? (
            <DataForm
              action={addVocabularyAction}
              students={studentOption}
              buttonLabel={t("vocabulary.add")}
              hiddenFields={{ student_id: studentId }}
              fields={[
                { name: "term", label: "field.term", required: true },
                { name: "translation", label: "field.translation" },
                { name: "example", label: "field.example" },
              ]}
            />
          ) : null}
        </section>

        <section className="panel">
          <h2>{t("field.attendance")}</h2>
          <p className="muted">{text(attendance?.status) || t("lesson.noAttendanceRecord")}</p>
          {isTutor && started ? (
            <DataForm
              action={markAttendanceAction}
              students={studentOption}
              buttonLabel={t("lesson.saveAttendance")}
              hiddenFields={{ lesson_id: id }}
              fields={[
                { name: "status", label: "field.attendance", type: "select", required: true, options: attendanceOptions },
                { name: "note", label: "field.note" },
              ]}
            />
          ) : null}
          {isTutor ? (
            <p>
              <Link className="text-link" href={`/dashboard/students/${studentId}?tab=ai`}>
                AI lesson insights{aiConfigured() ? "" : " (AI not configured)"} →
              </Link>
            </p>
          ) : null}
        </section>

        {isTutor ? (
          <section className="panel">
            <h2>{t("student.privateNotes")}</h2>
            {notes.length ? (
              <ul className="record-list">
                {notes.map((note) => (
                  <li key={String(note.id)}>
                    <span>{text(note.body)}</span>
                    <small className="muted">{text(note.created_at).slice(0, 16).replace("T", " ")}</small>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">{t("common.none")}</p>}
            <DataForm
              action={saveLessonNoteAction}
              students={studentOption}
              buttonLabel={t("common.save")}
              hiddenFields={{ lesson_id: id }}
              fields={[{ name: "body", label: "field.note", type: "textarea", required: true }]}
            />
          </section>
        ) : null}

        <section className="panel">
          <h2>{t("student.tabHomework")}</h2>
          {homework.length ? (
            <ul className="record-list">
              {homework.map((item) => (
                <li key={String(item.id)}>
                  <span>{text(item.title)}</span>
                  <small className="muted">{text(item.status)}</small>
                </li>
              ))}
            </ul>
          ) : <p className="muted">{t("common.none")}</p>}
          {isTutor ? (
            <DataForm
              action={createHomeworkAction}
              students={studentOption}
              buttonLabel={t("homework.newAssignment")}
              hiddenFields={{ student_id: studentId }}
              fields={[
                { name: "title", label: "field.title", required: true },
                { name: "instructions", label: "field.instructions", type: "textarea" },
                { name: "due_at", label: "field.dueDate", type: "datetime-local" },
              ]}
            />
          ) : (
            <p><Link className="text-link" href="/dashboard/homework">{t("student.tabHomework")} →</Link></p>
          )}
        </section>
      </div>
    </div>
  );
}
