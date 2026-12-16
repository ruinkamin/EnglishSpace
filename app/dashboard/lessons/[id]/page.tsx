import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { DataForm } from "@/components/module-page";
import {
  addVocabularyAction,
  createHomeworkAction,
  markAttendanceAction,
  saveLessonNoteAction,
} from "@/app/actions/data";
import { getWorkspaceContext } from "@/lib/workspace";
import { isLocale, translate, type Locale } from "@/lib/i18n/messages";

function currentTimestamp(): number {
  return Date.now();
}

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
  if (!current) {
    redirect("/login");
  }
  if (current.role !== "tutor") {
    redirect("/dashboard");
  }
  const { supabase, workspaceId } = current;

  const lessonResult = await supabase.from("lessons")
    .select("id, student_id, starts_at, ends_at, topic, status, meeting_url, students(id, full_name, student_code, meeting_url)")
    .eq("id", id).eq("workspace_id", workspaceId).maybeSingle();
  if (lessonResult.error) {
    throw lessonResult.error;
  }
  if (!lessonResult.data) {
    notFound();
  }
  const lesson = lessonResult.data;
  const student = (Array.isArray(lesson.students) ? lesson.students[0] : lesson.students) as
    | { id: string; full_name: string; student_code: string | null; meeting_url: string | null }
    | undefined;
  const studentId = text(lesson.student_id);
  const meetUrl = text(lesson.meeting_url) || text(student?.meeting_url);

  const [notesResult, homeworkResult, vocabularyResult, attendanceResult] = await Promise.all([
    supabase.from("lesson_private_notes").select("id, body, created_at")
      .eq("workspace_id", workspaceId).eq("lesson_id", id).order("created_at", { ascending: false }).limit(50),
    supabase.from("homework").select("id, title, instructions, due_at, status")
      .eq("workspace_id", workspaceId).eq("student_id", studentId).order("created_at", { ascending: false }).limit(10),
    supabase.from("vocabulary").select("id, term, translation")
      .eq("workspace_id", workspaceId).eq("student_id", studentId).order("created_at", { ascending: false }).limit(10),
    supabase.from("attendance").select("id, status, marked_at")
      .eq("workspace_id", workspaceId).eq("lesson_id", id).maybeSingle(),
  ]);
  const notes = notesResult.error ? [] : notesResult.data ?? [];
  const homework = homeworkResult.error ? [] : homeworkResult.data ?? [];
  const vocabulary = vocabularyResult.error ? [] : vocabularyResult.data ?? [];
  const attendance = attendanceResult.error ? null : attendanceResult.data;

  const startsAt = text(lesson.starts_at);
  const started = new Date(startsAt).getTime() <= currentTimestamp();
  const studentOption = [{ id: studentId, full_name: text(student?.full_name) }];

  return (
    <div className="stack">
      <p className="muted">
        <Link className="text-link" href={`/dashboard/students/${studentId}`}>
          ← {text(student?.full_name)}
        </Link>
      </p>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>{text(lesson.topic) || t("common.englishLesson")}</h2>
            <p className="muted">
              {startsAt.slice(0, 16).replace("T", " ")} · {text(lesson.status)}
            </p>
          </div>
          {meetUrl ? (
            <a className="button" href={meetUrl} target="_blank" rel="noreferrer">
              {t("dashboard.joinMeet")}
            </a>
          ) : null}
        </div>
        <dl className="profile-facts">
          <div><dt>{t("field.student")}</dt><dd>{text(student?.full_name)}</dd></div>
          <div><dt>{t("student.codeLabel")}</dt><dd>{text(student?.student_code) || "—"}</dd></div>
          <div><dt>{t("field.attendance")}</dt><dd>{text(attendance?.status) || t("lesson.noAttendanceRecord")}</dd></div>
        </dl>
      </section>

      {started ? (
        <section className="panel">
          <h2>{t("field.attendance")}</h2>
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
        </section>
      ) : null}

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
        ) : (
          <p className="muted">{t("common.none")}</p>
        )}
        <DataForm
          action={saveLessonNoteAction}
          students={studentOption}
          buttonLabel={t("common.save")}
          hiddenFields={{ lesson_id: id }}
          fields={[{ name: "body", label: "field.note", type: "textarea", required: true }]}
        />
      </section>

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
        ) : (
          <p className="muted">{t("common.none")}</p>
        )}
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
        ) : (
          <p className="muted">{t("vocabulary.empty")}</p>
        )}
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
      </section>

      <p>
        <Link className="text-link" href={`/dashboard/students/${studentId}?tab=lessons`}>
          {t("student.openHistory")}
        </Link>
        {" · "}
        <Link className="text-link" href={`/dashboard/students/${studentId}?tab=homework`}>
          {t("student.tabHomework")}
        </Link>
      </p>
    </div>
  );
}
