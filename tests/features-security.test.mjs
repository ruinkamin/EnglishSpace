import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  monobankSignature,
  verifyMonobankSignature,
  toKopecks,
  normalizeMonobankStatus,
  invoiceStatusFor,
} from "../lib/monobank.ts";
import {
  parseInsightReport,
  buildStudentReport,
  parseMonthlyContent,
  normalizeVocabKey,
  extractJsonObject,
} from "../lib/insight-schema.ts";

test("Monobank webhook signature: valid accepted, tampered or foreign rejected", () => {
  const token = "test-acquiring-token";
  const body = JSON.stringify({ invoiceId: "inv1", status: "success", amount: 50000 });
  const sign = monobankSignature(body, token);
  assert.equal(sign, createHmac("sha256", token).update(body, "utf8").digest("base64"));
  assert.equal(verifyMonobankSignature(body, sign, token), true);
  assert.equal(verifyMonobankSignature(body + " ", sign, token), false);
  assert.equal(verifyMonobankSignature(body, sign, "other-token"), false);
  assert.equal(verifyMonobankSignature(body, null, token), false);
  assert.equal(verifyMonobankSignature(body, "short", token), false);
});

test("Monobank amounts and statuses are mapped strictly", () => {
  assert.equal(toKopecks(12.34), 1234);
  assert.equal(normalizeMonobankStatus("success"), "success");
  assert.equal(normalizeMonobankStatus("bogus"), null);
  assert.equal(invoiceStatusFor("success"), "success");
  assert.equal(invoiceStatusFor("failure"), "failure");
  assert.equal(invoiceStatusFor("reversed"), "reversed");
  assert.equal(invoiceStatusFor("processing"), "processing");
});

test("AI insight parsing on malformed input produces an empty report, never invented facts", () => {
  const empty = parseInsightReport(null);
  assert.deepEqual(empty.grammar, []);
  assert.deepEqual(empty.vocabulary, []);
  assert.equal(empty.pronunciation.available, false);
  assert.equal(empty.speaking.summary, "");

  const partial = parseInsightReport({
    speaking: { summary: "  spoke clearly  ", difficulties: ["tenses", "", 42] },
    grammar: "not-an-array",
    pronunciation: { available: "yes" },
    strengths: ["good vocabulary"],
  });
  assert.equal(partial.speaking.summary, "spoke clearly");
  assert.deepEqual(partial.speaking.difficulties, ["tenses"]);
  assert.deepEqual(partial.grammar, []);
  assert.equal(partial.pronunciation.available, false);
  assert.deepEqual(partial.strengths, ["good vocabulary"]);
});

test("student version hides the private teacher note", () => {
  const report = parseInsightReport({
    speaking: { summary: "ok" },
    teacher_note: "private remark about the student",
    strengths: ["listening"],
  });
  const shared = buildStudentReport(report);
  assert.equal("teacher_note" in shared, false);
  assert.equal(JSON.stringify(shared).includes("private remark"), false);
  assert.deepEqual(shared.strengths, ["listening"]);
});

test("monthly content parsing tolerates bad shapes", () => {
  const monthly = parseMonthlyContent({ summary: " s ", topics: ["Present Perfect", 5, ""], sections: [{ title: "A", body: "B" }, "x"] });
  assert.equal(monthly.summary, "s");
  assert.deepEqual(monthly.topics, ["Present Perfect"]);
  assert.equal(monthly.sections.length, 1);
  assert.equal(monthly.sections[0].title, "A");
  assert.deepEqual(parseMonthlyContent(undefined).review, []);
});

test("vocabulary keys normalise case and spacing so duplicates are caught", () => {
  assert.equal(normalizeVocabKey("  Take   Off! "), "take off");
  assert.equal(normalizeVocabKey("Take off"), normalizeVocabKey("take   off"));
});

test("AI JSON extraction survives code fences and surrounding prose", () => {
  assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJsonObject('Here you go: {"a":2} hope it helps'), { a: 2 });
  assert.throws(() => extractJsonObject("no json here"));
});
