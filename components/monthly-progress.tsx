"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  createMonthlyProgressAction,
  deleteMonthlyReportAction,
  saveMonthlyReportAction,
  setMonthlyReportStatusAction,
} from "@/app/actions/insights";
import type { MonthlyContent } from "@/lib/insight-schema";

export type MonthlyRow = {
  id: string;
  month: string;
  title: string;
  status: string;
  content: MonthlyContent;
  teacher_comment: string;
  updated_at: string;
};

const lines = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);

function LinesField({ label, value, onChange }: { label: string; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <label className="insight-field">
      <span>{label} (one per line; empty hides the section)</span>
      <textarea rows={3} value={value.join("\n")} onChange={(e) => onChange(lines(e.target.value))} />
    </label>
  );
}

function MonthlyCard({ studentId, row }: { studentId: string; row: MonthlyRow }) {
  const router = useRouter();
  const [content, setContent] = useState<MonthlyContent>(row.content);
  const [comment, setComment] = useState(row.teacher_comment);
  const [title, setTitle] = useState(row.title);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const published = row.status === "published";
  const patch = (p: Partial<MonthlyContent>) => setContent((c) => ({ ...c, ...p }));

  async function run(name: "save" | "publish" | "draft" | "delete") {
    setBusy(name);
    setMessage("");
    const form = new FormData();
    form.set("id", row.id);
    form.set("student_id", studentId);
    let result;
    if (name === "save") {
      form.set("content", JSON.stringify(content));
      form.set("teacher_comment", comment);
      form.set("title", title);
      result = await saveMonthlyReportAction(form);
      if (result.ok === true) setEditing(false);
    } else if (name === "delete") {
      if (!window.confirm("Delete this monthly report?")) { setBusy(""); return; }
      result = await deleteMonthlyReportAction(form);
    } else {
      form.set("status", name === "publish" ? "published" : "draft");
      result = await setMonthlyReportStatusAction(form);
    }
    setBusy("");
    setMessage(result.ok === true ? result.message ?? "Done." : result.error);
    if (result.ok === true) router.refresh();
  }

  return (
    <article className="panel insight-card">
      <div className="panel-head">
        <div>
          <h3>{row.title || `Monthly progress — ${row.month}`}</h3>
          <p className="muted">{row.month} · {published ? "Sent to student" : "Draft (not visible to student)"}</p>
        </div>
        <div className="classroom-actions">
          <button type="button" className="whiteboard-tool" onClick={() => setEditing((v) => !v)}>{editing ? "Close editor" : "Edit"}</button>
          {!published ? (
            <>
              <button type="button" className="primary-button compact-button" disabled={busy === "publish"} onClick={() => void run("publish")}>Send to student</button>
              <button type="button" className="whiteboard-tool" disabled={busy === "delete"} onClick={() => void run("delete")}>Delete</button>
            </>
          ) : (
            <button type="button" className="whiteboard-tool" disabled={busy === "draft"} onClick={() => void run("draft")}>Move back to draft</button>
          )}
        </div>
      </div>
      {message ? <p className="muted">{message}</p> : null}
      {!editing ? (
        <div className="insight-view">
          {content.data_note ? <p className="muted">{content.data_note}</p> : null}
          {content.summary ? <><h4>Progress</h4><p>{content.summary}</p></> : null}
          {content.topics.length ? <><h4>Topics studied</h4><p>{content.topics.join("; ")}</p></> : null}
          {content.vocabulary.length ? <><h4>New vocabulary</h4><p>{content.vocabulary.join(", ")}</p></> : null}
          {content.strengths.length ? <><h4>Strengths</h4><ul>{content.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul></> : null}
          {content.repeated_errors.length ? <><h4>Repeated errors</h4><ul>{content.repeated_errors.map((s, i) => <li key={i}>{s}</li>)}</ul></> : null}
          {content.improvements.length ? <><h4>Compared with previous periods</h4><ul>{content.improvements.map((s, i) => <li key={i}>{s}</li>)}</ul></> : null}
          {content.review.length ? <><h4>What to review</h4><ul>{content.review.map((s, i) => <li key={i}>{s}</li>)}</ul></> : null}
          {content.next_month.length ? <><h4>Next month</h4><ul>{content.next_month.map((s, i) => <li key={i}>{s}</li>)}</ul></> : null}
          {content.sections.map((s) => <div key={s.key}><h4>{s.title}</h4><p>{s.body}</p></div>)}
          {comment.trim() || row.teacher_comment.trim() ? <><h4>Teacher&apos;s comment</h4><p>{comment.trim() || row.teacher_comment}</p></> : null}
        </div>
      ) : (
        <div className="insight-editor">
          <label className="insight-field"><span>Title</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          {content.data_note ? <p className="muted">{content.data_note}</p> : null}
          <label className="insight-field"><span>Overall progress (empty hides the section)</span><textarea rows={4} value={content.summary} onChange={(e) => patch({ summary: e.target.value })} /></label>
          <LinesField label="Topics studied" value={content.topics} onChange={(v) => patch({ topics: v })} />
          <LinesField label="New vocabulary" value={content.vocabulary} onChange={(v) => patch({ vocabulary: v })} />
          <LinesField label="Strengths" value={content.strengths} onChange={(v) => patch({ strengths: v })} />
          <LinesField label="Repeated errors" value={content.repeated_errors} onChange={(v) => patch({ repeated_errors: v })} />
          <LinesField label="Compared with previous periods" value={content.improvements} onChange={(v) => patch({ improvements: v })} />
          <LinesField label="What to review" value={content.review} onChange={(v) => patch({ review: v })} />
          <LinesField label="Recommendations for next month" value={content.next_month} onChange={(v) => patch({ next_month: v })} />
          {content.sections.map((section, index) => (
            <div key={`${section.key}-${index}`} className="insight-row">
              <label className="insight-field"><span>Extra section title</span><input value={section.title} onChange={(e) => patch({ sections: content.sections.map((s, i) => i === index ? { ...s, title: e.target.value } : s) })} /></label>
              <label className="insight-field"><span>Text</span><textarea rows={2} value={section.body} onChange={(e) => patch({ sections: content.sections.map((s, i) => i === index ? { ...s, body: e.target.value } : s) })} /></label>
              <button type="button" className="whiteboard-tool" onClick={() => patch({ sections: content.sections.filter((_, i) => i !== index) })}>Remove section</button>
            </div>
          ))}
          <button type="button" className="whiteboard-tool" onClick={() => patch({ sections: [...content.sections, { key: `custom_${Date.now()}`, title: "Additional notes", body: "" }] })}>Add section</button>
          <label className="insight-field"><span>Your personal comment to the student</span><textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
          <button type="button" className="primary-button compact-button" disabled={busy === "save"} onClick={() => void run("save")}>Save draft</button>
        </div>
      )}
    </article>
  );
}

export default function MonthlyProgress({ studentId, reports }: { studentId: string; reports: MonthlyRow[] }) {
  const router = useRouter();
  const now = new Date();
  const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [month, setMonth] = useState(defaultMonth);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function generate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData();
    form.set("student_id", studentId);
    form.set("month", month);
    setBusy(true);
    setMessage("");
    const result = await createMonthlyProgressAction(form);
    setBusy(false);
    setMessage(result.ok === true ? result.message ?? "Draft created." : result.error);
    if (result.ok === true) router.refresh();
  }

  return (
    <section className="panel stack">
      <h2>Monthly progress reports</h2>
      <p className="muted">
        Builds a draft from this student&apos;s lessons, attendance, homework, vocabulary and AI lesson insights for the
        chosen month. Nothing is sent to the student until you press &ldquo;Send to student&rdquo;.
      </p>
      <form className="module-form" onSubmit={generate}>
        <label className="module-field"><span>Month</span><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} required /></label>
        <button className="primary-button" type="submit" disabled={busy}>{busy ? "Building…" : "Generate monthly report"}</button>
      </form>
      {message ? <p className="muted">{message}</p> : null}
      {reports.length === 0 ? <p className="muted">No monthly reports yet.</p> : reports.map((row) => (
        <MonthlyCard key={`${row.id}-${row.updated_at}`} studentId={studentId} row={row} />
      ))}
    </section>
  );
}
