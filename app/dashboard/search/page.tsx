import Link from "next/link";
import { redirect } from "next/navigation";
import { getWorkspaceContext } from "@/lib/workspace";

function likeTerm(raw: string) {
  return raw.replace(/[%,()]/g, " ").trim();
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const context = await getWorkspaceContext();
  if (!context) {
    redirect("/login");
  }
  const { q } = await searchParams;
  const query = likeTerm(q ?? "");
  const { supabase, workspaceId, role, user } = context;

  let students: { id: string; full_name: string; student_code: string | null; english_level: string | null }[] = [];
  let lessons: { id: string; starts_at: string; topic: string | null; students: { id?: string; full_name?: string }[] | null }[] = [];
  let messages: { id: string; body: string; created_at: string; sender_id: string }[] = [];

  if (query) {
    const filter = `full_name.ilike.%${query}%,student_code.ilike.%${query}%`;
    const studentsQuery = supabase.from("students")
      .select("id, full_name, student_code, english_level")
      .eq("workspace_id", workspaceId)
      .or(filter)
      .limit(20);
    const lessonsQuery = role === "tutor"
      ? supabase.from("lessons").select("id, starts_at, topic, students(id, full_name)").eq("workspace_id", workspaceId).ilike("topic", `%${query}%`).order("starts_at", { ascending: false }).limit(20)
      : supabase.from("lessons").select("id, starts_at, topic, students(id, full_name)").eq("workspace_id", workspaceId).ilike("topic", `%${query}%`).order("starts_at", { ascending: false }).limit(20);
    const messagesQuery = supabase.from("messages")
      .select("id, body, created_at, sender_id, recipient_id")
      .eq("workspace_id", workspaceId)
      .or(`sender_id.eq.${user.id},recipient_id.eq.${user.id}`)
      .ilike("body", `%${query}%`)
      .order("created_at", { ascending: false })
      .limit(20);
    const [studentResult, lessonResult, messageResult] = await Promise.all([studentsQuery, lessonsQuery, messagesQuery]);
    if (studentResult.error) console.error("search students", studentResult.error.message);
    if (lessonResult.error) console.error("search lessons", lessonResult.error.message);
    if (messageResult.error) console.error("search messages", messageResult.error.message);
    if (role === "tutor") {
      students = studentResult.data ?? [];
    } else if (studentResult.data?.length) {
      // A student may only find their own card.
      const own = await supabase.from("students").select("id").eq("auth_user_id", user.id).maybeSingle();
      if (own.data) students = studentResult.data.filter((row) => row.id === own.data?.id);
    }
    lessons = lessonResult.data ?? [];
    messages = messageResult.data ?? [];
  }

  return (
    <div className="module-page">
      <header className="dashboard-heading">
        <div>
          <p className="eyebrow">SEARCH</p>
          <h1>Search</h1>
          <p className="description">
            {query ? `Results for “${query}”` : "Find a student, a student code, a lesson topic or a message."}
          </p>
        </div>
      </header>
      {!query && (
        <div className="empty-state">
          <strong>Start typing in the search field above</strong>
          <p>You can search by student name, student code, lesson topic or message text.</p>
        </div>
      )}
      {query && students.length === 0 && lessons.length === 0 && messages.length === 0 && (
        <div className="empty-state">
          <strong>Nothing found</strong>
          <p>Try another name, code or keyword.</p>
        </div>
      )}
      {students.length > 0 && (
        <section className="panel">
          <div className="panel-heading"><div><h2>Students</h2></div></div>
          <div className="record-list">
            {students.map((student) => (
              <article className="record-card" key={student.id}>
                <span className="avatar" aria-hidden="true">
                  {student.full_name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}
                </span>
                <div className="record-main">
                  <Link href={role === "tutor" ? `/dashboard/students/${student.id}` : "/dashboard"}><strong>{student.full_name}</strong></Link>
                  <small>{student.english_level || "—"}{student.student_code ? ` · ${student.student_code}` : ""}</small>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
      {lessons.length > 0 && (
        <section className="panel">
          <div className="panel-heading"><div><h2>Lessons</h2></div></div>
          <div className="record-list">
            {lessons.map((lesson) => (
              <article className="record-card" key={lesson.id}>
                <div className="record-main">
                  <Link href={role === "tutor" && lesson.students?.[0]?.id ? `/dashboard/students/${lesson.students[0].id}` : "/dashboard/calendar"}>
                    <strong>{lesson.topic || "English lesson"}</strong>
                  </Link>
                  <small>{lesson.students?.[0]?.full_name ?? ""} · {new Date(lesson.starts_at).toLocaleString()}</small>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
      {messages.length > 0 && (
        <section className="panel">
          <div className="panel-heading"><div><h2>Messages</h2></div></div>
          <div className="record-list">
            {messages.map((message) => (
              <article className="record-card" key={message.id}>
                <div className="record-main">
                  <Link href="/dashboard/messages"><strong>{message.body.slice(0, 120)}</strong></Link>
                  <small>{new Date(message.created_at).toLocaleString()}</small>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
