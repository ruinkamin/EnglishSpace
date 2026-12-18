import "server-only";
import OpenAI, { toFile } from "openai";
import type { Locale } from "@/lib/i18n/messages";
import {
  extractJsonObject,
  parseInsightReport,
  parseMonthlyContent,
  type InsightReport,
  type MonthlyContent,
} from "@/lib/insight-schema";

const languageNames: Record<Locale, string> = {
  en: "English", uk: "Ukrainian", ru: "Russian", de: "German", pl: "Polish", es: "Spanish",
};

export function aiConfigured(): boolean {
  return Boolean(process.env.AI_API_KEY || process.env.OPENAI_API_KEY);
}

function client() {
  const apiKey = process.env.AI_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("AI is not configured: add AI_API_KEY (or OPENAI_API_KEY) to the server environment.");
  }
  return new OpenAI({ apiKey });
}

function model() {
  return process.env.OPENAI_MODEL || "gpt-4.1-mini";
}

async function askJson(system: string, user: string): Promise<unknown> {
  const response = await client().responses.create({
    model: model(),
    input: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  const raw = response.output_text.trim();
  if (!raw) throw new Error("AI returned an empty answer. Please try again.");
  return extractJsonObject(raw);
}

export async function transcribeLessonAudio(file: File): Promise<string> {
  const audio = await toFile(Buffer.from(await file.arrayBuffer()), file.name || "lesson.mp3", {
    type: file.type || "audio/mpeg",
  });
  const result = await client().audio.transcriptions.create({
    file: audio,
    model: process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1",
  });
  const text = typeof result === "object" && result && "text" in result ? String(result.text ?? "") : "";
  if (!text.trim()) throw new Error("Transcription returned no text.");
  return text.trim();
}

const INSIGHT_SHAPE = `{
  "source_facts": {"has_speaker_labels": boolean, "has_audio": boolean, "notes": string},
  "speaking": {"summary": string, "confidence": string, "clarity": string, "difficulties": string[], "student_share": string},
  "grammar": [{"original": string, "correction": string, "explanation": string, "example": string}],
  "vocabulary": [{"term": string, "translation": string, "transcription": string, "example": string, "example_translation": string, "usage": string, "misuse": boolean}],
  "pronunciation": {"available": boolean, "summary": string, "words": string[], "tips": string[]},
  "strengths": string[],
  "improve": string[],
  "next_lesson": {"review": string[], "topics": string[], "exercises": string[]},
  "teacher_note": string
}`;

export async function createInsightReport(input: {
  transcript: string;
  studentName: string;
  lessonTopic: string;
  hasAudio: boolean;
  language: Locale;
}): Promise<InsightReport> {
  const system = [
    "You are an assistant for an English tutor. Analyse ONLY the provided lesson material of the student.",
    "Never invent errors, quotes, pronunciation problems, grades or numbers that are not present in the material.",
    "If the material is too short or lacks speaker labels, say so explicitly in source_facts.notes and leave uncertain fields empty.",
    "student_share may only be given if the transcript explicitly marks speakers; otherwise return an empty string and explain.",
    "pronunciation.available must be true only when the analysis is based on actual audio; for a plain text transcript return false and leave pronunciation notes empty.",
    "grammar: quote the student's actual phrase in original, give the correct variant, a short explanation and a correct example.",
    "vocabulary: new English words and useful expressions from this lesson, with translation, optional IPA transcription (only if you are confident), an example sentence, its translation and a short usage note; set misuse=true for words the student used incorrectly.",
    "teacher_note: private advice for the tutor (never shown to the student).",
    `Return ONLY a valid JSON object matching this shape: ${INSIGHT_SHAPE}`,
    `Write all human-readable text in ${languageNames[input.language]}.`,
  ].join("\n");
  const user = [
    `Student: ${input.studentName || "unknown"}`,
    `Lesson topic: ${input.lessonTopic || "not specified"}`,
    `Audio was analysed: ${input.hasAudio ? "yes" : "no"}`,
    "",
    "Lesson transcript / material:",
    input.transcript.slice(0, 60000),
  ].join("\n");
  const raw = await askJson(system, user);
  return parseInsightReport(raw);
}

export async function createMonthlyProgress(input: {
  studentName: string;
  month: string;
  facts: Record<string, unknown>;
  language: Locale;
}): Promise<MonthlyContent> {
  const system = [
    "You write a monthly progress report for an English student based ONLY on the provided facts.",
    "Never invent progress, topics, vocabulary or errors that are not in the facts. If data is insufficient, state it in data_note and keep uncertain sections empty.",
    "Return ONLY JSON: {\"summary\": string, \"topics\": string[], \"vocabulary\": string[], \"strengths\": string[], \"repeated_errors\": string[], \"improvements\": string[], \"review\": string[], \"next_month\": string[], \"sections\": [{\"key\": string, \"title\": string, \"body\": string}], \"data_note\": string}.",
    `Write all human-readable text in ${languageNames[input.language]}.`,
  ].join("\n");
  const user = `Student: ${input.studentName}\nMonth: ${input.month}\nFacts JSON:\n${JSON.stringify(input.facts).slice(0, 40000)}`;
  const raw = await askJson(system, user);
  return parseMonthlyContent(raw);
}
