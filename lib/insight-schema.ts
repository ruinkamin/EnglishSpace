// Pure helpers for AI lesson insights and monthly progress reports.
// No server-only imports, so they can be unit tested directly.

export type GrammarItem = { original: string; correction: string; explanation: string; example: string };
export type VocabCandidate = {
  term: string;
  translation: string;
  transcription: string;
  example: string;
  example_translation: string;
  usage: string;
  misuse: boolean;
};
export type InsightReport = {
  source_facts: { has_speaker_labels: boolean; has_audio: boolean; notes: string };
  speaking: { summary: string; confidence: string; clarity: string; difficulties: string[]; student_share: string };
  grammar: GrammarItem[];
  vocabulary: VocabCandidate[];
  pronunciation: { available: boolean; summary: string; words: string[]; tips: string[] };
  strengths: string[];
  improve: string[];
  next_lesson: { review: string[]; topics: string[]; exercises: string[] };
  teacher_note: string;
};
export type StudentInsightReport = Omit<InsightReport, "teacher_note">;

function text(value: unknown, max = 600): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function textList(value: unknown, maxItems = 12, maxLength = 300): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => text(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function emptyInsightReport(): InsightReport {
  return {
    source_facts: { has_speaker_labels: false, has_audio: false, notes: "" },
    speaking: { summary: "", confidence: "", clarity: "", difficulties: [], student_share: "" },
    grammar: [],
    vocabulary: [],
    pronunciation: { available: false, summary: "", words: [], tips: [] },
    strengths: [],
    improve: [],
    next_lesson: { review: [], topics: [], exercises: [] },
    teacher_note: "",
  };
}

export function normalizeVocabKey(term: string): string {
  return term.trim().toLowerCase().replace(/\s+/g, " ").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

export function parseInsightReport(raw: unknown): InsightReport {
  const source = record(raw);
  const facts = record(source.source_facts);
  const speaking = record(source.speaking);
  const pronunciation = record(source.pronunciation);
  const next = record(source.next_lesson);
  return {
    source_facts: {
      has_speaker_labels: facts.has_speaker_labels === true,
      has_audio: facts.has_audio === true,
      notes: text(facts.notes, 800),
    },
    speaking: {
      summary: text(speaking.summary, 1200),
      confidence: text(speaking.confidence, 600),
      clarity: text(speaking.clarity, 600),
      difficulties: textList(speaking.difficulties),
      student_share: text(speaking.student_share, 300),
    },
    grammar: (Array.isArray(source.grammar) ? source.grammar : []).slice(0, 30).map((item) => {
      const g = record(item);
      return {
        original: text(g.original, 400),
        correction: text(g.correction, 400),
        explanation: text(g.explanation, 600),
        example: text(g.example, 400),
      };
    }).filter((item) => item.original || item.correction),
    vocabulary: (Array.isArray(source.vocabulary) ? source.vocabulary : []).slice(0, 40).map((item) => {
      const v = record(item);
      return {
        term: text(v.term, 120),
        translation: text(v.translation, 200),
        transcription: text(v.transcription, 120),
        example: text(v.example, 400),
        example_translation: text(v.example_translation, 400),
        usage: text(v.usage, 500),
        misuse: v.misuse === true,
      };
    }).filter((item) => normalizeVocabKey(item.term).length > 0),
    pronunciation: {
      available: pronunciation.available === true,
      summary: text(pronunciation.summary, 900),
      words: textList(pronunciation.words, 20, 80),
      tips: textList(pronunciation.tips, 10),
    },
    strengths: textList(source.strengths),
    improve: textList(source.improve),
    next_lesson: {
      review: textList(next.review),
      topics: textList(next.topics),
      exercises: textList(next.exercises),
    },
    teacher_note: text(source.teacher_note, 1500),
  };
}

/** Student version: everything useful for learning, never the tutor's private note. */
export function buildStudentReport(report: InsightReport): StudentInsightReport {
  const { teacher_note: _private, ...rest } = report;
  void _private;
  return rest;
}

export type MonthlySection = { key: string; title: string; body: string };
export type MonthlyContent = {
  summary: string;
  topics: string[];
  vocabulary: string[];
  strengths: string[];
  repeated_errors: string[];
  improvements: string[];
  review: string[];
  next_month: string[];
  sections: MonthlySection[];
  data_note: string;
};
export type MonthlyReport = MonthlyContent & { teacher_comment: string };

export function emptyMonthlyContent(): MonthlyContent {
  return {
    summary: "", topics: [], vocabulary: [], strengths: [], repeated_errors: [],
    improvements: [], review: [], next_month: [], sections: [], data_note: "",
  };
}

export function parseMonthlyContent(raw: unknown): MonthlyContent {
  const source = record(raw);
  return {
    summary: text(source.summary, 2000),
    topics: textList(source.topics),
    vocabulary: textList(source.vocabulary, 40, 120),
    strengths: textList(source.strengths),
    repeated_errors: textList(source.repeated_errors),
    improvements: textList(source.improvements),
    review: textList(source.review),
    next_month: textList(source.next_month),
    sections: (Array.isArray(source.sections) ? source.sections : []).slice(0, 12).map((item) => {
      const s = record(item);
      return { key: text(s.key, 40) || "custom", title: text(s.title, 120), body: text(s.body, 2500) };
    }).filter((s) => s.title || s.body),
    data_note: text(source.data_note, 600),
  };
}

export function parseMonthlyReport(raw: unknown): MonthlyReport {
  const source = record(raw);
  return { ...parseMonthlyContent(source), teacher_comment: text(source.teacher_comment, 2000) };
}

/** Parse JSON out of an AI text answer, tolerating code fences. */
export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error("AI response is not valid JSON.");
  }
}
