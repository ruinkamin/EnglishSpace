"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  addInsightVocabularyAction,
  analyzeLessonInsightAction,
  deleteLessonInsightAction,
  shareLessonInsightAction,
  unshareLessonInsightAction,
  updateLessonInsightAction,
} from "@/app/actions/insights";
import type { InsightReport, VocabCandidate } from "@/lib/insight-schema";

export type InsightRow = {
  id: string;
  lesson_id: string;
  source: string;
  transcript: string;
  created_at: string;
  shared: boolean;
  report: InsightReport;
};

const lines = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);

function TextArea({ label, value, onChange, rows = 3 }: { label: string; value: string; onChange: (v: string) => void; rows?: number }) {
  return (
    <label className="insight-field">
      <span>{label}</span>
      <textarea rows={rows} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function InsightCard({ studentId, row, lessons }: { studentId: string; row: InsightRow; lessons: { id: string; label: string }[] }) {
  const router = useRouter();
  const [report, setReport] = useState<InsightReport>(row.report);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const update = (patch: Partial<InsightReport>) => setReport((r) => ({ ...r, ...patch }));
  const updateVocab = (index: number, patch: Partial<VocabCandidate>) =>
    setReport((r) => ({ ...r, vocabulary: r.vocabulary.map((v, i) => (i === index ? { ...v, ...patch } : v)) }));

  async function call(name: string, form: FormData, after?: () => void) {
    setBusy(name);
    setMessage("");
    const map = {
      save: updateLessonInsightAction, share: shareLessonInsightAction, unshare: unshareLessonInsightAction,
      remove: deleteLessonInsightAction, vocab: addInsightVocabularyAction,
    } as const;
    const result = await map[name as keyof typeof map](form);
    setBusy("");
    if (result.ok === true) {
      setMessage(result.message ?? "Done.");
      after?.();
      router.refresh();
    } else {
      setMessage(result.error);
    }
  }

  const base = () => { const f = new FormData(); f.set("id", row.id); f.set("student_id", studentId); f.set("insight_id", row.id); return f; };
  const lessonLabel = lessons.find((l) => l.id === row.lesson_id)?.label ?? row.lesson_id.slice(0, 8);

  return (
    <article className="panel insight-card">
      <div className="panel-head">
        <div>
          <h3>{lessonLabel}</h3>
          <p className="muted">{row.created_at.slice(0, 16).replace("T", " ")} · source: {row.source}{row.shared ? " · shared with student" : " · teacher only"}</p>
        </div>
        <div className="classroom-actions">
          <button type="button" className="whiteboard-tool" onClick={() => setEditing((v) => !v)}>{editing ? "Close editor" : "Edit report"}</button>
          {row.shared ? (
            <button type="button" className="whiteboard-tool" disabled={busy === "unshare"} onClick={() => call("unshare", base())}>Remove student access</button>
          ) : (
            <button type="button" className="primary-button compact-button" disabled={busy === "share"} onClick={() => { const f = base(); void call("share", f, () => setEditing(false)); }}>Share with student</button>
          )}
          <button type="button" className="whiteboard-tool" disabled={busy === "remove"} onClick={() => { if (window.confirm("Delete this report and its transcript?")) void call("remove", base()); }}>Delete</button>
        </div>
      </div>
      {message ? <p className="muted">{message}</p> : null}

      {!editing ? (
        <div className="insight-view">
          <h4>Speaking</h4>
          <p>{report.speaking.summary || "Not enough data."}</p>
          {report.speaking.confidence || report.speaking.clarity ? <p className="muted">Confidence: {report.speaking.confidence || "—"} · Clarity: {report.speaking.clarity || "—"}</p> : null}
          {report.speaking.difficulties.length ? <p>Difficulties: {report.speaking.difficulties.join("; ")}</p> : null}
          <h4>Grammar</h4>
          {report.grammar.length ? (
            <ul className="record-list">
              {report.grammar.map((g, i) => (
                <li key={i}><span><s>{g.original}</s> → <strong>{g.correction}</strong> — {g.explanation}{g.example ? ` Example: ${g.example}` : ""}</span></li>
              ))}
            </ul>
          ) : <p className="muted">No grammar issues identified.</p>}
          <h4>Vocabulary candidates</h4>
          {report.vocabulary.length ? (
            <div className="vocab-pick">
              {report.vocabulary.map((v, i) => (
                <label key={i} className="vocab-pick-row">
                  <input type="checkbox" checked={selected.has(i)} onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(i); else next.delete(i);
                    setSelected(next);
                  }} />
                  <span><strong>{v.term}</strong>{v.transcription ? ` [${v.transcription}]` : ""} — {v.translation}{v.example ? ` · “${v.example}”` : ""}{v.misuse ? " · misused" : ""}</span>
                </label>
              ))}
              <button type="button" className="primary-button compact-button" disabled={!selected.size || busy === "vocab"} onClick={() => {
                const items = [...selected].map((i) => report.vocabulary[i]);
                const f = base();
                f.set("items", JSON.stringify(items));
                void call("vocab", f, () => setSelected(new Set()));
              }}>Add to student&apos;s vocabulary ({selected.size})</button>
            </div>
          ) : <p className="muted">No vocabulary candidates.</p>}
          <h4>Pronunciation</h4>
          <p>{report.pronunciation.available ? report.pronunciation.summary || "See words below." : "Not assessed: no audio material was provided, so pronunciation is not evaluated."}</p>
          {report.pronunciation.available && report.pronunciation.words.length ? <p>Words to train: {report.pronunciation.words.join(", ")}</p> : null}
          <h4>Strengths</h4>
          {report.strengths.length ? <ul>{report.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="muted">—</p>}
          <h4>Areas to improve</h4>
          {report.improve.length ? <ul>{report.improve.map((s, i) => <li key={i}>{s}</li>)}</ul> : <p className="muted">—</p>}
          <h4>Next lesson recommendations</h4>
          <p>Review: {report.next_lesson.review.join("; ") || "—"}</p>
          <p>Topics: {report.next_lesson.topics.join("; ") || "—"}</p>
          <p>Exercises: {report.next_lesson.exercises.join("; ") || "—"}</p>
          <h4>Private teacher note</h4>
          <p>{report.teacher_note || "—"}</p>
          <p className="muted">Only the tutor sees this note; it is never included in the shared student version.</p>
        </div>
      ) : (
        <div className="insight-editor">
          <TextArea label="Speaking summary" value={report.speaking.summary} onChange={(v) => update({ speaking: { ...report.speaking, summary: v } })} />
          <div className="insight-row">
            <TextArea label="Confidence" rows={2} value={report.speaking.confidence} onChange={(v) => update({ speaking: { ...report.speaking, confidence: v } })} />
            <TextArea label="Clarity" rows={2} value={report.speaking.clarity} onChange={(v) => update({ speaking: { ...report.speaking, clarity: v } })} />
          </div>
          <TextArea label="Speaking difficulties (one per line)" value={report.speaking.difficulties.join("\n")} onChange={(v) => update({ speaking: { ...report.speaking, difficulties: lines(v) } })} />
          <TextArea label="Pronunciation summary" value={report.pronunciation.summary} onChange={(v) => update({ pronunciation: { ...report.pronunciation, summary: v } })} />
          <TextArea label="Pronunciation words (one per line)" rows={2} value={report.pronunciation.words.join("\n")} onChange={(v) => update({ pronunciation: { ...report.pronunciation, words: lines(v) } })} />
          <TextArea label="Strengths (one per line)" value={report.strengths.join("\n")} onChange={(v) => update({ strengths: lines(v) })} />
          <TextArea label="Areas to improve (one per line)" value={report.improve.join("\n")} onChange={(v) => update({ improve: lines(v) })} />
          <TextArea label="Next lesson: review (one per line)" rows={2} value={report.next_lesson.review.join("\n")} onChange={(v) => update({ next_lesson: { ...report.next_lesson, review: lines(v) } })} />
          <TextArea label="Next lesson: topics (one per line)" rows={2} value={report.next_lesson.topics.join("\n")} onChange={(v) => update({ next_lesson: { ...report.next_lesson, topics: lines(v) } })} />
          <TextArea label="Next lesson: exercises (one per line)" rows={2} value={report.next_lesson.exercises.join("\n")} onChange={(v) => update({ next_lesson: { ...report.next_lesson, exercises: lines(v) } })} />
          <TextArea label="Private teacher note (never shared)" value={report.teacher_note} onChange={(v) => update({ teacher_note: v })} />
          <div className="vocab-pick">
            {report.vocabulary.map((v, i) => (
              <div key={i} className="vocab-edit-row">
                <input value={v.term} onChange={(e) => updateVocab(i, { term: e.target.value })} aria-label="Word" />
                <input value={v.translation} onChange={(e) => updateVocab(i, { translation: e.target.value })} aria-label="Translation" placeholder="Translation" />
                <input value={v.transcription} onChange={(e) => updateVocab(i, { transcription: e.target.value })} aria-label="Transcription" placeholder="Transcription" />
                <input value={v.example} onChange={(e) => updateVocab(i, { example: e.target.value })} aria-label="Example" placeholder="Example sentence" />
                <input value={v.example_translation} onChange={(e) => updateVocab(i, { example_translation: e.target.value })} aria-label="Example translation" placeholder="Example translation" />
                <input value={v.usage} onChange={(e) => updateVocab(i, { usage: e.target.value })} aria-label="Usage" placeholder="Usage explanation" />
              </div>
            ))}
          </div>
          <button type="button" className="primary-button compact-button" disabled={busy === "save"} onClick={() => {
            const f = base(); f.set("report", JSON.stringify(report));
            void call("save", f, () => setEditing(false));
          }}>Save report</button>
        </div>
      )}
    </article>
  );
}

export default function LessonInsights({
  studentId, lessons, insights, aiReady,
}: {
  studentId: string;
  lessons: { id: string; label: string }[];
  insights: InsightRow[];
  aiReady: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function analyze(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    form.set("student_id", studentId);
    setBusy(true);
    setMessage("");
    const result = await analyzeLessonInsightAction(form);
    setBusy(false);
    if (result.ok === true) {
      setMessage(result.message ?? "Analysis ready.");
      router.refresh();
    } else {
      setMessage(result.error);
    }
  }

  return (
    <section className="panel stack">
      <h2>AI lesson insights</h2>
      <p className="muted">
        Analyses the student&apos;s English from the material you provide: a pasted transcript, an audio recording or a
        transcript exported from Google Meet. No recording starts automatically. By uploading material you confirm that
        participants agreed to the analysis; stored transcripts and reports are visible only to you until you press
        &ldquo;Share with student&rdquo;.
      </p>
      {!aiReady ? <p className="badge status-pending">AI is not configured. Add AI_API_KEY to the server environment to enable analysis.</p> : null}
      <form className="module-form" onSubmit={analyze}>
        <label className="module-field">
          <span>Lesson</span>
          <select name="lesson_id" defaultValue={lessons[0]?.id ?? ""} required>
            {lessons.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
        </label>
        <label className="module-field">
          <span>Material</span>
          <select name="source" defaultValue="transcript">
            <option value="transcript">Transcript text (Google Meet export or manual)</option>
            <option value="audio">Upload audio file</option>
            <option value="manual">Manual notes</option>
          </select>
        </label>
        <label className="module-field">
          <span>Transcript (optional when audio is uploaded)</span>
          <textarea name="transcript" rows={5} placeholder="Paste the lesson transcript here…" />
        </label>
        <label className="module-field">
          <span>Audio file (mp3, m4a, wav; max 4 MB)</span>
          <input type="file" name="audio" accept="audio/*" />
        </label>
        <button className="primary-button" type="submit" disabled={busy || !lessons.length}>{busy ? "Analyzing…" : "Analyze lesson"}</button>
      </form>
      {message ? <p className="muted">{message}</p> : null}
      {insights.length === 0 ? <p className="muted">No AI reports yet.</p> : insights.map((row) => (
        <InsightCard key={`${row.id}-${row.created_at}`} studentId={studentId} row={row} lessons={lessons} />
      ))}
    </section>
  );
}
